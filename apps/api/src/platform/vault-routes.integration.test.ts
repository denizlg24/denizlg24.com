import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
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
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  rmOperations,
} from "@repo/cloud-core/db/schema";
import { createRootKeyRing, type RootKeyRing } from "@repo/cloud-core/platform";
import {
  platformErrorResponseSchema,
  revealedSecretSchema,
  rewrapResultSchema,
  SECRET_VALUE_MAX_BYTES,
  secretSchema,
  secretVersionSchema,
  vaultSchema,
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
 * the auth, registry and vault tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;

const ALPHA_KV =
  "/resourceGroups/alpha/providers/Deniz.KeyVault/vaults/alpha-kv";
const SECRETS = `${ALPHA_KV}/secrets`;

const ROOT_1 = randomBytes(32);
const ROOT_2 = randomBytes(32);
const HOUR = 60 * 60 * 1000;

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

const secretPageSchema = z.object({
  value: z.array(secretSchema),
  nextCursor: z.string().nullable(),
});
const versionListSchema = z.object({ value: z.array(secretVersionSchema) });

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  cookie?: string | null;
}

describeDb("Key Vault routes under /platform/v1", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });

  function appWith(kms: RootKeyRing | null) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [],
      resourceManager: resourceManagerRoutes({ db, kms }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "vault-routes-preview-share-secret-32-bytes",
      }),
    });
  }

  const app = appWith(createRootKeyRing(new Map([["root-1", ROOT_1]])));
  const rotatedApp = appWith(
    createRootKeyRing(
      new Map([
        ["root-1", ROOT_1],
        ["root-2", ROOT_2],
      ]),
    ),
  );
  const noKmsApp = appWith(null);

  let superCookie = "";
  let userCookie = "";

  async function seedUser(
    username: string,
    role: "superuser" | "user",
  ): Promise<string> {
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
      role: role === "superuser" ? "admin" : "user",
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
      role,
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

  async function call(
    path: string,
    { method = "GET", body, headers = {}, cookie = superCookie }: Call = {},
    target: ReturnType<typeof appWith> = app,
  ): Promise<Response> {
    const all: Record<string, string> = { ...headers };
    if (cookie !== null) all.cookie = cookie;
    if (body !== undefined) all["content-type"] = "application/json";
    return await target.request(`${BASE}${path}`, {
      method,
      headers: all,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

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

  async function putSecret(name: string, body: Record<string, unknown>) {
    return await call(`${SECRETS}/${name}`, { method: "PUT", body });
  }

  async function reveal(
    name: string,
    body: Record<string, unknown> | undefined = undefined,
    headers: Record<string, string> = {},
  ) {
    return await call(`${SECRETS}/${name}/reveal`, {
      method: "POST",
      body,
      headers,
    });
  }

  async function revealedValue(name: string): Promise<string> {
    const response = await reveal(name);
    expect(response.status).toBe(200);
    return revealedSecretSchema.parse(await response.json()).value;
  }

  async function auditRows(secret: string) {
    const rows = await db.execute<{
      target: string;
      action: string;
      status: string;
      caller: string;
    }>(
      sql`SELECT target, action, status::text AS status, caller FROM ${rmOperations} ORDER BY started_at`,
    );
    return [...rows].filter(
      (row) =>
        `${row.target} ${row.action}`.includes("secrets/reveal") &&
        row.target.includes(`/secrets/${secret}`),
    );
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedUser("vault-owner", "superuser");
    userCookie = await seedUser("vault-member", "user");
    await db.insert(rmResourceGroups).values(
      ["alpha", "bravo"].map((group) => ({
        name: group,
        createdBy: "portal" as const,
        lastModifiedBy: "portal" as const,
      })),
    );
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("access", () => {
    test("refuses a non-superuser exactly like /api/forge", async () => {
      const platform = await call(ALPHA_KV, {
        method: "PUT",
        body: {},
        cookie: userCookie,
      });
      const forge = await app.request(`${API}/api/forge/overview`, {
        headers: { cookie: userCookie },
      });
      expect(platform.status).toBe(forge.status);
      expect(await platform.json()).toEqual(await forge.json());
    });

    test("refuses an unauthenticated reveal", async () => {
      const response = await call(`${SECRETS}/anything/reveal`, {
        method: "POST",
        cookie: null,
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe("vaults", () => {
    test("PUT creates with 201, records the wrapping key, and a second PUT answers 200", async () => {
      const created = await call(ALPHA_KV, {
        method: "PUT",
        body: { tags: { product: "alpha" } },
      });
      expect(created.status).toBe(201);
      const vault = vaultSchema.parse(await created.json());
      expect(vault.id).toBe(ALPHA_KV);
      expect(vault.group).toBe("alpha");
      expect(vault.tags).toEqual({ product: "alpha" });
      const rows = await db.execute<{ wrapping_key_id: string }>(
        sql`SELECT wrapping_key_id FROM ${kvVaults} WHERE name = 'alpha-kv'`,
      );
      expect(rows[0]?.wrapping_key_id).toBe("root-1");

      const updated = await call(ALPHA_KV, {
        method: "PUT",
        body: {
          tags: { product: "alpha", stage: "prod" },
          properties: { softDeleteRetentionDays: 30 },
        },
      });
      expect(updated.status).toBe(200);
      const after = vaultSchema.parse(await updated.json());
      expect(after.tags).toEqual({ product: "alpha", stage: "prod" });
      expect(after.properties.softDeleteRetentionDays).toBe(30);
      expect(after.etag).not.toBe(vault.etag);
    });

    test("GET returns the vault with an ETag header equal to its etag", async () => {
      const response = await call(ALPHA_KV);
      expect(response.status).toBe(200);
      const vault = vaultSchema.parse(await response.json());
      expect(response.headers.get("etag")).toBe(vault.etag);
    });

    test("the same vault name in another group is VAULT_NAME_TAKEN", async () => {
      const response = await call(
        "/resourceGroups/bravo/providers/Deniz.KeyVault/vaults/alpha-kv",
        { method: "PUT", body: {} },
      );
      await expectError(response, 409, "VAULT_NAME_TAKEN");
    });

    test("a stale If-Match on PUT is 409 ETAG_MISMATCH", async () => {
      const response = await call(ALPHA_KV, {
        method: "PUT",
        body: { tags: { product: "alpha" } },
        headers: { "if-match": 'W/"0"' },
      });
      await expectError(response, 409, "ETAG_MISMATCH");
    });

    test("a retention outside 1..90 days is a 400", async () => {
      for (const days of [0, 91]) {
        const response = await call(ALPHA_KV, {
          method: "PUT",
          body: { properties: { softDeleteRetentionDays: days } },
        });
        await expectError(response, 400);
      }
    });
  });

  describe("secrets", () => {
    test("first PUT answers 201 at version 1, a second PUT 200 at version 2, and neither body holds the value", async () => {
      const first = await putSecret("db-password", {
        value: "route-canary-one",
        contentType: "text/plain",
      });
      expect(first.status).toBe(201);
      const firstText = await first.text();
      expect(firstText.includes("route-canary-one")).toBe(false);
      const created = secretSchema.parse(JSON.parse(firstText));
      expect(created.id).toBe(`${SECRETS}/db-password`);
      expect(created.properties.currentVersion).toBe(1);
      expect(created.properties.contentType).toBe("text/plain");

      const second = await putSecret("db-password", {
        value: "route-canary-two",
      });
      expect(second.status).toBe(200);
      const secondText = await second.text();
      expect(secondText.includes("route-canary-two")).toBe(false);
      expect(
        secretSchema.parse(JSON.parse(secondText)).properties.currentVersion,
      ).toBe(2);
    });

    test("GET on a secret returns its envelope with an ETag and no value", async () => {
      const response = await call(`${SECRETS}/db-password`);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text.includes("route-canary")).toBe(false);
      const secret = secretSchema.parse(JSON.parse(text));
      expect(response.headers.get("etag")).toBe(secret.etag);
    });

    test("reveal returns the current value with Cache-Control: no-store", async () => {
      const response = await reveal("db-password");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const revealed = revealedSecretSchema.parse(await response.json());
      expect(revealed.version).toBe(2);
      expect(revealed.value).toBe("route-canary-two");
      expect(revealed.id).toBe(`${SECRETS}/db-password`);
      expect(revealed.contentType).toBe("text/plain");
    });

    test("reveal with a version returns that version", async () => {
      const response = await reveal("db-password", { version: 1 });
      expect(response.status).toBe(200);
      const revealed = revealedSecretSchema.parse(await response.json());
      expect(revealed.version).toBe(1);
      expect(revealed.value).toBe("route-canary-one");
    });

    test("reveal of an unknown version is 404", async () => {
      await expectError(await reveal("db-password", { version: 99 }), 404);
    });

    test("reveal of an unknown secret is 404", async () => {
      await expectError(await reveal("no-such-secret"), 404);
    });

    test("versions list newest first and mark only the current one", async () => {
      const response = await call(`${SECRETS}/db-password/versions`);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text.includes("route-canary")).toBe(false);
      const versions = versionListSchema.parse(JSON.parse(text)).value;
      expect(versions.map((version) => version.version)).toEqual([2, 1]);
      expect(versions.map((version) => version.current)).toEqual([true, false]);
      expect(versions.every((version) => version.enabled)).toBe(true);
    });

    test("a value of exactly 65536 bytes is accepted, one byte more is a 400", async () => {
      expect(SECRET_VALUE_MAX_BYTES).toBe(65536);
      const max = await putSecret("big", { value: "a".repeat(65536) });
      expect(max.status).toBe(201);
      expect(await revealedValue("big")).toBe("a".repeat(65536));
      await expectError(
        await putSecret("too-big", { value: "a".repeat(65537) }),
        400,
      );
    });

    test("the size limit counts UTF-8 bytes, not characters", async () => {
      expect(
        (await putSecret("wide", { value: "é".repeat(32768) })).status,
      ).toBe(201);
      expect(await revealedValue("wide")).toBe("é".repeat(32768));
      await expectError(
        await putSecret("too-wide", { value: "é".repeat(32769) }),
        400,
      );
    });

    test("an empty value is a 400 and creates nothing", async () => {
      await expectError(await putSecret("empty", { value: "" }), 400);
      expect((await call(`${SECRETS}/empty`)).status).toBe(404);
    });

    test("a one-byte value is accepted", async () => {
      expect((await putSecret("tiny", { value: "x" })).status).toBe(201);
      expect(await revealedValue("tiny")).toBe("x");
    });

    test("a secret name outside the pattern is a 400", async () => {
      await expectError(await putSecret("Bad_Name", { value: "x" }), 400);
    });

    test("the list is paged and never contains a value", async () => {
      const response = await call(`${SECRETS}`);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text.includes("route-canary")).toBe(false);
      const page = secretPageSchema.parse(JSON.parse(text));
      const names = page.value.map((secret) => secret.name);
      expect(names).toContain("db-password");
      expect(names).toContain("tiny");

      const first = secretPageSchema.parse(
        await (await call(`${SECRETS}?limit=1`)).json(),
      );
      expect(first.value).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const second = secretPageSchema.parse(
        await (
          await call(
            `${SECRETS}?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
          )
        ).json(),
      );
      expect(second.value).toHaveLength(1);
      expect(second.value[0]?.name).not.toBe(first.value[0]?.name);
    });

    test("Postgres holds no plaintext after a PUT", async () => {
      const value = "pg-plaintext-canary-91c2";
      expect((await putSecret("pg-canary", { value })).status).toBe(201);
      const rows = await db.execute<{ dump: string | null }>(sql`
        SELECT concat_ws(' ',
          (SELECT string_agg(row_to_json(v)::text, ' ') FROM ${kvVaults} v),
          (SELECT string_agg(row_to_json(s)::text, ' ') FROM ${kvSecrets} s),
          (SELECT string_agg(row_to_json(x)::text, ' ') FROM ${kvSecretVersions} x)
        ) AS dump`);
      const dump = rows[0]?.dump ?? "";
      expect(dump.length).toBeGreaterThan(0);
      for (const encoded of [
        value,
        Buffer.from(value).toString("hex"),
        Buffer.from(value).toString("base64").replace(/=+$/, ""),
      ]) {
        expect(dump.includes(encoded)).toBe(false);
      }
    });
  });

  describe("metadata, enablement and refusals", () => {
    test("PATCH with an empty body is a 400", async () => {
      await putSecret("patch-me", { value: "patch-value" });
      await expectError(
        await call(`${SECRETS}/patch-me`, { method: "PATCH", body: {} }),
        400,
      );
    });

    test("PATCH updates metadata and keeps the value", async () => {
      const response = await call(`${SECRETS}/patch-me`, {
        method: "PATCH",
        body: { contentType: "application/json", tags: { owner: "alpha" } },
      });
      expect(response.status).toBe(200);
      const secret = secretSchema.parse(await response.json());
      expect(secret.properties.contentType).toBe("application/json");
      expect(secret.tags).toEqual({ owner: "alpha" });
      expect(secret.properties.currentVersion).toBe(1);
      expect(await revealedValue("patch-me")).toBe("patch-value");
    });

    test("PATCH with a stale If-Match is 409 ETAG_MISMATCH; the current one succeeds", async () => {
      const current = await call(`${SECRETS}/patch-me`);
      const etag = current.headers.get("etag") ?? "";
      expect(etag.length).toBeGreaterThan(0);
      await call(`${SECRETS}/patch-me`, {
        method: "PATCH",
        body: { tags: { owner: "bumped" } },
      });
      await expectError(
        await call(`${SECRETS}/patch-me`, {
          method: "PATCH",
          body: { tags: { owner: "stale" } },
          headers: { "if-match": etag },
        }),
        409,
        "ETAG_MISMATCH",
      );
      const fresh =
        (await call(`${SECRETS}/patch-me`)).headers.get("etag") ?? "";
      const ok = await call(`${SECRETS}/patch-me`, {
        method: "PATCH",
        body: { tags: { owner: "fresh" } },
        headers: { "if-match": fresh },
      });
      expect(ok.status).toBe(200);
    });

    test("PUT with a stale If-Match is 409 ETAG_MISMATCH and adds no version", async () => {
      await expectError(
        await call(`${SECRETS}/patch-me`, {
          method: "PUT",
          body: { value: "should-not-land" },
          headers: { "if-match": 'W/"0"' },
        }),
        409,
        "ETAG_MISMATCH",
      );
      expect(await revealedValue("patch-me")).toBe("patch-value");
    });

    test("a disabled secret refuses reveal with 409 SECRET_DISABLED; re-enabling restores it", async () => {
      await putSecret("toggle", { value: "toggle-value" });
      expect(
        (
          await call(`${SECRETS}/toggle`, {
            method: "PATCH",
            body: { enabled: false },
          })
        ).status,
      ).toBe(200);
      await expectError(await reveal("toggle"), 409, "SECRET_DISABLED");
      await call(`${SECRETS}/toggle`, {
        method: "PATCH",
        body: { enabled: true },
      });
      expect(await revealedValue("toggle")).toBe("toggle-value");
    });

    test("notBefore in the future refuses with 409 SECRET_NOT_YET_VALID", async () => {
      await putSecret("future", {
        value: "x",
        notBefore: new Date(Date.now() + HOUR).toISOString(),
      });
      await expectError(await reveal("future"), 409, "SECRET_NOT_YET_VALID");
    });

    test("expiresAt in the past refuses with 409 SECRET_EXPIRED", async () => {
      await putSecret("past", {
        value: "x",
        expiresAt: new Date(Date.now() - HOUR).toISOString(),
      });
      await expectError(await reveal("past"), 409, "SECRET_EXPIRED");
    });

    test("disabling the current version falls back to the highest enabled one", async () => {
      await putSecret("rolling", { value: "roll-1" });
      await putSecret("rolling", { value: "roll-2" });
      await putSecret("rolling", { value: "roll-3" });
      const response = await call(`${SECRETS}/rolling/versions/3`, {
        method: "PATCH",
        body: { enabled: false },
      });
      expect(response.status).toBe(200);
      const version = secretVersionSchema.parse(await response.json());
      expect(version.version).toBe(3);
      expect(version.enabled).toBe(false);
      expect(version.current).toBe(false);
      expect(await revealedValue("rolling")).toBe("roll-2");
      const secret = secretSchema.parse(
        await (await call(`${SECRETS}/rolling`)).json(),
      );
      expect(secret.properties.currentVersion).toBe(2);
    });

    test("an explicitly requested disabled version is 409 SECRET_VERSION_DISABLED", async () => {
      await expectError(
        await reveal("rolling", { version: 3 }),
        409,
        "SECRET_VERSION_DISABLED",
      );
    });

    test("with no enabled version currentVersion is null and reveal is 409 SECRET_NO_ENABLED_VERSION", async () => {
      for (const version of [1, 2]) {
        await call(`${SECRETS}/rolling/versions/${version}`, {
          method: "PATCH",
          body: { enabled: false },
        });
      }
      const secret = secretSchema.parse(
        await (await call(`${SECRETS}/rolling`)).json(),
      );
      expect(secret.properties.currentVersion).toBeNull();
      await expectError(
        await reveal("rolling"),
        409,
        "SECRET_NO_ENABLED_VERSION",
      );
    });

    test("re-enabling an old version makes it current again", async () => {
      await call(`${SECRETS}/rolling/versions/1`, {
        method: "PATCH",
        body: { enabled: true },
      });
      expect(await revealedValue("rolling")).toBe("roll-1");
    });

    test("PATCH of an unknown version is 404", async () => {
      await expectError(
        await call(`${SECRETS}/rolling/versions/42`, {
          method: "PATCH",
          body: { enabled: false },
        }),
        404,
      );
    });

    test("DELETE answers 204, then the secret is gone from GET, the list and reveal", async () => {
      await putSecret("doomed", { value: "doomed-value" });
      const response = await call(`${SECRETS}/doomed`, { method: "DELETE" });
      expect(response.status).toBe(204);
      expect((await call(`${SECRETS}/doomed`)).status).toBe(404);
      const page = secretPageSchema.parse(
        await (await call(`${SECRETS}?limit=500`)).json(),
      );
      expect(page.value.map((secret) => secret.name)).not.toContain("doomed");
      await expectError(await reveal("doomed"), 404);
    });

    test("DELETE leaves the rows in place (soft delete)", async () => {
      const rows = await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${kvSecrets} WHERE name = 'doomed' AND deleted_at IS NOT NULL`,
      );
      expect(rows[0]?.n).toBe(1);
    });
  });

  describe("reveal audit", () => {
    test("a successful reveal is audited as Succeeded, naming v<n> and the caller header", async () => {
      await putSecret("audited", { value: "a1" });
      await putSecret("audited", { value: "a2" });
      await reveal("audited", undefined, { "x-platform-caller": "cli" });
      await reveal("audited", { version: 1 });
      const rows = await auditRows("audited");
      expect(
        rows.map((row) => ({ status: row.status, caller: row.caller })),
      ).toEqual([
        { status: "Succeeded", caller: "cli" },
        { status: "Succeeded", caller: "portal" },
      ]);
      expect(`${rows[0]?.target} ${rows[0]?.action}`).toContain(
        "secrets/reveal:v2",
      );
      expect(`${rows[1]?.target} ${rows[1]?.action}`).toContain(
        "secrets/reveal:v1",
      );
    });

    test("a refused reveal is audited as Failed, naming the version", async () => {
      await call(`${SECRETS}/audited/versions/1`, {
        method: "PATCH",
        body: { enabled: false },
      });
      await reveal("audited", { version: 1 }, { "x-platform-caller": "mcp" });
      const rows = await auditRows("audited");
      const last = rows.at(-1);
      expect(last?.status).toBe("Failed");
      expect(last?.caller).toBe("mcp");
      expect(`${last?.target} ${last?.action}`).toContain("secrets/reveal:v1");
    });

    test("a disabled-secret refusal is audited as Failed", async () => {
      await putSecret("audited-off", { value: "x" });
      await call(`${SECRETS}/audited-off`, {
        method: "PATCH",
        body: { enabled: false },
      });
      await reveal("audited-off");
      const rows = await auditRows("audited-off");
      expect(rows.map((row) => row.status)).toEqual(["Failed"]);
    });

    test("audit rows never hold the value", async () => {
      const rows = await db.execute<{ dump: string | null }>(
        sql`SELECT string_agg(row_to_json(o)::text, ' ') AS dump FROM ${rmOperations} o`,
      );
      const dump = rows[0]?.dump ?? "";
      expect(dump.includes("route-canary")).toBe(false);
      expect(dump.includes("toggle-value")).toBe(false);
    });
  });

  describe("rewrap", () => {
    test("rewrap under the current key reports rewrapped:false", async () => {
      const response = await call(`${ALPHA_KV}/rewrap`, { method: "POST" });
      expect(response.status).toBe(200);
      const result = rewrapResultSchema.parse(await response.json());
      expect(result.rewrapped).toBe(false);
      expect(result.wrappingKeyId).toBe("root-1");
    });

    test("after a new root key, rewrap moves to it once and secrets still reveal the same values", async () => {
      const before = await revealedValue("db-password");
      const response = await call(
        `${ALPHA_KV}/rewrap`,
        { method: "POST" },
        rotatedApp,
      );
      expect(response.status).toBe(200);
      const result = rewrapResultSchema.parse(await response.json());
      expect(result.id).toBe(ALPHA_KV);
      expect(result.rewrapped).toBe(true);
      expect(result.wrappingKeyId).toBe("root-2");

      const again = rewrapResultSchema.parse(
        await (
          await call(`${ALPHA_KV}/rewrap`, { method: "POST" }, rotatedApp)
        ).json(),
      );
      expect(again.rewrapped).toBe(false);
      expect(again.wrappingKeyId).toBe("root-2");

      const after = await call(
        `${SECRETS}/db-password/reveal`,
        { method: "POST" },
        rotatedApp,
      );
      expect(after.status).toBe(200);
      expect(revealedSecretSchema.parse(await after.json()).value).toBe(before);
    });

    test("rewrap of an unknown vault is 404", async () => {
      await expectError(
        await call(
          "/resourceGroups/alpha/providers/Deniz.KeyVault/vaults/nope-kv/rewrap",
          {
            method: "POST",
          },
        ),
        404,
      );
    });
  });

  describe("without a KMS root key", () => {
    test("vault, secret, reveal and rewrap routes answer 503", async () => {
      const calls: [string, Call][] = [
        [ALPHA_KV, { method: "PUT", body: {} }],
        [`${ALPHA_KV}/rewrap`, { method: "POST" }],
        [`${SECRETS}/new-one`, { method: "PUT", body: { value: "x" } }],
        [`${SECRETS}/db-password/reveal`, { method: "POST" }],
      ];
      for (const [path, init] of calls) {
        const response = await call(path, init, noKmsApp);
        expect({ path, status: response.status }).toEqual({
          path,
          status: 503,
        });
        platformErrorResponseSchema.parse(await response.json());
      }
    });

    test("phase-1 registry reads still answer", async () => {
      expect((await call("/resourceGroups", {}, noKmsApp)).status).toBe(200);
      expect((await call("/resourceGroups/alpha", {}, noKmsApp)).status).toBe(
        200,
      );
    });
  });
});
