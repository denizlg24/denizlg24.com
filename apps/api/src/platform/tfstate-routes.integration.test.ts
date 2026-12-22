import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core";
import {
  authOauthClient,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  rmActivity,
  rmOperations,
  tfStateLocks,
  tfStateVersions,
} from "@repo/cloud-core/db/schema";
import { createRootKeyRing, type RootKeyRing } from "@repo/cloud-core/platform";
import { oauthClientCredentialsSchema } from "@repo/schemas/cloud";
import {
  type PlatformCaller,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const ISSUER = `${API}/api/auth`;
const AUTH_APP = "https://auth.denizlg24.com";
/**
 * The secret every platform suite shares: the JWT plugin encrypts its signing
 * key with it, and `auth_jwks` outlives a suite, so a suite with a secret of
 * its own cannot read the key an earlier one left behind.
 */
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const PLATFORM_KV =
  "/resourceGroups/platform/providers/Deniz.KeyVault/vaults/platform-kv";

const ROOT_1 = randomBytes(32);

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

function md5Base64(body: string): string {
  return createHash("md5").update(body).digest("base64");
}

function stateDocument(serial: number, canary: string): string {
  // Deliberate odd whitespace and non-ASCII so a re-serialised body differs.
  return `{\n  "version": 4,\n    "serial": ${serial},  "lineage": "6a1f-ünï",\n  "canary": "${canary}", "outputs": {}, "resources": []\n}\n`;
}

interface LockInfo {
  ID: string;
  Operation: string;
  Info: string;
  Who: string;
  Version: string;
  Created: string;
  Path: string;
}

function lockInfo(id: string): LockInfo {
  return {
    ID: id,
    Operation: "OperationTypeApply",
    Info: "",
    Who: "deniz@mac",
    Version: "1.11.0",
    Created: "2026-12-03T10:00:00.000000Z",
    Path: "",
  };
}

const lockInfoSchema = z.object({
  ID: z.string(),
  Operation: z.string(),
  Info: z.string(),
  Who: z.string(),
  Version: z.string(),
  Created: z.string(),
  Path: z.string(),
});

const tokenSchema = z.object({ access_token: z.string() });

type Auth =
  | { kind: "cookie" }
  | { kind: "none" }
  | { kind: "header"; value: string };

interface Call {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  auth?: Auth;
}

type LockVariant = "POST" | "PUT" | "CUSTOM";
const LOCK_VARIANTS: LockVariant[] = ["POST", "PUT", "CUSTOM"];

describeDb("Terraform state backend under /platform/v1/tfstate", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [AUTH_APP],
    oauth: {
      authAppUrl: AUTH_APP,
      resources: {
        api: API,
        web: "https://denizlg24.com",
        mcp: "https://mcp.denizlg24.com/mcp",
        status: "https://status.denizlg24.com",
        macros: "https://macros.denizlg24.com",
        speech: "https://speech.denizlg24.com",
      },
    },
  });

  function appWith(kms: RootKeyRing | null) {
    return createCloudApiApp({
      auth,
      db,
      oauth: { issuer: ISSUER, audience: API },
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [AUTH_APP],
      resourceManager: resourceManagerRoutes({ db, kms }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "tfstate-routes-preview-share-secret-32b",
      }),
    });
  }

  const app = appWith(createRootKeyRing(new Map([["root-1", ROOT_1]])));
  const noKmsApp = appWith(null);

  let superCookie = "";
  let bearerToken = "";

  async function seedSuperuser(username: string): Promise<string> {
    const id = crypto.randomUUID();
    const password = `${username}-password-123`;
    const hash = await Bun.password.hash(password, {
      algorithm: "argon2id",
      memoryCost: 65_536,
      timeCost: 3,
    });
    const now = new Date();
    await db.insert(authUser).values({
      id,
      createdAt: now,
      displayUsername: username,
      email: `${username}@example.com`,
      emailVerified: false,
      name: username,
      realm: "cloud",
      role: "admin",
      status: "active",
      twoFactorEnabled: false,
      updatedAt: now,
      username,
    });
    await db.insert(authAccount).values({
      id: `credential:${id}`,
      accountId: id,
      createdAt: now,
      issuer: CREDENTIAL_ACCOUNT_ISSUER,
      password: hash,
      providerId: "credential",
      updatedAt: now,
      userId: id,
    });
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash: hash,
      role: "superuser",
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    const signIn = await auth.api.signInUsername({
      body: { password, username },
      returnHeaders: true,
    });
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
    return cookieHeader(signIn.headers);
  }

  /** A `client_credentials` access token for the API, as `dz` would hold. */
  async function mintApiToken(): Promise<string> {
    const created = await app.request(`${API}/api/oauth/clients`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superCookie },
      body: JSON.stringify({
        kind: "service",
        name: "tfstate-test",
        resources: [API],
      }),
    });
    expect(created.status).toBe(201);
    const client = oauthClientCredentialsSchema.parse(
      z.object({ data: z.unknown() }).parse(await created.json()).data,
    );
    if (client.clientSecret === null) throw new Error("expected a secret");
    const basic = Buffer.from(
      `${client.clientId}:${client.clientSecret}`,
    ).toString("base64");
    const token = await app.request(`${API}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: API,
        scope: "superuser",
      }),
    });
    expect(token.status).toBe(200);
    return tokenSchema.parse(await token.json()).access_token;
  }

  async function call(
    path: string,
    {
      method = "GET",
      body,
      headers = {},
      auth = { kind: "cookie" },
    }: Call = {},
    target: ReturnType<typeof appWith> = app,
  ): Promise<Response> {
    const all: Record<string, string> = { ...headers };
    if (auth.kind === "cookie") all.cookie = superCookie;
    if (auth.kind === "header") all.authorization = auth.value;
    if (body !== undefined && all["content-type"] === undefined) {
      all["content-type"] = "application/json";
    }
    return await target.request(`${BASE}${path}`, {
      method,
      headers: all,
      body,
    });
  }

  const tf = (workspace: string, query = "") => `/tfstate/${workspace}${query}`;

  async function putState(
    workspace: string,
    body: string,
    options: { lockId?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const query =
      options.lockId === undefined
        ? ""
        : `?ID=${encodeURIComponent(options.lockId)}`;
    return await call(tf(workspace, query), {
      method: "POST",
      body,
      headers: options.headers,
    });
  }

  async function deleteState(
    workspace: string,
    lockId?: string,
  ): Promise<Response> {
    const query =
      lockId === undefined ? "" : `?ID=${encodeURIComponent(lockId)}`;
    return await call(tf(workspace, query), { method: "DELETE" });
  }

  async function lock(
    workspace: string,
    info: LockInfo,
    variant: LockVariant = "POST",
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const body = JSON.stringify(info);
    if (variant === "CUSTOM") {
      return await call(tf(workspace), { method: "LOCK", body, headers });
    }
    return await call(`${tf(workspace)}/lock`, {
      method: variant,
      body,
      headers,
    });
  }

  async function unlock(
    workspace: string,
    body: string,
    variant: LockVariant = "POST",
  ): Promise<Response> {
    if (variant === "CUSTOM") {
      return await call(tf(workspace), { method: "UNLOCK", body });
    }
    return await call(`${tf(workspace)}/unlock`, { method: variant, body });
  }

  async function expectError(
    response: Response,
    status: number,
    code?: string,
  ): Promise<void> {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    if (code !== undefined) expect(body.error.code).toBe(code);
  }

  async function expectLocked(
    response: Response,
    held: LockInfo,
  ): Promise<void> {
    expect(response.status).toBe(423);
    expect(lockInfoSchema.parse(await response.json())).toEqual(held);
  }

  async function bytesOf(response: Response): Promise<Uint8Array> {
    return new Uint8Array(await response.arrayBuffer());
  }

  async function expectState(workspace: string, body: string): Promise<void> {
    const response = await call(tf(workspace));
    expect(response.status).toBe(200);
    expect(await bytesOf(response)).toEqual(new TextEncoder().encode(body));
  }

  async function storedRows(workspace: string) {
    return await db
      .select({
        version: tfStateVersions.version,
        ciphertext: tfStateVersions.ciphertext,
      })
      .from(tfStateVersions)
      .where(eq(tfStateVersions.workspace, workspace))
      .orderBy(asc(tfStateVersions.version));
  }

  async function activityFor(workspace: string) {
    return await db
      .select({
        caller: rmActivity.caller,
        groupName: rmActivity.groupName,
        action: rmActivity.action,
      })
      .from(rmActivity)
      .where(eq(rmActivity.groupName, workspace))
      .orderBy(asc(rmActivity.ts));
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${tfStateVersions}, ${tfStateLocks}, ${rmActivity}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authOauthClient}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedSuperuser("tf-owner");
    bearerToken = await mintApiToken();
    await db.insert(rmResourceGroups).values({
      name: "platform",
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("before the platform-kv vault exists", () => {
    test("GET answers 503", async () => {
      const response = await call(tf("no-vault"));
      expect(response.status).toBe(503);
    });

    test("POST answers 503 and stores nothing", async () => {
      const response = await putState("no-vault", stateDocument(1, "nv"));
      expect(response.status).toBe(503);
      expect(await storedRows("no-vault")).toHaveLength(0);
    });

    test("DELETE answers 503", async () => {
      const response = await deleteState("no-vault");
      expect(response.status).toBe(503);
    });
  });

  describe("with the platform-kv vault", () => {
    beforeAll(async () => {
      const created = await call(PLATFORM_KV, { method: "PUT", body: "{}" });
      expect(created.status).toBe(201);
    });

    describe("without a KMS root key", () => {
      test("GET answers 503", async () => {
        const response = await call(tf("no-kms"), {}, noKmsApp);
        expect(response.status).toBe(503);
      });

      test("POST answers 503 and stores nothing", async () => {
        const response = await call(
          tf("no-kms"),
          { method: "POST", body: stateDocument(1, "nk") },
          noKmsApp,
        );
        expect(response.status).toBe(503);
        expect(await storedRows("no-kms")).toHaveLength(0);
      });

      test("DELETE answers 503", async () => {
        const response = await call(
          tf("no-kms"),
          { method: "DELETE" },
          noKmsApp,
        );
        expect(response.status).toBe(503);
      });
    });

    describe("read and write", () => {
      test("GET with no state answers 204 with an empty body", async () => {
        const response = await call(tf("fresh"));
        expect(response.status).toBe(204);
        expect((await bytesOf(response)).length).toBe(0);
      });

      test("GET after a POST returns the identical bytes as application/json", async () => {
        const body = stateDocument(1, "roundtrip-canary");
        const put = await putState("roundtrip", body);
        expect(put.ok).toBe(true);
        const response = await call(tf("roundtrip"));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type") ?? "").toContain(
          "application/json",
        );
        expect(await bytesOf(response)).toEqual(new TextEncoder().encode(body));
      });

      test("a later POST replaces what GET returns", async () => {
        const second = stateDocument(2, "roundtrip-second");
        expect((await putState("roundtrip", second)).ok).toBe(true);
        await expectState("roundtrip", second);
      });

      test("a POST whose Content-MD5 matches the body succeeds", async () => {
        const body = stateDocument(1, "md5-ok");
        const response = await putState("md5-ok", body, {
          headers: { "content-md5": md5Base64(body) },
        });
        expect(response.ok).toBe(true);
        await expectState("md5-ok", body);
      });
    });

    describe("rejected writes", () => {
      test("a non-JSON body is 400 and leaves the state unchanged", async () => {
        const original = stateDocument(1, "bad-body-original");
        expect((await putState("bad-body", original)).ok).toBe(true);
        const response = await putState("bad-body", "this is not json {");
        expect(response.status).toBe(400);
        await expectState("bad-body", original);
      });

      test("an empty body is 400 and leaves the state unchanged", async () => {
        const response = await putState("bad-body", "");
        expect(response.status).toBe(400);
        await expectState("bad-body", stateDocument(1, "bad-body-original"));
      });

      test("an empty body on a workspace with no state stores nothing", async () => {
        const response = await putState("empty-first", "");
        expect(response.status).toBe(400);
        expect(await storedRows("empty-first")).toHaveLength(0);
      });

      test("a Content-MD5 that does not match the body is 400 and stores nothing", async () => {
        const body = stateDocument(1, "md5-bad");
        const response = await putState("md5-bad", body, {
          headers: { "content-md5": md5Base64(`${body} `) },
        });
        expect(response.status).toBe(400);
        expect(await storedRows("md5-bad")).toHaveLength(0);
        expect((await call(tf("md5-bad"))).status).toBe(204);
      });
    });

    describe("workspace names", () => {
      const invalid: [string, string][] = [
        ["a single character", "a"],
        ["a leading digit", "9ab"],
        ["a leading hyphen", "-ab"],
        ["an uppercase letter", "Prod"],
        ["an underscore", "a_b"],
        ["a dot", "a.b"],
        ["64 characters", `a${"b".repeat(63)}`],
      ];

      for (const [label, workspace] of invalid) {
        test(`${label} is 400 INVALID_WORKSPACE on GET`, async () => {
          await expectError(
            await call(tf(workspace)),
            400,
            "INVALID_WORKSPACE",
          );
        });
      }

      test("an invalid workspace is 400 INVALID_WORKSPACE on POST and stores nothing", async () => {
        await expectError(
          await putState("Bad_Name", stateDocument(1, "x")),
          400,
          "INVALID_WORKSPACE",
        );
        expect(await storedRows("Bad_Name")).toHaveLength(0);
      });

      test("an invalid workspace is 400 INVALID_WORKSPACE on lock", async () => {
        await expectError(
          await lock("Bad_Name", lockInfo("a")),
          400,
          "INVALID_WORKSPACE",
        );
      });

      test("two characters is the shortest valid name", async () => {
        expect((await call(tf("ab"))).status).toBe(204);
      });

      test("63 characters is the longest valid name", async () => {
        const workspace = `a${"b".repeat(62)}`;
        expect((await call(tf(workspace))).status).toBe(204);
        const body = stateDocument(1, "long-name");
        expect((await putState(workspace, body)).ok).toBe(true);
        await expectState(workspace, body);
      });

      test("digits and hyphens after the first letter are valid", async () => {
        expect((await call(tf("a1-b2-"))).status).toBe(204);
      });
    });

    describe("encryption at rest", () => {
      const canary = "at-rest-canary-7f3e";

      test("the stored row is not the plaintext and does not contain it", async () => {
        const body = stateDocument(1, canary);
        expect((await putState("sealed", body)).ok).toBe(true);
        const rows = await storedRows("sealed");
        expect(rows).toHaveLength(1);
        const ciphertext = rows[0]?.ciphertext ?? "";
        expect(ciphertext).not.toBe(body);
        expect(ciphertext.includes(canary)).toBe(false);
        expect(
          ciphertext.includes(
            Buffer.from(body).toString("base64").slice(0, 24),
          ),
        ).toBe(false);
        expect(
          ciphertext.includes(Buffer.from(body).toString("hex").slice(0, 24)),
        ).toBe(false);
      });

      test("ciphertext copied into another workspace does not decrypt", async () => {
        const [row] = await storedRows("sealed");
        if (row === undefined) throw new Error("expected a stored version");
        await db.insert(tfStateVersions).values({
          workspace: "sealed-copy",
          version: row.version,
          ciphertext: row.ciphertext,
        });
        const response = await call(tf("sealed-copy"));
        expect(response.status).not.toBe(200);
        expect(response.status).not.toBe(204);
        expect((await response.text()).includes(canary)).toBe(false);
      });

      test("ciphertext copied to another version of the same workspace does not decrypt", async () => {
        const [row] = await storedRows("sealed");
        if (row === undefined) throw new Error("expected a stored version");
        await db.insert(tfStateVersions).values({
          workspace: "sealed",
          version: row.version + 1,
          ciphertext: row.ciphertext,
        });
        const response = await call(tf("sealed"));
        expect(response.status).not.toBe(200);
        expect(response.status).not.toBe(204);
        expect((await response.text()).includes(canary)).toBe(false);
      });
    });

    describe("history", () => {
      test("only the newest 20 versions are kept and GET returns the latest", async () => {
        const bodies: string[] = [];
        for (let serial = 1; serial <= 22; serial++) {
          const body = stateDocument(serial, `history-${serial}`);
          bodies.push(body);
          const response = await putState("history", body);
          expect(response.ok).toBe(true);
        }
        const rows = await storedRows("history");
        expect(rows).toHaveLength(20);
        const versions = rows.map((row) => row.version);
        const newest = Math.max(...versions);
        expect(versions).toEqual(
          Array.from({ length: 20 }, (_, index) => newest - 19 + index),
        );
        await expectState("history", bodies[21] ?? "");
      });

      test("exactly 20 writes keeps all 20", async () => {
        for (let serial = 1; serial <= 20; serial++) {
          const response = await putState(
            "history-twenty",
            stateDocument(serial, `twenty-${serial}`),
          );
          expect(response.ok).toBe(true);
        }
        expect(await storedRows("history-twenty")).toHaveLength(20);
      });
    });

    describe("locking", () => {
      test("LOCK answers 200 echoing the lock info", async () => {
        const info = lockInfo("lock-a");
        const response = await lock("locking", info);
        expect(response.status).toBe(200);
        expect(lockInfoSchema.parse(await response.json())).toEqual(info);
      });

      test("a second LOCK with another ID is 423 with the held lock info", async () => {
        await expectLocked(
          await lock("locking", lockInfo("lock-b")),
          lockInfo("lock-a"),
        );
      });

      test("a second LOCK with the same ID is 423 with the held lock info", async () => {
        await expectLocked(
          await lock("locking", lockInfo("lock-a")),
          lockInfo("lock-a"),
        );
      });

      test("POST without ?ID while locked is 423 and does not write", async () => {
        const response = await putState("locking", stateDocument(1, "no-id"));
        await expectLocked(response, lockInfo("lock-a"));
        expect(await storedRows("locking")).toHaveLength(0);
      });

      test("POST with another ID while locked is 423 and does not write", async () => {
        const response = await putState(
          "locking",
          stateDocument(1, "wrong-id"),
          { lockId: "lock-b" },
        );
        await expectLocked(response, lockInfo("lock-a"));
        expect(await storedRows("locking")).toHaveLength(0);
      });

      test("POST with the holder's ID writes", async () => {
        const body = stateDocument(1, "holder-writes");
        const response = await putState("locking", body, {
          lockId: "lock-a",
        });
        expect(response.ok).toBe(true);
        await expectState("locking", body);
      });

      test("DELETE without ?ID while locked is 423 and keeps the state", async () => {
        await expectLocked(await deleteState("locking"), lockInfo("lock-a"));
        await expectState("locking", stateDocument(1, "holder-writes"));
      });

      test("DELETE with another ID while locked is 423 and keeps the state", async () => {
        await expectLocked(
          await deleteState("locking", "lock-b"),
          lockInfo("lock-a"),
        );
        await expectState("locking", stateDocument(1, "holder-writes"));
      });

      test("UNLOCK with a wrong ID is 423 and the lock stays", async () => {
        const response = await unlock(
          "locking",
          JSON.stringify(lockInfo("lock-b")),
        );
        expect(response.status).toBe(423);
        await expectLocked(
          await putState("locking", stateDocument(2, "still-locked")),
          lockInfo("lock-a"),
        );
      });

      test("UNLOCK with the holder's ID answers 200 and writes then need no ID", async () => {
        const response = await unlock(
          "locking",
          JSON.stringify(lockInfo("lock-a")),
        );
        expect(response.status).toBe(200);
        const body = stateDocument(2, "after-unlock");
        expect((await putState("locking", body)).ok).toBe(true);
        await expectState("locking", body);
      });

      test("UNLOCK when nothing is locked answers 200", async () => {
        const response = await unlock(
          "never-locked",
          JSON.stringify(lockInfo("whatever")),
        );
        expect(response.status).toBe(200);
      });

      test("UNLOCK with an empty body force-unlocks", async () => {
        expect((await lock("forced", lockInfo("lock-f"))).status).toBe(200);
        const response = await unlock("forced", "");
        expect(response.status).toBe(200);
        const body = stateDocument(1, "after-force");
        expect((await putState("forced", body)).ok).toBe(true);
        await expectState("forced", body);
      });

      test("DELETE with the holder's ID removes the state", async () => {
        expect((await lock("del-locked", lockInfo("lock-d"))).status).toBe(200);
        expect(
          (
            await putState("del-locked", stateDocument(1, "doomed"), {
              lockId: "lock-d",
            })
          ).ok,
        ).toBe(true);
        expect((await deleteState("del-locked", "lock-d")).ok).toBe(true);
        expect((await call(tf("del-locked"))).status).toBe(204);
      });

      test("a lock is per workspace", async () => {
        expect((await lock("iso-one", lockInfo("lock-i"))).status).toBe(200);
        const body = stateDocument(1, "iso-two");
        expect((await putState("iso-two", body)).ok).toBe(true);
        expect((await lock("iso-two", lockInfo("lock-j"))).status).toBe(200);
      });
    });

    describe("lock and unlock addresses", () => {
      for (const variant of LOCK_VARIANTS) {
        const label =
          variant === "CUSTOM"
            ? "custom LOCK on the state address"
            : `${variant} on <ws>/lock`;
        test(`${label} takes the lock`, async () => {
          const workspace = `via-lock-${variant.toLowerCase()}`;
          const info = lockInfo(`id-${variant}`);
          const response = await lock(workspace, info, variant);
          expect(response.status).toBe(200);
          expect(lockInfoSchema.parse(await response.json())).toEqual(info);
          await expectLocked(
            await putState(workspace, stateDocument(1, "x")),
            info,
          );
          await expectLocked(
            await lock(workspace, lockInfo("other"), variant),
            info,
          );
        });
      }

      for (const variant of LOCK_VARIANTS) {
        const label =
          variant === "CUSTOM"
            ? "custom UNLOCK on the state address"
            : `${variant} on <ws>/unlock`;
        test(`${label} releases the lock`, async () => {
          const workspace = `via-unlock-${variant.toLowerCase()}`;
          const info = lockInfo(`id-${variant}`);
          expect((await lock(workspace, info)).status).toBe(200);
          const response = await unlock(
            workspace,
            JSON.stringify(info),
            variant,
          );
          expect(response.status).toBe(200);
          expect(
            (await putState(workspace, stateDocument(1, "freed"))).ok,
          ).toBe(true);
        });
      }
    });

    describe("delete", () => {
      test("DELETE removes the state and GET then answers 204", async () => {
        expect(
          (await putState("deleted", stateDocument(1, "gone-soon"))).ok,
        ).toBe(true);
        const response = await deleteState("deleted");
        expect(response.ok).toBe(true);
        const after = await call(tf("deleted"));
        expect(after.status).toBe(204);
        expect((await bytesOf(after)).length).toBe(0);
      });
    });

    describe("authentication", () => {
      test("no credentials is 401 on GET", async () => {
        const response = await call(tf("auth-ws"), { auth: { kind: "none" } });
        expect(response.status).toBe(401);
      });

      test("no credentials is 401 on POST and stores nothing", async () => {
        const response = await call(tf("auth-ws"), {
          method: "POST",
          body: stateDocument(1, "anon"),
          auth: { kind: "none" },
        });
        expect(response.status).toBe(401);
        expect(await storedRows("auth-ws")).toHaveLength(0);
      });

      test("no credentials is 401 on lock", async () => {
        const response = await call(`${tf("auth-ws")}/lock`, {
          method: "POST",
          body: JSON.stringify(lockInfo("anon")),
          auth: { kind: "none" },
        });
        expect(response.status).toBe(401);
      });

      test("the bearer token itself is accepted on other platform routes", async () => {
        const response = await call("/resourceGroups", {
          auth: { kind: "header", value: `Bearer ${bearerToken}` },
        });
        expect(response.status).toBe(200);
      });

      test("a bearer token authenticates a state write and read", async () => {
        const bearer = `Bearer ${bearerToken}`;
        const body = stateDocument(1, "bearer-auth");
        const put = await call(tf("bearer-ws"), {
          method: "POST",
          body,
          auth: { kind: "header", value: bearer },
        });
        expect(put.ok).toBe(true);
        const get = await call(tf("bearer-ws"), {
          auth: { kind: "header", value: bearer },
        });
        expect(get.status).toBe(200);
        expect(await bytesOf(get)).toEqual(new TextEncoder().encode(body));
      });

      test("a bearer token authenticates lock and unlock", async () => {
        const bearer = `Bearer ${bearerToken}`;
        const info = lockInfo("bearer");
        const locked = await call(`${tf("bearer-lock")}/lock`, {
          method: "POST",
          body: JSON.stringify(info),
          auth: { kind: "header", value: bearer },
        });
        expect(locked.status).toBe(200);
        const unlocked = await call(`${tf("bearer-lock")}/unlock`, {
          method: "POST",
          body: JSON.stringify(info),
          auth: { kind: "header", value: bearer },
        });
        expect(unlocked.status).toBe(200);
      });

      test("Basic dz:<valid token> is 401 on a state read", async () => {
        const basic = `Basic ${Buffer.from(`dz:${bearerToken}`).toString("base64")}`;
        const response = await call(tf("basic-ws"), {
          auth: { kind: "header", value: basic },
        });
        expect(response.status).toBe(401);
      });

      test("Basic dz:<valid token> is 401 on a state write and stores nothing", async () => {
        const basic = `Basic ${Buffer.from(`dz:${bearerToken}`).toString("base64")}`;
        const response = await call(tf("basic-ws"), {
          method: "POST",
          body: stateDocument(1, "basic-auth"),
          auth: { kind: "header", value: basic },
        });
        expect(response.status).toBe(401);
        expect(await storedRows("basic-ws")).toHaveLength(0);
      });

      test("Basic dz:<valid token> is 401 on lock and takes no lock", async () => {
        const basic = `Basic ${Buffer.from(`dz:${bearerToken}`).toString("base64")}`;
        const response = await call(`${tf("basic-lock")}/lock`, {
          method: "POST",
          body: JSON.stringify(lockInfo("basic")),
          auth: { kind: "header", value: basic },
        });
        expect(response.status).toBe(401);
        const second = await call(`${tf("basic-lock")}/lock`, {
          method: "POST",
          body: JSON.stringify(lockInfo("after-basic")),
          auth: { kind: "header", value: `Bearer ${bearerToken}` },
        });
        expect(second.status).toBe(200);
      });

      test("Basic dz:<valid token> is 401 on other /platform/v1 paths", async () => {
        const basic = `Basic ${Buffer.from(`dz:${bearerToken}`).toString("base64")}`;
        const response = await call("/resourceGroups", {
          auth: { kind: "header", value: basic },
        });
        expect(response.status).toBe(401);
      });

      test("Basic with a password that is not a valid token is 401", async () => {
        const basic = `Basic ${Buffer.from("dz:not-a-token").toString("base64")}`;
        const response = await call(tf("basic-ws"), {
          auth: { kind: "header", value: basic },
        });
        expect(response.status).toBe(401);
      });
    });

    describe("activity", () => {
      async function expectOneNewRow(
        workspace: string,
        before: number,
        caller: PlatformCaller,
      ): Promise<void> {
        const rows = await activityFor(workspace);
        expect(rows).toHaveLength(before + 1);
        const last = rows.at(-1);
        expect(last?.caller).toBe(caller);
        expect(last?.groupName).toBe(workspace);
      }

      test("a successful put records one row by terraform in the workspace's group", async () => {
        const before = (await activityFor("audited")).length;
        expect(
          (await putState("audited", stateDocument(1, "audited"))).ok,
        ).toBe(true);
        await expectOneNewRow("audited", before, "terraform");
      });

      test("a successful lock records one row by terraform", async () => {
        const before = (await activityFor("audited")).length;
        expect((await lock("audited", lockInfo("audit-lock"))).status).toBe(
          200,
        );
        await expectOneNewRow("audited", before, "terraform");
      });

      test("a successful unlock records one row by terraform", async () => {
        const before = (await activityFor("audited")).length;
        expect(
          (await unlock("audited", JSON.stringify(lockInfo("audit-lock"))))
            .status,
        ).toBe(200);
        await expectOneNewRow("audited", before, "terraform");
      });

      test("a successful delete records one row by terraform", async () => {
        const before = (await activityFor("audited")).length;
        expect((await deleteState("audited")).ok).toBe(true);
        await expectOneNewRow("audited", before, "terraform");
      });

      test("X-Platform-Caller overrides the caller on a put", async () => {
        const before = (await activityFor("audited-cli")).length;
        const response = await putState(
          "audited-cli",
          stateDocument(1, "cli"),
          { headers: { "x-platform-caller": "cli" } },
        );
        expect(response.ok).toBe(true);
        await expectOneNewRow("audited-cli", before, "cli");
      });

      test("X-Platform-Caller overrides the caller on a lock", async () => {
        const before = (await activityFor("audited-cli")).length;
        const response = await lock(
          "audited-cli",
          lockInfo("cli-lock"),
          "POST",
          { "x-platform-caller": "cli" },
        );
        expect(response.status).toBe(200);
        await expectOneNewRow("audited-cli", before, "cli");
      });
    });
  });
});
