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
  platformAccessTokens,
  rmActivity,
  rmOperations,
  tfStateLocks,
  tfStateVersions,
} from "@repo/cloud-core/db/schema";
import {
  createAccessToken,
  createRootKeyRing,
} from "@repo/cloud-core/platform";
import { oauthClientCredentialsSchema } from "@repo/schemas/cloud";
import {
  type AccessToken,
  accessTokenListSchema,
  type CreatedAccessToken,
  createdAccessTokenSchema,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, tfstate and access token tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const ISSUER = `${API}/api/auth`;
const AUTH_APP = "https://auth.denizlg24.com";
/** Shared by every platform suite: `auth_jwks` outlives a suite. */
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
/** tfstate is encrypted under this vault; without it every tfstate call is 503. */
const PLATFORM_KV =
  "/resourceGroups/platform/providers/Deniz.KeyVault/vaults/platform-kv";
const DAY_MS = 24 * 60 * 60 * 1000;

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

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stateDocument(serial: number, canary: string): string {
  return `{"version":4,"serial":${serial},"lineage":"pat-lineage","canary":"${canary}","outputs":{},"resources":[]}\n`;
}

function lockInfo(id: string) {
  return {
    ID: id,
    Operation: "OperationTypeApply",
    Info: "",
    Who: "deniz@mac",
    Version: "1.11.0",
    Created: "2026-12-08T10:00:00.000000Z",
    Path: "",
  };
}

const tokenSchema = z.object({ access_token: z.string() });

type Auth =
  | { kind: "cookie"; cookie?: string }
  | { kind: "none" }
  | { kind: "bearer"; token: string };

interface Call {
  method?: string;
  json?: unknown;
  body?: string;
  headers?: Record<string, string>;
  auth?: Auth;
}

describeDb("personal access tokens under /platform/v1", () => {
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
  const app = createCloudApiApp({
    auth,
    db,
    oauth: { issuer: ISSUER, audience: API },
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [AUTH_APP],
    resourceManager: resourceManagerRoutes({
      db,
      kms: createRootKeyRing(new Map([["root-1", randomBytes(32)]])),
    }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "access-token-routes-preview-share-secret",
    }),
  });

  let ownerCookie = "";
  let otherCookie = "";
  let recheckOwnerId = "";

  async function seedSuperuser(
    username: string,
  ): Promise<{ id: string; cookie: string }> {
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
    return { id, cookie: cookieHeader(signIn.headers) };
  }

  /** A `client_credentials` access token for the API, as `dz` would hold. */
  async function mintOauthToken(): Promise<string> {
    const created = await app.request(`${API}/api/oauth/clients`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        kind: "service",
        name: "access-token-test",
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
      json,
      body,
      headers = {},
      auth = { kind: "cookie" },
    }: Call = {},
  ): Promise<Response> {
    const all: Record<string, string> = { ...headers };
    if (auth.kind === "cookie") all.cookie = auth.cookie ?? ownerCookie;
    if (auth.kind === "bearer") all.authorization = `Bearer ${auth.token}`;
    const payload = json === undefined ? body : JSON.stringify(json);
    if (payload !== undefined && all["content-type"] === undefined) {
      all["content-type"] = "application/json";
    }
    return await app.request(`${BASE}${path}`, {
      method,
      headers: all,
      body: payload,
    });
  }

  const bearer = (token: string): Auth => ({ kind: "bearer", token });

  async function expectError(
    response: Response,
    status: number,
    code?: string,
  ): Promise<void> {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    if (code !== undefined) expect(body.error.code).toBe(code);
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  async function createToken(
    input: Record<string, unknown>,
    cookie: string = ownerCookie,
  ): Promise<CreatedAccessToken> {
    const response = await call("/accessTokens", {
      method: "POST",
      json: input,
      auth: { kind: "cookie", cookie },
    });
    expect(response.status).toBe(201);
    return createdAccessTokenSchema.parse(await response.json());
  }

  async function listTokens(
    cookie: string = ownerCookie,
  ): Promise<AccessToken[]> {
    const response = await call("/accessTokens", {
      auth: { kind: "cookie", cookie },
    });
    expect(response.status).toBe(200);
    return accessTokenListSchema.parse(await response.json()).value;
  }

  async function listed(id: string): Promise<AccessToken | undefined> {
    return (await listTokens()).find((token) => token.id === id);
  }

  async function waitForLastUsed(id: string): Promise<string | null> {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const token = await listed(id);
      if (token?.lastUsedAt != null) return token.lastUsedAt;
      await Bun.sleep(50);
    }
    return (await listed(id))?.lastUsedAt ?? null;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${platformAccessTokens}, ${tfStateVersions}, ${tfStateLocks}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authOauthClient}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    ownerCookie = (await seedSuperuser("pat-owner")).cookie;
    otherCookie = (await seedSuperuser("pat-other")).cookie;
    recheckOwnerId = (await seedSuperuser("pat-recheck")).id;
    await db.insert(rmResourceGroups).values([
      { name: "platform", createdBy: "portal", lastModifiedBy: "portal" },
      { name: "pat-alpha", createdBy: "portal", lastModifiedBy: "portal" },
    ]);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("POST /accessTokens", () => {
    test("creates a token and returns its secret once, uncached", async () => {
      const before = Date.now();
      const response = await call("/accessTokens", {
        method: "POST",
        json: { name: "laptop", scope: "read", expiresInDays: 30 },
      });
      const after = Date.now();
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const created = createdAccessTokenSchema.parse(await response.json());
      expect(created.token).toMatch(/^dzp_[0-9A-Za-z]{40}$/);
      expect(created.accessToken.prefix).toBe(created.token.slice(0, 8));
      expect(created.accessToken.name).toBe("laptop");
      expect(created.accessToken.scope).toBe("read");
      expect(created.accessToken.lastUsedAt).toBeNull();
      const expiresAt = Date.parse(created.accessToken.expiresAt ?? "");
      expect(expiresAt).toBeGreaterThanOrEqual(before + 30 * DAY_MS - 1_000);
      expect(expiresAt).toBeLessThanOrEqual(after + 30 * DAY_MS + 1_000);
      const createdAt = Date.parse(created.accessToken.createdAt);
      expect(createdAt).toBeGreaterThanOrEqual(before - 1_000);
      expect(createdAt).toBeLessThanOrEqual(after + 1_000);
    });

    test("the response carries exactly the documented fields", async () => {
      const created = await createToken({
        name: "shape",
        scope: "write",
        expiresInDays: null,
      });
      expect(Object.keys(created).sort()).toEqual(["accessToken", "token"]);
      expect(Object.keys(created.accessToken).sort()).toEqual([
        "createdAt",
        "expiresAt",
        "id",
        "lastUsedAt",
        "name",
        "prefix",
        "scope",
      ]);
    });

    test("expiresInDays null means no expiry", async () => {
      const created = await createToken({
        name: "forever",
        scope: "write",
        expiresInDays: null,
      });
      expect(created.accessToken.expiresAt).toBeNull();
    });

    test("an omitted expiresInDays means no expiry", async () => {
      const created = await createToken({ name: "omitted", scope: "read" });
      expect(created.accessToken.expiresAt).toBeNull();
    });

    test("accepts the boundary expiries of 1 and 3650 days", async () => {
      for (const days of [1, 3650]) {
        const before = Date.now();
        const created = await createToken({
          name: `days-${days}`,
          scope: "read",
          expiresInDays: days,
        });
        const expiresAt = Date.parse(created.accessToken.expiresAt ?? "");
        expect(Math.abs(expiresAt - (before + days * DAY_MS))).toBeLessThan(
          60_000,
        );
      }
    });

    test("trims the name and accepts exactly 64 characters after trimming", async () => {
      const name = "n".repeat(64);
      const created = await createToken({
        name: `   ${name}  `,
        scope: "read",
        expiresInDays: null,
      });
      expect(created.accessToken.name).toBe(name);
    });

    test("refuses an empty or whitespace-only name", async () => {
      for (const name of ["", "    "]) {
        await expectError(
          await call("/accessTokens", {
            method: "POST",
            json: { name, scope: "read", expiresInDays: null },
          }),
          400,
        );
      }
    });

    test("refuses a name of 65 characters after trimming", async () => {
      await expectError(
        await call("/accessTokens", {
          method: "POST",
          json: { name: ` ${"n".repeat(65)} `, scope: "read" },
        }),
        400,
      );
    });

    test("refuses a scope other than read or write", async () => {
      for (const scope of ["admin", "READ", "", "superuser"]) {
        await expectError(
          await call("/accessTokens", {
            method: "POST",
            json: { name: "scoped", scope, expiresInDays: null },
          }),
          400,
        );
      }
    });

    test("refuses a missing scope", async () => {
      await expectError(
        await call("/accessTokens", {
          method: "POST",
          json: { name: "unscoped" },
        }),
        400,
      );
    });

    test("refuses an expiry of 0, negative, fractional or over 3650 days", async () => {
      for (const expiresInDays of [0, -1, 1.5, 3651]) {
        await expectError(
          await call("/accessTokens", {
            method: "POST",
            json: { name: "bad-expiry", scope: "read", expiresInDays },
          }),
          400,
        );
      }
    });

    test("a refused create stores nothing", async () => {
      const before = (await listTokens()).length;
      await call("/accessTokens", {
        method: "POST",
        json: { name: "never", scope: "read", expiresInDays: 0 },
      });
      expect((await listTokens()).length).toBe(before);
    });
  });

  describe("GET /accessTokens", () => {
    test("lists the owner's tokens newest first", async () => {
      const a = await createToken({ name: "order-a", scope: "read" });
      await Bun.sleep(15);
      const b = await createToken({ name: "order-b", scope: "write" });
      await Bun.sleep(15);
      const c = await createToken({ name: "order-c", scope: "read" });
      const ids = (await listTokens())
        .map((token) => token.id)
        .filter((id) =>
          [a.accessToken.id, b.accessToken.id, c.accessToken.id].includes(id),
        );
      expect(ids).toEqual([
        c.accessToken.id,
        b.accessToken.id,
        a.accessToken.id,
      ]);
    });

    test("is ordered by createdAt descending throughout", async () => {
      const times = (await listTokens()).map((token) =>
        Date.parse(token.createdAt),
      );
      expect(times).toEqual([...times].sort((x, y) => y - x));
    });

    test("lists a created token with the same metadata the create returned", async () => {
      const created = await createToken({
        name: "round-trip",
        scope: "write",
        expiresInDays: 7,
      });
      expect(await listed(created.accessToken.id)).toEqual(created.accessToken);
    });

    test("does not list another owner's tokens", async () => {
      const theirs = await createToken(
        { name: "theirs", scope: "read" },
        otherCookie,
      );
      expect(await listed(theirs.accessToken.id)).toBeUndefined();
      expect(
        (await listTokens(otherCookie)).map((token) => token.id),
      ).toContain(theirs.accessToken.id);
    });

    test("never contains a secret or its sha256 hash", async () => {
      const created = await createToken({
        name: "redacted",
        scope: "write",
        expiresInDays: 30,
      });
      const response = await call("/accessTokens");
      const text = await response.text();
      expect(text).not.toContain(created.token);
      expect(text).not.toContain(sha256Hex(created.token));
      expect(text).not.toContain(created.token.slice(8));
    });
  });

  describe("DELETE /accessTokens/:id", () => {
    test("revokes: 204, then the token is refused and unlisted", async () => {
      const created = await createToken({ name: "doomed", scope: "write" });
      expect(
        (await call("/resourceGroups", { auth: bearer(created.token) })).status,
      ).toBe(200);

      const response = await call(`/accessTokens/${created.accessToken.id}`, {
        method: "DELETE",
      });
      expect(response.status).toBe(204);

      await expectError(
        await call("/resourceGroups", { auth: bearer(created.token) }),
        401,
        "INVALID_ACCESS_TOKEN",
      );
      expect(await listed(created.accessToken.id)).toBeUndefined();
    });

    test("a second DELETE is 404 ACCESS_TOKEN_NOT_FOUND", async () => {
      const created = await createToken({ name: "twice", scope: "read" });
      expect(
        (
          await call(`/accessTokens/${created.accessToken.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(204);
      await expectError(
        await call(`/accessTokens/${created.accessToken.id}`, {
          method: "DELETE",
        }),
        404,
        "ACCESS_TOKEN_NOT_FOUND",
      );
    });

    test("an id that was never issued is 404 ACCESS_TOKEN_NOT_FOUND", async () => {
      await expectError(
        await call(`/accessTokens/${crypto.randomUUID()}`, {
          method: "DELETE",
        }),
        404,
        "ACCESS_TOKEN_NOT_FOUND",
      );
    });

    test("a non-uuid id is 400 INVALID_RESOURCE_ID", async () => {
      await expectError(
        await call("/accessTokens/not-a-uuid", { method: "DELETE" }),
        400,
        "INVALID_RESOURCE_ID",
      );
    });

    test("another owner's token is not found and keeps working", async () => {
      const theirs = await createToken(
        { name: "not-yours", scope: "read" },
        otherCookie,
      );
      await expectError(
        await call(`/accessTokens/${theirs.accessToken.id}`, {
          method: "DELETE",
        }),
        404,
        "ACCESS_TOKEN_NOT_FOUND",
      );
      expect(
        (await call("/resourceGroups", { auth: bearer(theirs.token) })).status,
      ).toBe(200);
    });
  });

  describe("bearer authentication and scope", () => {
    let readToken = "";
    let writeToken = "";

    beforeAll(async () => {
      readToken = (await createToken({ name: "reader", scope: "read" })).token;
      writeToken = (await createToken({ name: "writer", scope: "write" }))
        .token;
    });

    test("a read token reads platform routes", async () => {
      for (const path of [
        "/resourceGroups",
        "/resourceGroups/pat-alpha",
        "/notifications/preferences",
      ]) {
        const response = await call(path, { auth: bearer(readToken) });
        expect({ path, status: response.status }).toEqual({
          path,
          status: 200,
        });
      }
    });

    test("a read token is refused PUT with 403 INSUFFICIENT_SCOPE and changes nothing", async () => {
      await expectError(
        await call("/resourceGroups/pat-by-reader", {
          method: "PUT",
          json: {},
          auth: bearer(readToken),
        }),
        403,
        "INSUFFICIENT_SCOPE",
      );
      expect((await call("/resourceGroups/pat-by-reader")).status).toBe(404);
    });

    test("a read token is refused PATCH with 403 INSUFFICIENT_SCOPE", async () => {
      await expectError(
        await call("/resourceGroups/pat-alpha", {
          method: "PATCH",
          json: { tags: { by: "reader" } },
          headers: { "if-match": "*" },
          auth: bearer(readToken),
        }),
        403,
        "INSUFFICIENT_SCOPE",
      );
    });

    test("a read token is refused DELETE with 403 INSUFFICIENT_SCOPE and the group stays", async () => {
      await expectError(
        await call("/resourceGroups/pat-alpha", {
          method: "DELETE",
          auth: bearer(readToken),
        }),
        403,
        "INSUFFICIENT_SCOPE",
      );
      expect((await call("/resourceGroups/pat-alpha")).status).toBe(200);
    });

    test("a read token is refused POST with 403 INSUFFICIENT_SCOPE", async () => {
      await expectError(
        await call("/resourceGroups/pat-alpha/whatIf", {
          method: "POST",
          json: { resources: [] },
          auth: bearer(readToken),
        }),
        403,
        "INSUFFICIENT_SCOPE",
      );
    });

    test("a read token is refused PUT on notification preferences", async () => {
      await expectError(
        await call("/notifications/preferences", {
          method: "PUT",
          json: { matrix: { test: { email: false } } },
          auth: bearer(readToken),
        }),
        403,
        "INSUFFICIENT_SCOPE",
      );
    });

    test("a write token may PUT, PATCH and DELETE", async () => {
      const put = await call("/resourceGroups/pat-by-writer", {
        method: "PUT",
        json: {},
        auth: bearer(writeToken),
      });
      expect([200, 201]).toContain(put.status);

      const patch = await call("/resourceGroups/pat-by-writer", {
        method: "PATCH",
        json: { tags: { by: "writer" } },
        headers: { "if-match": "*" },
        auth: bearer(writeToken),
      });
      expect(patch.status).toBe(200);

      const remove = await call("/resourceGroups/pat-by-writer", {
        method: "DELETE",
        auth: bearer(writeToken),
      });
      expect(remove.status).toBe(204);
    });

    test("a write token is not refused POST for scope", async () => {
      const response = await call("/resourceGroups/pat-alpha/whatIf", {
        method: "POST",
        json: { resources: [] },
        auth: bearer(writeToken),
      });
      expect(response.status).not.toBe(401);
      expect(response.status).not.toBe(403);
    });

    test("a well-formed token that was never issued is 401 INVALID_ACCESS_TOKEN", async () => {
      await expectError(
        await call("/resourceGroups", {
          auth: bearer(`dzp_${"Q".repeat(40)}`),
        }),
        401,
        "INVALID_ACCESS_TOKEN",
      );
    });

    test("a malformed dzp_ bearer is 401 INVALID_ACCESS_TOKEN", async () => {
      const malformed = [
        `dzp_${"a".repeat(39)}`,
        `dzp_${"a".repeat(41)}`,
        `dzp_${"a".repeat(39)}-`,
        `dzp_${"a".repeat(39)}_`,
        `dzp_${"a".repeat(39)}é`,
        "dzp_",
        `${readToken.slice(0, -1)}!`,
      ];
      for (const token of malformed) {
        const response = await call("/resourceGroups", {
          auth: bearer(token),
        });
        expect({ token, status: response.status }).toEqual({
          token,
          status: 401,
        });
        const body = platformErrorResponseSchema.parse(await response.json());
        expect({ token, code: body.error.code }).toEqual({
          token,
          code: "INVALID_ACCESS_TOKEN",
        });
      }
    });

    test("an expired token is 401 INVALID_ACCESS_TOKEN", async () => {
      const issued = new Date(Date.now() - 2 * DAY_MS);
      const owner = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, "pat-owner"));
      const ownerId = owner[0]?.id;
      if (ownerId === undefined) throw new Error("no owner");
      const expired = await createAccessToken(
        db,
        ownerId,
        { name: "expired", scope: "write", expiresInDays: 1 },
        issued,
      );
      await expectError(
        await call("/resourceGroups", { auth: bearer(expired.token) }),
        401,
        "INVALID_ACCESS_TOKEN",
      );
    });
  });

  describe("tfstate under a token", () => {
    const WS = "pat-ws";
    const BODY = stateDocument(1, "original");
    let readToken = "";
    let writeToken = "";

    beforeAll(async () => {
      readToken = (await createToken({ name: "tf-reader", scope: "read" }))
        .token;
      writeToken = (await createToken({ name: "tf-writer", scope: "write" }))
        .token;
      const vault = await call(PLATFORM_KV, { method: "PUT", body: "{}" });
      expect(vault.status).toBe(201);
      const seeded = await call(`/tfstate/${WS}`, {
        method: "POST",
        body: BODY,
      });
      expect(seeded.status).toBe(200);
    });

    test("a read token reads state", async () => {
      const response = await call(`/tfstate/${WS}`, {
        auth: bearer(readToken),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(BODY);
    });

    test("a read token is refused every non-GET tfstate method", async () => {
      const lock = JSON.stringify(lockInfo("read-lock"));
      const attempts: {
        label: string;
        path: string;
        method: string;
        body?: string;
      }[] = [
        {
          label: "POST state",
          path: `/tfstate/${WS}`,
          method: "POST",
          body: stateDocument(2, "reader"),
        },
        { label: "DELETE state", path: `/tfstate/${WS}`, method: "DELETE" },
        { label: "LOCK", path: `/tfstate/${WS}`, method: "LOCK", body: lock },
        {
          label: "UNLOCK",
          path: `/tfstate/${WS}`,
          method: "UNLOCK",
          body: lock,
        },
        {
          label: "PUT lock",
          path: `/tfstate/${WS}/lock`,
          method: "PUT",
          body: lock,
        },
        {
          label: "POST lock",
          path: `/tfstate/${WS}/lock`,
          method: "POST",
          body: lock,
        },
        {
          label: "PUT unlock",
          path: `/tfstate/${WS}/unlock`,
          method: "PUT",
          body: lock,
        },
        {
          label: "POST unlock",
          path: `/tfstate/${WS}/unlock`,
          method: "POST",
          body: lock,
        },
      ];
      for (const attempt of attempts) {
        const response = await call(attempt.path, {
          method: attempt.method,
          body: attempt.body,
          auth: bearer(readToken),
        });
        expect({ attempt: attempt.label, status: response.status }).toEqual({
          attempt: attempt.label,
          status: 403,
        });
        const body = platformErrorResponseSchema.parse(await response.json());
        expect({ attempt: attempt.label, code: body.error.code }).toEqual({
          attempt: attempt.label,
          code: "INSUFFICIENT_SCOPE",
        });
      }
      const after = await call(`/tfstate/${WS}`);
      expect(await after.text()).toBe(BODY);
    });

    test("a write token may lock, write and unlock", async () => {
      const info = lockInfo("write-lock");
      const locked = await call(`/tfstate/${WS}`, {
        method: "LOCK",
        body: JSON.stringify(info),
        auth: bearer(writeToken),
      });
      expect(locked.status).toBe(200);

      const next = stateDocument(2, "writer");
      const written = await call(
        `/tfstate/${WS}?ID=${encodeURIComponent(info.ID)}`,
        { method: "POST", body: next, auth: bearer(writeToken) },
      );
      expect(written.status).toBe(200);

      const unlocked = await call(`/tfstate/${WS}`, {
        method: "UNLOCK",
        body: JSON.stringify(info),
        auth: bearer(writeToken),
      });
      expect(unlocked.status).toBe(200);

      expect(await (await call(`/tfstate/${WS}`)).text()).toBe(next);
    });
  });

  describe("/accessTokens needs a cookie session", () => {
    async function expectSessionRequired(
      token: string,
      attempts: readonly { method: string; path: string; json?: unknown }[],
    ): Promise<void> {
      for (const attempt of attempts) {
        const response = await call(attempt.path, {
          method: attempt.method,
          json: attempt.json,
          auth: bearer(token),
        });
        expect({ attempt: attempt.method, status: response.status }).toEqual({
          attempt: attempt.method,
          status: 403,
        });
        const body = platformErrorResponseSchema.parse(await response.json());
        expect({ attempt: attempt.method, code: body.error.code }).toEqual({
          attempt: attempt.method,
          code: "SESSION_REQUIRED",
        });
      }
    }

    test("a write token is refused GET, POST and DELETE with 403 SESSION_REQUIRED", async () => {
      const victim = await createToken({
        name: "no-mint-victim",
        scope: "read",
      });
      const write = await createToken({ name: "no-mint-w", scope: "write" });
      await expectSessionRequired(write.token, [
        { method: "GET", path: "/accessTokens" },
        {
          method: "POST",
          path: "/accessTokens",
          json: { name: "escalate", scope: "write" },
        },
        { method: "DELETE", path: `/accessTokens/${victim.accessToken.id}` },
      ]);
      expect(await listed(victim.accessToken.id)).toBeDefined();
      expect(
        (await listTokens()).filter((token) => token.name === "escalate"),
      ).toEqual([]);
    });

    test("a read token is refused GET with 403 SESSION_REQUIRED", async () => {
      const read = await createToken({ name: "no-list-r", scope: "read" });
      await expectSessionRequired(read.token, [
        { method: "GET", path: "/accessTokens" },
      ]);
    });

    test("a read token is refused POST and DELETE with SESSION_REQUIRED, not INSUFFICIENT_SCOPE", async () => {
      const victim = await createToken({
        name: "no-mint-victim-r",
        scope: "read",
      });
      const read = await createToken({ name: "no-mint-r", scope: "read" });
      await expectSessionRequired(read.token, [
        {
          method: "POST",
          path: "/accessTokens",
          json: { name: "escalate-r", scope: "write" },
        },
        { method: "DELETE", path: `/accessTokens/${victim.accessToken.id}` },
      ]);
      expect(await listed(victim.accessToken.id)).toBeDefined();
      expect(
        (await listTokens()).filter((token) => token.name === "escalate-r"),
      ).toEqual([]);
    });

    test("an OAuth bearer is refused every route with 403 SESSION_REQUIRED", async () => {
      const oauthToken = await mintOauthToken();
      const victim = await createToken({ name: "oauth-victim", scope: "read" });
      const attempts: { method: string; path: string; json?: unknown }[] = [
        { method: "GET", path: "/accessTokens" },
        {
          method: "POST",
          path: "/accessTokens",
          json: { name: "escalate-oauth", scope: "write" },
        },
        { method: "DELETE", path: `/accessTokens/${victim.accessToken.id}` },
      ];
      for (const attempt of attempts) {
        const response = await app.request(`${BASE}${attempt.path}`, {
          method: attempt.method,
          headers: {
            authorization: `Bearer ${oauthToken}`,
            "content-type": "application/json",
          },
          body:
            attempt.json === undefined
              ? undefined
              : JSON.stringify(attempt.json),
        });
        expect({ attempt: attempt.method, status: response.status }).toEqual({
          attempt: attempt.method,
          status: 403,
        });
        const body = platformErrorResponseSchema.parse(await response.json());
        expect({ attempt: attempt.method, code: body.error.code }).toEqual({
          attempt: attempt.method,
          code: "SESSION_REQUIRED",
        });
      }
      expect(await listed(victim.accessToken.id)).toBeDefined();
    });

    test("a cookie session reaches every route", async () => {
      expect((await call("/accessTokens")).status).toBe(200);
      const created = await createToken({ name: "cookie-ok", scope: "read" });
      expect(
        (
          await call(`/accessTokens/${created.accessToken.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(204);
    });
  });

  describe("lastUsedAt", () => {
    test("is null on creation, set by the first use, and held by a second use within 60s", async () => {
      const created = await createToken({ name: "usage", scope: "read" });
      expect(created.accessToken.lastUsedAt).toBeNull();
      expect((await listed(created.accessToken.id))?.lastUsedAt).toBeNull();

      const before = Date.now();
      expect(
        (await call("/resourceGroups", { auth: bearer(created.token) })).status,
      ).toBe(200);
      const first = await waitForLastUsed(created.accessToken.id);
      expect(first).not.toBeNull();
      const firstMs = Date.parse(first ?? "");
      expect(firstMs).toBeGreaterThanOrEqual(before - 1_000);
      expect(firstMs).toBeLessThanOrEqual(Date.now() + 1_000);

      await Bun.sleep(1_100);
      expect(
        (await call("/resourceGroups", { auth: bearer(created.token) })).status,
      ).toBe(200);
      await Bun.sleep(300);
      expect((await listed(created.accessToken.id))?.lastUsedAt).toBe(first);
    });
  });

  describe("the owner is re-checked on every request", () => {
    let token = "";

    beforeAll(async () => {
      token = (
        await createAccessToken(db, recheckOwnerId, {
          name: "recheck",
          scope: "read",
          expiresInDays: null,
        })
      ).token;
    });

    async function status(): Promise<number> {
      return (await call("/resourceGroups", { auth: bearer(token) })).status;
    }

    test("works while the owner is an enrolled, unbanned superuser", async () => {
      expect(await status()).toBe(200);
    });

    test("a banned owner's token is 401, and works again once unbanned", async () => {
      await db
        .update(authUser)
        .set({ banned: true })
        .where(eq(authUser.id, recheckOwnerId));
      expect(await status()).toBe(401);
      await db
        .update(authUser)
        .set({ banned: false })
        .where(eq(authUser.id, recheckOwnerId));
      expect(await status()).toBe(200);
    });

    test("an owner without TOTP enrolment gets 401, and works again once re-enrolled", async () => {
      await db
        .update(authUser)
        .set({ twoFactorEnabled: false })
        .where(eq(authUser.id, recheckOwnerId));
      await db
        .update(users)
        .set({ totpEnabled: false })
        .where(eq(users.id, recheckOwnerId));
      expect(await status()).toBe(401);
      await db
        .update(authUser)
        .set({ twoFactorEnabled: true })
        .where(eq(authUser.id, recheckOwnerId));
      await db
        .update(users)
        .set({ totpEnabled: true })
        .where(eq(users.id, recheckOwnerId));
      expect(await status()).toBe(200);
    });

    test("an owner demoted from superuser gets 401, and works again once promoted", async () => {
      await db
        .update(users)
        .set({ role: "user" })
        .where(eq(users.id, recheckOwnerId));
      expect(await status()).toBe(401);
      await db
        .update(users)
        .set({ role: "superuser" })
        .where(eq(users.id, recheckOwnerId));
      expect(await status()).toBe(200);
    });
  });
});
