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
  rmActivity,
  rmLocks,
  rmOperations,
} from "@repo/cloud-core/db/schema";
import { ConflictError, ValidationError } from "@repo/cloud-core/errors";
import {
  type ApplyStep,
  createProviderRegistry,
  createRootKeyRing,
  type PlatformProvider,
  recoverInterruptedOperations,
  type Scheduler,
} from "@repo/cloud-core/platform";
import {
  acceptedWriteSchema,
  activityEntrySchema,
  etagSchema,
  formatResourceId,
  groupNameSchema,
  lockSchema,
  OPERATION_RETRY_AFTER_SECONDS,
  operationSchema,
  type PropertyDiff,
  parseEtag,
  platformErrorDetailSchema,
  platformErrorResponseSchema,
  provisioningStateSchema,
  type ResourceProvider,
  type ResourceType,
  resourceGroupSchema,
  resourceIdSchema,
  resourceTypeSchema,
  systemDataSchema,
  tagsSchema,
  whatIfResultSchema,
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
 * the auth, registry, operation, activity and vault tables are truncated.
 *
 * The providers here are fakes standing in for the provider boundary; the unit
 * under test is the write pipeline and its routes. The scheduler is manual so
 * an accepted operation runs only when a test drains it.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;

const DNS: ResourceType = "Deniz.Network/dnsRecords";
const INDEX: ResourceType = "Deniz.Search/meiliIndexes";
const SOURCE: ResourceType = "Deniz.Search/meiliIndexes/sources";

const DNS_PROPS = { recordType: "A", content: "1.2.3.4", proxied: false };
const INDEX_PROPS = { indexPrefix: "idx_", keyUid: null };
const SOURCE_PROPS = {
  sourceType: "postgres",
  indexUid: "idx_docs",
  syncEnabled: true,
};

function dnsId(group: string, name: string): string {
  return formatResourceId({ group, type: DNS, names: [name] });
}
function indexId(group: string, name: string): string {
  return formatResourceId({ group, type: INDEX, names: [name] });
}
function sourceId(group: string, index: string, name: string): string {
  return formatResourceId({ group, type: SOURCE, names: [index, name] });
}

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

/** The resource envelope without per-type property narrowing: fakes store free-form properties. */
const looseResourceSchema = z.object({
  id: resourceIdSchema,
  type: resourceTypeSchema,
  name: z.string(),
  group: groupNameSchema,
  tags: tagsSchema,
  physicalName: z.string().nullable(),
  properties: z.record(z.string(), z.unknown()),
  provisioningState: provisioningStateSchema,
  provisioningError: platformErrorDetailSchema.nullable(),
  etag: etagSchema,
  managedBy: resourceIdSchema.nullable(),
  systemData: systemDataSchema,
});
type LooseResource = z.infer<typeof looseResourceSchema>;

const operationPageSchema = z.object({
  value: z.array(operationSchema),
  nextCursor: z.string().nullable(),
});
const activityPageSchema = z.object({
  value: z.array(activityEntrySchema),
  nextCursor: z.string().nullable(),
});
const lockListSchema = z.object({ value: z.array(lockSchema) });
const loosePageSchema = z.object({
  value: z.array(looseResourceSchema),
  nextCursor: z.string().nullable(),
});

function revision(etag: string | null | undefined): number {
  const parsed = etag === null || etag === undefined ? null : parseEtag(etag);
  if (parsed === null) throw new Error(`not an etag: ${String(etag)}`);
  return parsed;
}

interface FakeProvider {
  provider: PlatformProvider;
  applied: ApplyStep[];
  /** Runs inside `apply`, before the fake does anything. */
  onApply: { hook: ((step: ApplyStep) => Promise<void>) | null };
}

/**
 * Merges sent properties over current ones and keeps current tags when none
 * are sent, which is idempotent if the pipeline already merged. Property
 * switches: `invalid` fails validation, `refuse` fails planning, `fail` fails
 * apply. Deletes are outright (no retention).
 */
function fakeProvider(
  namespace: ResourceProvider,
  types: readonly ResourceType[],
  execution: (type: ResourceType) => "sync" | "async",
): FakeProvider {
  const applied: ApplyStep[] = [];
  const onApply: FakeProvider["onApply"] = { hook: null };
  const observed = new Map<string, Record<string, unknown>>();
  const gone = new Set<string>();
  const provider: PlatformProvider = {
    namespace,
    types,
    validate(request) {
      if (request.verb === "delete" || request.verb === "purge") return null;
      const properties: Record<string, unknown> = {
        ...(request.current?.properties ?? {}),
        ...(request.properties ?? {}),
      };
      if (properties.invalid === true) {
        throw new ValidationError("The fake refuses this", "FAKE_INVALID");
      }
      return {
        properties,
        tags: request.tags ?? request.current?.tags ?? {},
      };
    },
    async plan(_executor, request, desired) {
      if (desired?.properties.refuse === true) {
        throw new ConflictError("The fake cannot do this now", "FAKE_REFUSED");
      }
      return {
        execution: execution(request.id.type),
        confirmation: false,
        retentionDays: null,
      };
    },
    async apply(_context, step) {
      applied.push(step);
      if (onApply.hook !== null) await onApply.hook(step);
      if (step.desired?.properties.fail === true) {
        throw new Error("fake apply failed");
      }
      const key = formatResourceId(step.id);
      if (step.desired === null) {
        observed.delete(key);
        gone.add(key);
      } else {
        observed.set(key, step.desired.properties);
        gone.delete(key);
      }
      return { backing: null };
    },
    async readBack(_context, step) {
      const key = formatResourceId(step.id);
      if (gone.has(key)) return null;
      const physicalName = step.id.names.at(-1) ?? null;
      const properties = observed.get(key);
      if (properties !== undefined) return { properties, physicalName };
      if (step.current === null) return null;
      return { properties: step.current.properties, physicalName };
    },
  };
  return { provider, applied, onApply };
}

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

describeDb("Resource Manager write pipeline under /platform/v1", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });

  const network = fakeProvider("Deniz.Network", [DNS], () => "sync");
  const search = fakeProvider("Deniz.Search", [INDEX, SOURCE], (type) =>
    type === INDEX ? "async" : "sync",
  );

  const pending: (() => Promise<void>)[] = [];
  const schedule: Scheduler = (task) => {
    pending.push(task);
  };
  async function drain(): Promise<void> {
    while (pending.length > 0) {
      const task = pending.shift();
      if (task !== undefined) await task();
    }
  }

  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    resourceManager: resourceManagerRoutes({
      db,
      kms: createRootKeyRing(new Map([["root-1", randomBytes(32)]])),
      providers: createProviderRegistry([network.provider, search.provider]),
      schedule,
    }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "write-routes-preview-share-secret-32-bytes",
    }),
  });

  let superCookie = "";

  async function seedUser(username: string): Promise<string> {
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

  async function call(
    path: string,
    { method = "GET", body, headers = {} }: Call = {},
  ): Promise<Response> {
    const all: Record<string, string> = { cookie: superCookie, ...headers };
    if (body !== undefined) all["content-type"] = "application/json";
    return await app.request(`${BASE}${path}`, {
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

  async function putGroup(name: string, tags?: Record<string, string>) {
    const response = await call(`/resourceGroups/${name}`, {
      method: "PUT",
      body: tags === undefined ? {} : { tags },
    });
    expect([200, 201]).toContain(response.status);
    return resourceGroupSchema.parse(await response.json());
  }

  async function getGroup(name: string) {
    const response = await call(`/resourceGroups/${name}`);
    expect(response.status).toBe(200);
    return resourceGroupSchema.parse(await response.json());
  }

  async function put(
    id: string,
    body: {
      properties?: Record<string, unknown>;
      tags?: Record<string, string>;
    },
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return await call(id, { method: "PUT", body, headers });
  }

  /** Creates (or updates) and settles: drains any accepted operation. */
  async function ensure(
    id: string,
    body: {
      properties?: Record<string, unknown>;
      tags?: Record<string, string>;
    },
  ): Promise<LooseResource> {
    const response = await put(id, body);
    expect([200, 201, 202]).toContain(response.status);
    await drain();
    return await read(id);
  }

  async function read(id: string): Promise<LooseResource> {
    const response = await call(id);
    expect(response.status).toBe(200);
    return looseResourceSchema.parse(await response.json());
  }

  async function operation(id: string) {
    const response = await call(`/operations/${id}`);
    expect(response.status).toBe(200);
    return operationSchema.parse(await response.json());
  }

  async function groupActivity(group: string, query = "") {
    const response = await call(
      `/resourceGroups/${group}/activity${query === "" ? "" : `?${query}`}`,
    );
    expect(response.status).toBe(200);
    return activityPageSchema.parse(await response.json());
  }

  async function lockRow(
    scope: string,
    level: "CanNotDelete" | "ReadOnly",
  ): Promise<Response> {
    return await call(`${scope}/locks/${level}`, { method: "PUT", body: {} });
  }

  async function unlock(scope: string, level: "CanNotDelete" | "ReadOnly") {
    const response = await call(`${scope}/locks/${level}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(204);
  }

  async function tableCounts() {
    const rows = await db.execute<{
      resources: number;
      activity: number;
      operations: number;
      locks: number;
    }>(
      sql`SELECT
        (SELECT count(*)::int FROM ${rmResources}) AS resources,
        (SELECT count(*)::int FROM ${rmActivity}) AS activity,
        (SELECT count(*)::int FROM ${rmOperations}) AS operations,
        (SELECT count(*)::int FROM ${rmLocks}) AS locks`,
    );
    return rows[0];
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedUser("writes-owner");
  });

  afterAll(async () => {
    pending.length = 0;
    await db.$client.end({ timeout: 5 });
  });

  describe("headers and errors", () => {
    beforeAll(async () => {
      await putGroup("headers");
    });

    test("an unknown x-platform-caller is 400 INVALID_CALLER", async () => {
      await expectError(
        await call("/resourceGroups/headers-new", {
          method: "PUT",
          body: {},
          headers: { "x-platform-caller": "browser" },
        }),
        400,
        "INVALID_CALLER",
      );
      await expectError(
        await put(
          dnsId("headers", "rec-caller"),
          { properties: DNS_PROPS },
          { "x-platform-caller": "browser" },
        ),
        400,
        "INVALID_CALLER",
      );
    });

    test("a known x-platform-caller is recorded as the resource's last modifier", async () => {
      const id = dnsId("headers", "rec-by-cli");
      const response = await put(
        id,
        { properties: DNS_PROPS },
        { "x-platform-caller": "cli" },
      );
      expect(response.status).toBe(201);
      const created = looseResourceSchema.parse(await response.json());
      expect(created.systemData.createdBy).toBe("cli");
      expect(created.systemData.lastModifiedBy).toBe("cli");
      const updated = await put(
        id,
        { properties: { content: "2.2.2.2" } },
        { "x-platform-caller": "terraform" },
      );
      expect(updated.status).toBe(200);
      const after = looseResourceSchema.parse(await updated.json());
      expect(after.systemData.createdBy).toBe("cli");
      expect(after.systemData.lastModifiedBy).toBe("terraform");
    });

    test("a malformed resource path on PUT is 400 INVALID_RESOURCE_ID", async () => {
      await expectError(
        await put(
          "/resourceGroups/headers/providers/Deniz.Network/dnsRecords/Bad_Name",
          {
            properties: DNS_PROPS,
          },
        ),
        400,
        "INVALID_RESOURCE_ID",
      );
    });

    test("a type with no registered provider is 400 PROVIDER_NOT_REGISTERED", async () => {
      await expectError(
        await put(
          "/resourceGroups/headers/providers/Deniz.External/endpoints/relay-x",
          { properties: { consumer: "relay", projectSlug: null } },
        ),
        400,
        "PROVIDER_NOT_REGISTERED",
      );
    });

    test("a PUT into a group that does not exist is 404 GROUP_NOT_FOUND", async () => {
      await expectError(
        await put(dnsId("nowhere", "rec-a"), { properties: DNS_PROPS }),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("PATCH without If-Match is 400 IF_MATCH_REQUIRED and changes nothing", async () => {
      const id = dnsId("headers", "rec-patch");
      const before = await ensure(id, { properties: DNS_PROPS });
      await expectError(
        await call(id, {
          method: "PATCH",
          body: { properties: { content: "9.9.9.9" } },
        }),
        400,
        "IF_MATCH_REQUIRED",
      );
      const after = await read(id);
      expect(after.etag).toBe(before.etag);
      expect(after.properties.content).toBe("1.2.3.4");
    });

    test("PATCH of a resource that does not exist is 404 RESOURCE_NOT_FOUND", async () => {
      await expectError(
        await call(dnsId("headers", "rec-missing"), {
          method: "PATCH",
          body: { properties: { content: "9.9.9.9" } },
          headers: { "if-match": "*" },
        }),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("DELETE of a resource that does not exist is 404 RESOURCE_NOT_FOUND", async () => {
      await expectError(
        await call(dnsId("headers", "rec-missing"), { method: "DELETE" }),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("a stale If-Match on PUT, PATCH and DELETE is 409 ETAG_MISMATCH and changes nothing", async () => {
      const id = dnsId("headers", "rec-stale");
      const created = await ensure(id, { properties: DNS_PROPS });
      const stale = `W/"${revision(created.etag) + 7}"`;
      await expectError(
        await put(
          id,
          { properties: { content: "3.3.3.3" } },
          { "if-match": stale },
        ),
        409,
        "ETAG_MISMATCH",
      );
      await expectError(
        await call(id, {
          method: "PATCH",
          body: { properties: { content: "3.3.3.3" } },
          headers: { "if-match": stale },
        }),
        409,
        "ETAG_MISMATCH",
      );
      await expectError(
        await call(id, { method: "DELETE", headers: { "if-match": stale } }),
        409,
        "ETAG_MISMATCH",
      );
      const after = await read(id);
      expect(after.etag).toBe(created.etag);
      expect(after.properties.content).toBe("1.2.3.4");
    });

    test("a matching If-Match and If-Match: * are both accepted", async () => {
      const id = dnsId("headers", "rec-match");
      const created = await ensure(id, { properties: DNS_PROPS });
      const first = await put(
        id,
        { properties: { content: "4.4.4.4" } },
        { "if-match": created.etag },
      );
      expect(first.status).toBe(200);
      const second = await call(id, {
        method: "PATCH",
        body: { properties: { content: "5.5.5.5" } },
        headers: { "if-match": "*" },
      });
      expect(second.status).toBe(200);
      expect((await read(id)).properties.content).toBe("5.5.5.5");
    });

    test("If-None-Match: * creates a new resource with 201", async () => {
      const response = await put(
        dnsId("headers", "rec-only-new"),
        { properties: DNS_PROPS },
        { "if-none-match": "*" },
      );
      expect(response.status).toBe(201);
    });

    test("If-None-Match: * on an existing resource is 409 and changes nothing", async () => {
      const id = dnsId("headers", "rec-exists");
      const created = await ensure(id, { properties: DNS_PROPS });
      await expectError(
        await put(
          id,
          { properties: { content: "6.6.6.6" } },
          { "if-none-match": "*" },
        ),
        409,
      );
      const after = await read(id);
      expect(after.etag).toBe(created.etag);
      expect(after.properties.content).toBe("1.2.3.4");
    });

    test("a provider's validation error is a 400 carrying the provider's code", async () => {
      await expectError(
        await put(dnsId("headers", "rec-invalid"), {
          properties: { ...DNS_PROPS, invalid: true },
        }),
        400,
        "FAKE_INVALID",
      );
      await expectError(
        await call(dnsId("headers", "rec-invalid")),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });
  });

  describe("resource groups", () => {
    test("PUT creates a group with 201 and an ETag equal to its etag", async () => {
      const response = await call("/resourceGroups/grp-new", {
        method: "PUT",
        body: { tags: { product: "x" } },
      });
      expect(response.status).toBe(201);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.id).toBe("/resourceGroups/grp-new");
      expect(group.name).toBe("grp-new");
      expect(group.tags).toEqual({ product: "x" });
      expect(response.headers.get("etag")).toBe(group.etag);
      expect((await getGroup("grp-new")).etag).toBe(group.etag);
    });

    test("PUT with identical tags answers 200 and leaves the etag alone", async () => {
      const created = await putGroup("grp-same", { a: "1" });
      const response = await call("/resourceGroups/grp-same", {
        method: "PUT",
        body: { tags: { a: "1" } },
      });
      expect(response.status).toBe(200);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.etag).toBe(created.etag);
      expect(response.headers.get("etag")).toBe(created.etag);
    });

    test("PUT without tags keeps the group's tags and its etag", async () => {
      const created = await putGroup("grp-notags", { a: "1" });
      const response = await call("/resourceGroups/grp-notags", {
        method: "PUT",
        body: {},
      });
      expect(response.status).toBe(200);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.tags).toEqual({ a: "1" });
      expect(group.etag).toBe(created.etag);
    });

    test("PUT with different tags replaces them and bumps the etag by one", async () => {
      const created = await putGroup("grp-retag", { a: "1", b: "2" });
      const response = await call("/resourceGroups/grp-retag", {
        method: "PUT",
        body: { tags: { c: "3" } },
      });
      expect(response.status).toBe(200);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.tags).toEqual({ c: "3" });
      expect(revision(group.etag)).toBe(revision(created.etag) + 1);
    });

    test("PATCH without If-Match is 400 IF_MATCH_REQUIRED", async () => {
      await putGroup("grp-patch", { a: "1" });
      await expectError(
        await call("/resourceGroups/grp-patch", {
          method: "PATCH",
          body: { tags: { a: "2" } },
        }),
        400,
        "IF_MATCH_REQUIRED",
      );
      expect((await getGroup("grp-patch")).tags).toEqual({ a: "1" });
    });

    test("PATCH with the current etag replaces tags and bumps the etag by one", async () => {
      const before = await getGroup("grp-patch");
      const response = await call("/resourceGroups/grp-patch", {
        method: "PATCH",
        body: { tags: { z: "9" } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.tags).toEqual({ z: "9" });
      expect(revision(group.etag)).toBe(revision(before.etag) + 1);
    });

    test("PATCH with a stale etag is 409 ETAG_MISMATCH", async () => {
      const before = await getGroup("grp-patch");
      await expectError(
        await call("/resourceGroups/grp-patch", {
          method: "PATCH",
          body: { tags: { y: "8" } },
          headers: { "if-match": `W/"${revision(before.etag) + 5}"` },
        }),
        409,
        "ETAG_MISMATCH",
      );
    });

    test("PATCH of a missing group is 404 GROUP_NOT_FOUND", async () => {
      await expectError(
        await call("/resourceGroups/grp-ghost", {
          method: "PATCH",
          body: { tags: {} },
          headers: { "if-match": "*" },
        }),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("DELETE of an empty group answers 204 and the group then reads 404", async () => {
      await putGroup("grp-empty");
      const response = await call("/resourceGroups/grp-empty", {
        method: "DELETE",
      });
      expect(response.status).toBe(204);
      await expectError(
        await call("/resourceGroups/grp-empty"),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("DELETE of a group holding a resource is 409 GROUP_NOT_EMPTY", async () => {
      await putGroup("grp-full");
      await ensure(dnsId("grp-full", "rec-a"), { properties: DNS_PROPS });
      await expectError(
        await call("/resourceGroups/grp-full", { method: "DELETE" }),
        409,
        "GROUP_NOT_EMPTY",
      );
      expect((await getGroup("grp-full")).name).toBe("grp-full");
    });

    test("DELETE of the platform group is 409 GROUP_PROTECTED", async () => {
      await db
        .insert(rmResourceGroups)
        .values({
          name: "platform",
          createdBy: "system",
          lastModifiedBy: "system",
        })
        .onConflictDoNothing();
      await expectError(
        await call("/resourceGroups/platform", { method: "DELETE" }),
        409,
        "GROUP_PROTECTED",
      );
      expect((await getGroup("platform")).name).toBe("platform");
    });

    test("DELETE of a missing group is 404 GROUP_NOT_FOUND", async () => {
      await expectError(
        await call("/resourceGroups/grp-ghost", { method: "DELETE" }),
        404,
        "GROUP_NOT_FOUND",
      );
    });
  });

  describe("synchronous resource writes", () => {
    const A = dnsId("writes", "rec-a");

    beforeAll(async () => {
      await putGroup("writes");
    });

    test("PUT creates with 201, an ETag equal to the body's, and the sent properties and tags", async () => {
      const response = await put(A, {
        properties: DNS_PROPS,
        tags: { env: "dev" },
      });
      expect(response.status).toBe(201);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.id).toBe(A);
      expect(resource.type).toBe(DNS);
      expect(resource.name).toBe("rec-a");
      expect(resource.group).toBe("writes");
      expect(resource.properties).toEqual(DNS_PROPS);
      expect(resource.tags).toEqual({ env: "dev" });
      expect(resource.provisioningState).toBe("Succeeded");
      expect(resource.provisioningError).toBeNull();
      expect(response.headers.get("etag")).toBe(resource.etag);
      expect((await read(A)).etag).toBe(resource.etag);
    });

    test("PUT that changes nothing answers 200 and keeps the etag", async () => {
      const before = await read(A);
      const response = await put(A, {
        properties: DNS_PROPS,
        tags: { env: "dev" },
      });
      expect(response.status).toBe(200);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.etag).toBe(before.etag);
      expect(response.headers.get("etag")).toBe(before.etag);
      expect((await read(A)).etag).toBe(before.etag);
    });

    test("PUT with an empty body is a no-change write", async () => {
      const before = await read(A);
      const response = await put(A, {});
      expect(response.status).toBe(200);
      expect((await read(A)).etag).toBe(before.etag);
    });

    test("PUT of one property keeps the others and the tags, and bumps the etag by one", async () => {
      const before = await read(A);
      const response = await put(A, { properties: { content: "8.8.8.8" } });
      expect(response.status).toBe(200);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.properties).toEqual({ ...DNS_PROPS, content: "8.8.8.8" });
      expect(resource.tags).toEqual({ env: "dev" });
      expect(revision(resource.etag)).toBe(revision(before.etag) + 1);
      expect(response.headers.get("etag")).toBe(resource.etag);
    });

    test("PUT with tags replaces the whole tag set", async () => {
      await put(A, { tags: { env: "dev", team: "a" } });
      const response = await put(A, { tags: { owner: "deniz" } });
      expect(response.status).toBe(200);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.tags).toEqual({ owner: "deniz" });
      expect(resource.properties.content).toBe("8.8.8.8");
    });

    test("PATCH with If-Match merges properties and bumps the etag by one", async () => {
      const before = await read(A);
      const response = await call(A, {
        method: "PATCH",
        body: { properties: { proxied: true } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.properties).toEqual({
        ...before.properties,
        proxied: true,
      });
      expect(resource.tags).toEqual(before.tags);
      expect(revision(resource.etag)).toBe(revision(before.etag) + 1);
    });

    test("three settled writes advance the etag by exactly three", async () => {
      const before = await read(A);
      await put(A, { properties: { content: "1.1.1.1" } });
      await put(A, { properties: { content: "1.1.1.2" } });
      await put(A, { tags: { n: "3" } });
      expect(revision((await read(A)).etag)).toBe(revision(before.etag) + 3);
    });

    test("DELETE answers 204 and the resource then reads 404", async () => {
      const id = dnsId("writes", "rec-gone");
      await ensure(id, { properties: DNS_PROPS });
      const response = await call(id, { method: "DELETE" });
      expect(response.status).toBe(204);
      await expectError(await call(id), 404, "RESOURCE_NOT_FOUND");
    });

    test("a deleted resource no longer appears in the group's resource list", async () => {
      const page = loosePageSchema.parse(
        await (await call("/resourceGroups/writes/resources")).json(),
      );
      const ids = page.value.map((resource) => resource.id);
      expect(ids).toContain(A);
      expect(ids).not.toContain(dnsId("writes", "rec-gone"));
    });
  });

  describe("child resources", () => {
    const IDX = indexId("children", "docs");
    const SRC = sourceId("children", "docs", "pg-main");

    beforeAll(async () => {
      await putGroup("children");
      await ensure(IDX, { properties: INDEX_PROPS });
    });

    test("PUT of a child under a parent that does not exist is 404 PARENT_NOT_FOUND", async () => {
      await expectError(
        await put(sourceId("children", "nope", "pg-main"), {
          properties: SOURCE_PROPS,
        }),
        404,
        "PARENT_NOT_FOUND",
      );
    });

    test("PUT creates a child with 201 under its parent", async () => {
      const response = await put(SRC, { properties: SOURCE_PROPS });
      expect(response.status).toBe(201);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.id).toBe(SRC);
      expect(resource.type).toBe(SOURCE);
      expect(resource.name).toBe("pg-main");
      expect(response.headers.get("etag")).toBe(resource.etag);
    });

    test("PATCH on a child merges and bumps its etag by one", async () => {
      const before = await read(SRC);
      const response = await call(SRC, {
        method: "PATCH",
        body: { properties: { syncEnabled: false } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      const resource = looseResourceSchema.parse(await response.json());
      expect(resource.properties).toEqual({
        ...SOURCE_PROPS,
        syncEnabled: false,
      });
      expect(revision(resource.etag)).toBe(revision(before.etag) + 1);
    });

    test("DELETE of a child answers 204 and leaves the parent", async () => {
      const id = sourceId("children", "docs", "pg-tmp");
      await ensure(id, { properties: SOURCE_PROPS });
      expect((await call(id, { method: "DELETE" })).status).toBe(204);
      await expectError(await call(id), 404, "RESOURCE_NOT_FOUND");
      expect((await read(IDX)).id).toBe(IDX);
    });
  });

  describe("asynchronous writes and operations", () => {
    const IDX = indexId("ops", "search");
    let createOperationId = "";

    beforeAll(async () => {
      await putGroup("ops");
    });

    test("an async create answers 202 with Operation-Location, Retry-After and {operation, resource}", async () => {
      const response = await put(IDX, { properties: INDEX_PROPS });
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      createOperationId = body.operation.id;
      expect(response.headers.get("operation-location")).toBe(
        `/platform/v1/operations/${body.operation.id}`,
      );
      expect(response.headers.get("retry-after")).toBe(
        String(OPERATION_RETRY_AFTER_SECONDS),
      );
      expect(OPERATION_RETRY_AFTER_SECONDS).toBe(2);
      expect(body.operation.status).toBe("Accepted");
      expect(body.operation.target).toBe(IDX);
      expect(body.operation.group).toBe("ops");
      expect(body.operation.endedAt).toBeNull();
      expect(body.resource?.id).toBe(IDX);
      expect(body.resource?.provisioningState).toBe("Creating");
    });

    test("before it runs, the operation reads Accepted and the resource Creating", async () => {
      const op = await operation(createOperationId);
      expect(op.status).toBe("Accepted");
      expect(op.endedAt).toBeNull();
      expect(op.error).toBeNull();
      expect((await read(IDX)).provisioningState).toBe("Creating");
    });

    test("a write to a resource mid-operation is 409 OPERATION_IN_PROGRESS", async () => {
      await expectError(
        await put(IDX, { properties: { keyUid: "k1" } }),
        409,
        "OPERATION_IN_PROGRESS",
      );
      await expectError(
        await call(IDX, { method: "DELETE" }),
        409,
        "OPERATION_IN_PROGRESS",
      );
    });

    test("while the provider applies, the operation reads Running", async () => {
      const seen: string[] = [];
      search.onApply.hook = async () => {
        const op = await operation(createOperationId);
        seen.push(op.status);
      };
      try {
        await drain();
      } finally {
        search.onApply.hook = null;
      }
      expect(seen).toEqual(["Running"]);
    });

    test("once settled, the operation reads Succeeded with endedAt and the resource Succeeded", async () => {
      const op = await operation(createOperationId);
      expect(op).toMatchObject({
        id: createOperationId,
        status: "Succeeded",
        target: IDX,
        group: "ops",
        error: null,
      });
      expect(op.endedAt).not.toBeNull();
      expect(op.action.length).toBeGreaterThan(0);
      const resource = await read(IDX);
      expect(resource.provisioningState).toBe("Succeeded");
      expect(resource.properties).toEqual(INDEX_PROPS);
    });

    test("the operation records the caller from x-platform-caller", async () => {
      const id = indexId("ops", "by-agent");
      const response = await put(
        id,
        { properties: INDEX_PROPS },
        { "x-platform-caller": "agent" },
      );
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      expect(body.operation.caller).toBe("agent");
      await drain();
      expect((await operation(body.operation.id)).caller).toBe("agent");
    });

    test("an async update settles one etag past where it started", async () => {
      const before = await read(IDX);
      const response = await put(IDX, { properties: { keyUid: "k1" } });
      expect(response.status).toBe(202);
      await drain();
      const after = await read(IDX);
      expect(after.properties.keyUid).toBe("k1");
      expect(after.provisioningState).toBe("Succeeded");
      expect(revision(after.etag)).toBe(revision(before.etag) + 1);
    });

    test("a failed apply leaves the resource Failed with an error, bumps the etag and fails the operation", async () => {
      const before = await read(IDX);
      const response = await put(IDX, { properties: { fail: true } });
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      await drain();

      const op = await operation(body.operation.id);
      expect(op.status).toBe("Failed");
      expect(op.endedAt).not.toBeNull();
      expect(op.error?.code.length ?? 0).toBeGreaterThan(0);
      expect(op.error?.message.length ?? 0).toBeGreaterThan(0);

      const after = await read(IDX);
      expect(after.provisioningState).toBe("Failed");
      expect(after.provisioningError).not.toBeNull();
      expect(revision(after.etag)).toBe(revision(before.etag) + 1);

      const activity = await groupActivity(
        "ops",
        `resourceId=${encodeURIComponent(IDX)}`,
      );
      const failed = activity.value.filter(
        (entry) => entry.operationId === body.operation.id,
      );
      expect(failed.map((entry) => entry.action)).toEqual([
        "Deniz.Search/meiliIndexes/put:failed",
      ]);
      expect(failed[0]?.beforeEtag).toBe(before.etag);
      expect(failed[0]?.afterEtag).toBe(after.etag);
    });

    test("a resource left Failed accepts the next write and recovers to Succeeded", async () => {
      const response = await put(IDX, { properties: { fail: false } });
      expect(response.status).toBe(202);
      await drain();
      const after = await read(IDX);
      expect(after.provisioningState).toBe("Succeeded");
      expect(after.provisioningError).toBeNull();
    });

    test("an async DELETE answers 202 with Operation-Location and the resource reads 404 once settled", async () => {
      const id = indexId("ops", "doomed");
      await ensure(id, { properties: INDEX_PROPS });
      const response = await call(id, { method: "DELETE" });
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      expect(response.headers.get("operation-location")).toBe(
        `/platform/v1/operations/${body.operation.id}`,
      );
      expect(response.headers.get("retry-after")).toBe("2");
      await drain();
      expect((await operation(body.operation.id)).status).toBe("Succeeded");
      await expectError(await call(id), 404, "RESOURCE_NOT_FOUND");
    });

    test("an unknown operation id is 404 OPERATION_NOT_FOUND", async () => {
      await expectError(
        await call(`/operations/${crypto.randomUUID()}`),
        404,
        "OPERATION_NOT_FOUND",
      );
    });

    test("a synchronous write also records a settled operation", async () => {
      const id = dnsId("ops", "sync-rec");
      const response = await put(
        id,
        { properties: DNS_PROPS },
        { "x-platform-caller": "mcp" },
      );
      expect(response.status).toBe(201);
      const page = operationPageSchema.parse(
        await (
          await call(`/operations?target=${encodeURIComponent(id)}`)
        ).json(),
      );
      expect(page.value).toHaveLength(1);
      expect(page.value[0]).toMatchObject({
        target: id,
        group: "ops",
        caller: "mcp",
        status: "Succeeded",
      });
      expect(page.value[0]?.endedAt).not.toBeNull();
    });

    test("a synchronous delete also records an operation", async () => {
      const id = dnsId("ops", "sync-rec");
      expect((await call(id, { method: "DELETE" })).status).toBe(204);
      const page = operationPageSchema.parse(
        await (
          await call(`/operations?target=${encodeURIComponent(id)}`)
        ).json(),
      );
      expect(page.value).toHaveLength(2);
    });

    describe("listing", () => {
      const PARENT = indexId("oplist", "srch");
      const SIBLING = indexId("oplist", "srch-b");
      const CHILD = sourceId("oplist", "srch", "pg");

      beforeAll(async () => {
        await putGroup("oplist");
        await ensure(PARENT, { properties: INDEX_PROPS });
        await ensure(SIBLING, { properties: INDEX_PROPS });
        await ensure(CHILD, { properties: SOURCE_PROPS });
        await ensure(PARENT, { properties: { fail: true } });
      });

      test("lists newest first, the group's own PUT included", async () => {
        const page = operationPageSchema.parse(
          await (await call("/operations?group=oplist")).json(),
        );
        expect(page.value.map((op) => op.target)).toEqual([
          PARENT,
          CHILD,
          SIBLING,
          PARENT,
          "/resourceGroups/oplist",
        ]);
        const started = page.value.map((op) => Date.parse(op.startedAt));
        expect(started).toEqual([...started].sort((a, b) => b - a));
        expect(page.value[0]?.target).toBe(PARENT);
        expect(page.value[0]?.status).toBe("Failed");
      });

      test("group filters to that group's operations", async () => {
        const page = operationPageSchema.parse(
          await (await call("/operations?group=oplist")).json(),
        );
        expect(page.value.every((op) => op.group === "oplist")).toBe(true);
      });

      test("status filters by status", async () => {
        const failed = operationPageSchema.parse(
          await (await call("/operations?group=oplist&status=Failed")).json(),
        );
        expect(failed.value.map((op) => op.target)).toEqual([PARENT]);
        const succeeded = operationPageSchema.parse(
          await (
            await call("/operations?group=oplist&status=Succeeded")
          ).json(),
        );
        expect(succeeded.value).toHaveLength(4);
        expect(succeeded.value.every((op) => op.status === "Succeeded")).toBe(
          true,
        );
      });

      test("target matches the resource and its descendants, not a sibling sharing its name prefix", async () => {
        const page = operationPageSchema.parse(
          await (
            await call(`/operations?target=${encodeURIComponent(PARENT)}`)
          ).json(),
        );
        const targets = page.value.map((op) => op.target).sort();
        expect(targets).toEqual([CHILD, PARENT, PARENT].sort());
        expect(targets).not.toContain(SIBLING);
      });

      test("pages with limit and cursor in the same newest-first order", async () => {
        const all = operationPageSchema.parse(
          await (await call("/operations?group=oplist")).json(),
        ).value;
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const query: string =
            cursor === null
              ? "/operations?group=oplist&limit=3"
              : `/operations?group=oplist&limit=3&cursor=${encodeURIComponent(cursor)}`;
          const page = operationPageSchema.parse(
            await (await call(query)).json(),
          );
          expect(page.value.length).toBeLessThanOrEqual(3);
          seen.push(...page.value.map((op) => op.id));
          cursor = page.nextCursor;
          pages += 1;
        } while (cursor !== null && pages < 10);
        expect(pages).toBe(2);
        expect(seen).toEqual(all.map((op) => op.id));
      });
    });

    describe("listing order below one millisecond", () => {
      const G = "opsubms";
      const TARGET = indexId(G, "srch");
      const opId = (n: number): string =>
        `0b5e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;

      /**
       * `latest` is the newest row but holds the smallest id, 0.5 ms after
       * `tieHigh`/`tieLow`, which share one exact instant; `prior` sits in the
       * previous millisecond. A millisecond-rounded cursor or an id-first
       * order skips or repeats one of them.
       */
      const ROWS = {
        latest: { id: opId(1), startedAt: "2026-04-01T00:00:00.000800Z" },
        tieLow: { id: opId(2), startedAt: "2026-04-01T00:00:00.000300Z" },
        tieHigh: { id: opId(3), startedAt: "2026-04-01T00:00:00.000300Z" },
        middle: { id: opId(4), startedAt: "2026-04-01T00:00:00.000550Z" },
        prior: { id: opId(5), startedAt: "2026-03-31T23:59:59.999900Z" },
      };
      const NEWEST_FIRST = [
        ROWS.latest.id,
        ROWS.middle.id,
        ROWS.tieHigh.id,
        ROWS.tieLow.id,
        ROWS.prior.id,
      ];

      beforeAll(async () => {
        for (const row of Object.values(ROWS)) {
          await db.insert(rmOperations).values({
            id: row.id,
            target: TARGET,
            groupName: G,
            action: "Deniz.Search/indexes/write",
            status: "Succeeded",
            caller: "system",
            startedAt: sql<Date>`${row.startedAt}::timestamptz`,
            endedAt: sql<Date>`${row.startedAt}::timestamptz`,
          });
        }
      });

      afterAll(async () => {
        await db.delete(rmOperations).where(eq(rmOperations.groupName, G));
      });

      test("a single request orders by full-precision start time, ties by id descending", async () => {
        const page = operationPageSchema.parse(
          await (await call(`/operations?group=${G}`)).json(),
        );
        expect(page.value.map((op) => op.id)).toEqual(NEWEST_FIRST);
        expect(page.nextCursor).toBeNull();
      });

      test("following cursors at limit 1 visits every operation once in the single-request order", async () => {
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let pages = 0; pages < 20; pages += 1) {
          const query: string =
            cursor === null
              ? `/operations?group=${G}&limit=1`
              : `/operations?group=${G}&limit=1&cursor=${encodeURIComponent(cursor)}`;
          const response = await call(query);
          expect(response.status).toBe(200);
          const page = operationPageSchema.parse(await response.json());
          expect(page.value.length).toBeLessThanOrEqual(1);
          seen.push(...page.value.map((op) => op.id));
          cursor = page.nextCursor;
          if (cursor === null) break;
        }
        expect(cursor).toBeNull();
        expect(seen).toEqual(NEWEST_FIRST);
      });

      test("following cursors at limit 2 splits the exact tie across pages without loss", async () => {
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let pages = 0; pages < 20; pages += 1) {
          const query: string =
            cursor === null
              ? `/operations?group=${G}&limit=2`
              : `/operations?group=${G}&limit=2&cursor=${encodeURIComponent(cursor)}`;
          const page = operationPageSchema.parse(
            await (await call(query)).json(),
          );
          seen.push(...page.value.map((op) => op.id));
          cursor = page.nextCursor;
          if (cursor === null) break;
        }
        expect(seen).toEqual(NEWEST_FIRST);
      });
    });
  });

  describe("what-if", () => {
    const G = "whatif";
    const REC_A = dnsId(G, "rec-a");
    const REC_B = dnsId(G, "rec-b");
    const REC_NEW = dnsId(G, "rec-new");
    const REC_SAME = dnsId(G, "rec-same");
    const REC_LOCKED = dnsId(G, "rec-locked");
    const REC_DEL = dnsId(G, "rec-del");
    const REC_REFUSE = dnsId(G, "rec-refuse");
    const IDX = indexId(G, "search");

    const META = { x: 1, y: [1, 2] };

    beforeAll(async () => {
      await putGroup(G);
      await putGroup("whatif-other");
      await ensure(REC_A, {
        properties: { ...DNS_PROPS, meta: META },
        tags: { env: "dev", old: "x" },
      });
      await ensure(REC_B, {
        properties: { ...DNS_PROPS, content: "9.9.9.9", meta: META },
      });
      await ensure(REC_SAME, { properties: DNS_PROPS, tags: { k: "v" } });
      await ensure(REC_LOCKED, { properties: DNS_PROPS });
      await ensure(REC_DEL, { properties: DNS_PROPS });
      await ensure(IDX, { properties: INDEX_PROPS });
      expect((await lockRow(REC_LOCKED, "ReadOnly")).status).toBe(201);
    });

    async function plan(body: unknown): Promise<Response> {
      return await call(`/resourceGroups/${G}/whatIf`, {
        method: "POST",
        body,
      });
    }

    const REQUEST = {
      resources: [
        {
          id: REC_A,
          operation: "put",
          properties: {
            content: "5.6.7.8",
            meta: { x: 2, y: [1, 2, 3] },
            extra: "new",
          },
          tags: { env: "prod", added: "1" },
        },
        { id: REC_B, operation: "patch", properties: { meta: { x: 1 } } },
        { id: REC_NEW, properties: DNS_PROPS, tags: { fresh: "yes" } },
        { id: REC_SAME, operation: "put", properties: DNS_PROPS },
        {
          id: REC_LOCKED,
          operation: "put",
          properties: { content: "0.0.0.0" },
        },
        { id: REC_DEL, operation: "delete" },
        { id: REC_REFUSE, properties: { ...DNS_PROPS, refuse: true } },
        { id: IDX, properties: { keyUid: "k9" } },
      ],
    };

    async function planned() {
      const response = await plan(REQUEST);
      expect(response.status).toBe(200);
      const result = whatIfResultSchema.parse(await response.json());
      const byId = new Map(
        result.changes.map((change) => [change.resourceId, change]),
      );
      return { result, byId };
    }

    function sortDiffs(diffs: PropertyDiff[]): PropertyDiff[] {
      return [...diffs].sort((a, b) => a.path.localeCompare(b.path));
    }

    test("answers one change per listed resource", async () => {
      const { result } = await planned();
      expect(result.changes.map((change) => change.resourceId).sort()).toEqual(
        REQUEST.resources.map((item) => item.id).sort(),
      );
    });

    test("a modify lists property and tag diffs by dotted path, comparing arrays whole", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_A);
      expect(change?.change).toBe("modify");
      expect(change?.operation).toBe("put");
      expect(change?.type).toBe(DNS);
      expect(sortDiffs(change?.diffs ?? [])).toEqual([
        {
          path: "properties.content",
          kind: "change",
          before: "1.2.3.4",
          after: "5.6.7.8",
        },
        { path: "properties.extra", kind: "add", after: "new" },
        { path: "properties.meta.x", kind: "change", before: 1, after: 2 },
        {
          path: "properties.meta.y",
          kind: "change",
          before: [1, 2],
          after: [1, 2, 3],
        },
        { path: "tags.added", kind: "add", after: "1" },
        { path: "tags.env", kind: "change", before: "dev", after: "prod" },
        { path: "tags.old", kind: "remove", before: "x" },
      ]);
    });

    test("a modify carries the before and after state and the etag it was planned against", async () => {
      const { byId } = await planned();
      const current = await read(REC_A);
      const change = byId.get(REC_A);
      expect(change?.etag).toBe(current.etag);
      expect(change?.before).toEqual({
        properties: { ...DNS_PROPS, meta: META },
        tags: { env: "dev", old: "x" },
      });
      expect(change?.after).toEqual({
        properties: {
          ...DNS_PROPS,
          content: "5.6.7.8",
          meta: { x: 2, y: [1, 2, 3] },
          extra: "new",
        },
        tags: { env: "prod", added: "1" },
      });
      expect(change?.execution).toBe("sync");
      expect(change?.confirmationRequired).toBe(false);
      expect(change?.blockedBy).toBeNull();
    });

    test("a nested key that disappears is a remove at its full path", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_B);
      expect(change?.change).toBe("modify");
      expect(change?.operation).toBe("patch");
      expect(change?.diffs).toEqual([
        { path: "properties.meta.y", kind: "remove", before: [1, 2] },
      ]);
    });

    test("a create has no before state and no etag", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_NEW);
      expect(change?.change).toBe("create");
      expect(change?.operation).toBe("put");
      expect(change?.before).toBeNull();
      expect(change?.etag).toBeNull();
      expect(change?.after).toEqual({
        properties: DNS_PROPS,
        tags: { fresh: "yes" },
      });
      expect(change?.blockedBy).toBeNull();
    });

    test("an identical put is noChange with no diffs", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_SAME);
      expect(change?.change).toBe("noChange");
      expect(change?.diffs).toEqual([]);
      expect(change?.etag).toBe((await read(REC_SAME)).etag);
    });

    test("a delete has an after of null", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_DEL);
      expect(change?.change).toBe("delete");
      expect(change?.operation).toBe("delete");
      expect(change?.after).toBeNull();
      expect(change?.before).toEqual({ properties: DNS_PROPS, tags: {} });
    });

    test("a locked resource is planned with blockedBy RESOURCE_LOCKED and the request still answers 200", async () => {
      const { byId } = await planned();
      const change = byId.get(REC_LOCKED);
      expect(change?.change).toBe("modify");
      expect(change?.blockedBy?.code).toBe("RESOURCE_LOCKED");
      expect(change?.blockedBy?.message.length ?? 0).toBeGreaterThan(0);
    });

    test("a provider refusal appears in blockedBy with the provider's code", async () => {
      const { byId } = await planned();
      expect(byId.get(REC_REFUSE)?.blockedBy?.code).toBe("FAKE_REFUSED");
    });

    test("execution reports async for a provider that answers 202", async () => {
      const { byId } = await planned();
      const change = byId.get(IDX);
      expect(change?.execution).toBe("async");
      expect(change?.change).toBe("modify");
      expect(change?.type).toBe(INDEX);
    });

    test("the summary counts blocked changes, deletes and no-changes", async () => {
      const { result } = await planned();
      expect(result.summary.blocked).toBe(2);
      expect(result.summary.delete).toBe(1);
      expect(result.summary.noChange).toBe(1);
    });

    test("writes nothing: no resource change, no activity, no operations, no locks", async () => {
      const before = await tableCounts();
      const propertiesBefore = (await read(REC_A)).properties;
      const etags = await Promise.all(
        [REC_A, REC_B, REC_SAME, REC_DEL, IDX].map(
          async (id) => (await read(id)).etag,
        ),
      );
      await planned();
      await plan({ mode: "complete", resources: [] });
      expect(pending).toHaveLength(0);
      expect(await tableCounts()).toEqual(before);
      const after = await Promise.all(
        [REC_A, REC_B, REC_SAME, REC_DEL, IDX].map(
          async (id) => (await read(id)).etag,
        ),
      );
      expect(after).toEqual(etags);
      await expectError(await call(REC_NEW), 404, "RESOURCE_NOT_FOUND");
      expect((await read(REC_A)).properties).toEqual(propertiesBefore);
    });

    test("complete mode plans a delete for every live resource not listed", async () => {
      await putGroup("whatif-full");
      const keep = dnsId("whatif-full", "keep");
      const dropA = dnsId("whatif-full", "drop-a");
      const dropB = dnsId("whatif-full", "drop-b");
      for (const id of [keep, dropA, dropB]) {
        await ensure(id, { properties: DNS_PROPS });
      }
      const response = await call("/resourceGroups/whatif-full/whatIf", {
        method: "POST",
        body: {
          mode: "complete",
          resources: [{ id: keep, operation: "put", properties: DNS_PROPS }],
        },
      });
      expect(response.status).toBe(200);
      const result = whatIfResultSchema.parse(await response.json());
      const kinds = Object.fromEntries(
        result.changes.map((change) => [change.resourceId, change.change]),
      );
      expect(kinds).toEqual({
        [keep]: "noChange",
        [dropA]: "delete",
        [dropB]: "delete",
      });
      expect(
        result.changes
          .filter((change) => change.change === "delete")
          .every((change) => change.operation === "delete"),
      ).toBe(true);
      expect(result.summary).toEqual({
        create: 0,
        modify: 0,
        delete: 2,
        noChange: 1,
        blocked: 0,
      });
    });

    test("incremental mode, the default, plans nothing for unlisted resources", async () => {
      const keep = dnsId("whatif-full", "keep");
      const response = await call("/resourceGroups/whatif-full/whatIf", {
        method: "POST",
        body: { resources: [{ id: keep, properties: { content: "7.7.7.7" } }] },
      });
      expect(response.status).toBe(200);
      const result = whatIfResultSchema.parse(await response.json());
      expect(result.changes.map((change) => change.resourceId)).toEqual([keep]);
      expect(result.summary).toEqual({
        create: 0,
        modify: 1,
        delete: 0,
        noChange: 0,
        blocked: 0,
      });
    });

    test("a malformed resource id is 400", async () => {
      await expectError(
        await plan({
          resources: [
            {
              id: "/resourceGroups/whatif/providers/Deniz.Network/dnsRecords/Bad_Name",
            },
          ],
        }),
        400,
      );
    });

    test("an id in another group is 400 GROUP_MISMATCH", async () => {
      await expectError(
        await plan({
          resources: [
            { id: dnsId("whatif-other", "rec-x"), properties: DNS_PROPS },
          ],
        }),
        400,
        "GROUP_MISMATCH",
      );
    });

    test("the same id twice is 400 DUPLICATE_RESOURCE", async () => {
      await expectError(
        await plan({
          resources: [
            { id: REC_A, properties: { content: "1.0.0.1" } },
            { id: REC_A, operation: "delete" },
          ],
        }),
        400,
        "DUPLICATE_RESOURCE",
      );
    });

    test("a patch of a resource that does not exist is 404", async () => {
      await expectError(
        await plan({
          resources: [
            {
              id: dnsId(G, "rec-nothing"),
              operation: "patch",
              properties: DNS_PROPS,
            },
          ],
        }),
        404,
      );
    });
  });

  describe("locks", () => {
    const G = "locks";
    const GROUP_ID = `/resourceGroups/${G}`;
    const REC = dnsId(G, "lk-a");
    const IDX = indexId(G, "lk-idx");
    const SRC = sourceId(G, "lk-idx", "lk-src");

    beforeAll(async () => {
      await putGroup(G);
      await ensure(REC, { properties: DNS_PROPS });
      await ensure(IDX, { properties: INDEX_PROPS });
      await ensure(SRC, { properties: SOURCE_PROPS });
    });

    test("PUT of a group lock answers 201 with the lock, then 200 when only the notes change", async () => {
      const created = await call(`${GROUP_ID}/locks/CanNotDelete`, {
        method: "PUT",
        body: { notes: "first" },
      });
      expect(created.status).toBe(201);
      const lock = lockSchema.parse(await created.json());
      expect(lock.scope).toBe(GROUP_ID);
      expect(lock.level).toBe("CanNotDelete");
      expect(lock.notes).toBe("first");

      const updated = await call(`${GROUP_ID}/locks/CanNotDelete`, {
        method: "PUT",
        body: { notes: "second" },
      });
      expect(updated.status).toBe(200);
      const after = lockSchema.parse(await updated.json());
      expect(after.id).toBe(lock.id);
      expect(after.notes).toBe("second");
    });

    test("DELETE of a lock answers 204, and a second DELETE 404 LOCK_NOT_FOUND", async () => {
      await unlock(GROUP_ID, "CanNotDelete");
      await expectError(
        await call(`${GROUP_ID}/locks/CanNotDelete`, { method: "DELETE" }),
        404,
        "LOCK_NOT_FOUND",
      );
    });

    test("an unknown lock level is a 400", async () => {
      await expectError(
        await call(`${REC}/locks/Frozen`, { method: "PUT", body: {} }),
        400,
      );
    });

    test("a lock on a resource that does not exist is 404 RESOURCE_NOT_FOUND", async () => {
      await expectError(
        await lockRow(dnsId(G, "lk-none"), "ReadOnly"),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("ReadOnly on a resource blocks PUT, PATCH and DELETE with 409 RESOURCE_LOCKED", async () => {
      const before = await read(REC);
      expect((await lockRow(REC, "ReadOnly")).status).toBe(201);
      try {
        await expectError(
          await put(REC, { properties: { content: "4.3.2.1" } }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await call(REC, {
            method: "PATCH",
            body: { properties: { content: "4.3.2.1" } },
            headers: { "if-match": before.etag },
          }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await call(REC, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
        const after = await read(REC);
        expect(after.etag).toBe(before.etag);
        expect(after.properties).toEqual(before.properties);
      } finally {
        await unlock(REC, "ReadOnly");
      }
      expect(
        (await put(REC, { properties: { content: "4.3.2.1" } })).status,
      ).toBe(200);
    });

    test("CanNotDelete on a resource blocks DELETE but allows PUT and PATCH", async () => {
      expect((await lockRow(REC, "CanNotDelete")).status).toBe(201);
      try {
        expect(
          (await put(REC, { properties: { content: "5.4.3.2" } })).status,
        ).toBe(200);
        const current = await read(REC);
        const patched = await call(REC, {
          method: "PATCH",
          body: { properties: { proxied: true } },
          headers: { "if-match": current.etag },
        });
        expect(patched.status).toBe(200);
        await expectError(
          await call(REC, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
        expect((await read(REC)).id).toBe(REC);
      } finally {
        await unlock(REC, "CanNotDelete");
      }
    });

    test("a ReadOnly lock on a parent blocks writes and deletes of its child", async () => {
      expect((await lockRow(IDX, "ReadOnly")).status).toBe(201);
      try {
        await expectError(
          await put(SRC, { properties: { syncEnabled: false } }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await call(SRC, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await put(sourceId(G, "lk-idx", "lk-new"), {
            properties: SOURCE_PROPS,
          }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(IDX, "ReadOnly");
      }
    });

    test("a CanNotDelete lock on a parent blocks deleting its child but not writing it", async () => {
      expect((await lockRow(IDX, "CanNotDelete")).status).toBe(201);
      try {
        expect(
          (await put(SRC, { properties: { syncEnabled: false } })).status,
        ).toBe(200);
        await expectError(
          await call(SRC, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(IDX, "CanNotDelete");
      }
    });

    test("a ReadOnly group lock blocks creating a resource in the group and changing one", async () => {
      expect((await lockRow(GROUP_ID, "ReadOnly")).status).toBe(201);
      try {
        await expectError(
          await put(dnsId(G, "lk-fresh"), { properties: DNS_PROPS }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await put(REC, { properties: { content: "7.7.7.7" } }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(GROUP_ID, "ReadOnly");
      }
      await expectError(
        await call(dnsId(G, "lk-fresh")),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("a CanNotDelete group lock allows creating but blocks deleting a resource in it", async () => {
      expect((await lockRow(GROUP_ID, "CanNotDelete")).status).toBe(201);
      const fresh = dnsId(G, "lk-fresh2");
      try {
        expect((await put(fresh, { properties: DNS_PROPS })).status).toBe(201);
        await expectError(
          await call(fresh, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(GROUP_ID, "CanNotDelete");
      }
      expect((await call(fresh, { method: "DELETE" })).status).toBe(204);
    });

    test("any lock on an empty group blocks deleting the group", async () => {
      for (const level of ["CanNotDelete", "ReadOnly"] as const) {
        const name = `lk-empty-${level === "ReadOnly" ? "ro" : "cnd"}`;
        await putGroup(name);
        expect((await lockRow(`/resourceGroups/${name}`, level)).status).toBe(
          201,
        );
        await expectError(
          await call(`/resourceGroups/${name}`, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
        expect((await getGroup(name)).name).toBe(name);
      }
    });

    test("lists locks per scope, and every lock in the group from the group route", async () => {
      expect((await lockRow(GROUP_ID, "CanNotDelete")).status).toBe(201);
      expect((await lockRow(REC, "CanNotDelete")).status).toBe(201);
      expect((await lockRow(SRC, "ReadOnly")).status).toBe(201);
      try {
        const group = lockListSchema.parse(
          await (await call(`${GROUP_ID}/locks`)).json(),
        );
        expect(
          group.value.map((lock) => `${lock.scope} ${lock.level}`).sort(),
        ).toEqual(
          [
            `${GROUP_ID} CanNotDelete`,
            `${REC} CanNotDelete`,
            `${SRC} ReadOnly`,
          ].sort(),
        );

        const resource = lockListSchema.parse(
          await (await call(`${REC}/locks`)).json(),
        );
        expect(resource.value.map((lock) => lock.level)).toEqual([
          "CanNotDelete",
        ]);
        expect(resource.value[0]?.scope).toBe(REC);

        const child = lockListSchema.parse(
          await (await call(`${SRC}/locks`)).json(),
        );
        expect(
          child.value.map((lock) => `${lock.scope} ${lock.level}`),
        ).toEqual([`${SRC} ReadOnly`]);

        const parent = lockListSchema.parse(
          await (await call(`${IDX}/locks`)).json(),
        );
        expect(parent.value).toEqual([]);
      } finally {
        await unlock(GROUP_ID, "CanNotDelete");
        await unlock(REC, "CanNotDelete");
        await unlock(SRC, "ReadOnly");
      }
    });

    test("putting and deleting a lock writes activity entries", async () => {
      await lockRow(REC, "ReadOnly");
      await unlock(REC, "ReadOnly");
      await lockRow(GROUP_ID, "ReadOnly");
      await unlock(GROUP_ID, "ReadOnly");
      const page = await groupActivity(G, "limit=4");
      expect(
        page.value.map((entry) => [entry.action, entry.resourceId]),
      ).toEqual([
        ["locks/ReadOnly/delete", null],
        ["locks/ReadOnly/put", null],
        ["locks/ReadOnly/delete", REC],
        ["locks/ReadOnly/put", REC],
      ]);
      expect(page.value.every((entry) => entry.group === G)).toBe(true);
    });
  });

  describe("activity", () => {
    const G = "activity";
    const REC = dnsId(G, "act-a");
    const IDX = indexId(G, "act-idx");
    const SRC = sourceId(G, "act-idx", "act-src");
    const etags: Record<string, string> = {};

    beforeAll(async () => {
      const group = await call(`/resourceGroups/${G}`, {
        method: "PUT",
        body: { tags: { a: "1" } },
        headers: { "x-platform-caller": "portal" },
      });
      expect(group.status).toBe(201);

      const created = await put(
        REC,
        { properties: DNS_PROPS },
        { "x-platform-caller": "cli" },
      );
      etags.created = looseResourceSchema.parse(await created.json()).etag;
      const updated = await put(
        REC,
        { properties: { content: "2.2.2.2" } },
        { "x-platform-caller": "terraform" },
      );
      etags.updated = looseResourceSchema.parse(await updated.json()).etag;

      expect(
        (
          await put(
            IDX,
            { properties: INDEX_PROPS },
            { "x-platform-caller": "cli" },
          )
        ).status,
      ).toBe(202);
      await drain();
      expect(
        (
          await put(
            SRC,
            { properties: SOURCE_PROPS },
            { "x-platform-caller": "cli" },
          )
        ).status,
      ).toBe(201);
      expect(
        (
          await put(
            SRC,
            { properties: { syncEnabled: false } },
            { "x-platform-caller": "terraform" },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await call(REC, {
            method: "DELETE",
            headers: { "x-platform-caller": "cli" },
          })
        ).status,
      ).toBe(204);
    });

    test("the group log lists every write newest first", async () => {
      const page = await groupActivity(G);
      expect(
        page.value.map((entry) => [entry.action, entry.resourceId]),
      ).toEqual([
        ["Deniz.Network/dnsRecords/delete", REC],
        ["Deniz.Search/meiliIndexes/sources/put", SRC],
        ["Deniz.Search/meiliIndexes/sources/put", SRC],
        ["Deniz.Search/meiliIndexes/put", IDX],
        ["Deniz.Network/dnsRecords/put", REC],
        ["Deniz.Network/dnsRecords/put", REC],
        ["groups/put", null],
      ]);
      const stamps = page.value.map((entry) => Date.parse(entry.ts));
      expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
      expect(page.value.every((entry) => entry.group === G)).toBe(true);
      expect(page.nextCursor).toBeNull();
    });

    test("a create has a null beforeEtag and the created etag after", async () => {
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(REC)}`,
      );
      const create = page.value.at(-1);
      expect(create?.action).toBe("Deniz.Network/dnsRecords/put");
      expect(create?.beforeEtag).toBeNull();
      expect(create?.afterEtag).toBe(etags.created ?? "");
      expect(create?.caller).toBe("cli");
      expect(create?.operationId).not.toBeNull();
    });

    test("an update records the etag on either side", async () => {
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(REC)}`,
      );
      const update = page.value[1];
      expect(update?.caller).toBe("terraform");
      expect(update?.beforeEtag).toBe(etags.created ?? "");
      expect(update?.afterEtag).toBe(etags.updated ?? "");
      expect(revision(update?.afterEtag)).toBe(
        revision(update?.beforeEtag) + 1,
      );
    });

    test("a hard delete has a null afterEtag", async () => {
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(REC)}`,
      );
      const deletion = page.value[0];
      expect(deletion?.action).toBe("Deniz.Network/dnsRecords/delete");
      expect(deletion?.beforeEtag).toBe(etags.updated ?? "");
      expect(deletion?.afterEtag).toBeNull();
    });

    test("a group event has a null resourceId", async () => {
      const page = await groupActivity(G);
      const groupEvent = page.value.at(-1);
      expect(groupEvent?.action).toBe("groups/put");
      expect(groupEvent?.resourceId).toBeNull();
      expect(groupEvent?.caller).toBe("portal");
    });

    test("caller filters to that caller's entries", async () => {
      const page = await groupActivity(G, "caller=terraform");
      expect(page.value.map((entry) => entry.resourceId)).toEqual([SRC, REC]);
      expect(page.value.every((entry) => entry.caller === "terraform")).toBe(
        true,
      );
    });

    test("resourceId filters to the resource and its children", async () => {
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(IDX)}`,
      );
      expect(page.value.map((entry) => entry.resourceId)).toEqual([
        SRC,
        SRC,
        IDX,
      ]);
    });

    test("the resource route includes the resource's children", async () => {
      const response = await call(`${IDX}/activity`);
      expect(response.status).toBe(200);
      const page = activityPageSchema.parse(await response.json());
      expect(page.value.map((entry) => entry.resourceId)).toEqual([
        SRC,
        SRC,
        IDX,
      ]);
    });

    test("the child route lists only the child", async () => {
      const response = await call(`${SRC}/activity`);
      expect(response.status).toBe(200);
      const page = activityPageSchema.parse(await response.json());
      expect(page.value.map((entry) => entry.resourceId)).toEqual([SRC, SRC]);
    });

    test("the resource route filters by caller", async () => {
      const response = await call(`${IDX}/activity?caller=cli`);
      expect(response.status).toBe(200);
      const page = activityPageSchema.parse(await response.json());
      expect(page.value.map((entry) => entry.resourceId)).toEqual([SRC, IDX]);
    });

    test("since keeps only entries after the given instant", async () => {
      const all = (await groupActivity(G)).value;
      const third = all[2];
      if (third === undefined) throw new Error("fixture has too few entries");
      const since = new Date(Date.parse(third.ts) + 1).toISOString();
      const page = await groupActivity(G, `since=${encodeURIComponent(since)}`);
      expect(page.value.map((entry) => entry.id)).toEqual(
        all.slice(0, 2).map((entry) => entry.id),
      );
    });

    test("pages with limit and cursor in the same newest-first order", async () => {
      const all = (await groupActivity(G)).value.map((entry) => entry.id);
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await groupActivity(
          G,
          cursor === null
            ? "limit=3"
            : `limit=3&cursor=${encodeURIComponent(cursor)}`,
        );
        expect(page.value.length).toBeLessThanOrEqual(3);
        seen.push(...page.value.map((entry) => entry.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toEqual(all);
    });

    test("the activity of a group that never existed is 404 GROUP_NOT_FOUND", async () => {
      await expectError(
        await call("/resourceGroups/never-was/activity"),
        404,
        "GROUP_NOT_FOUND",
      );
    });
  });

  describe("Key Vault writes honour locks and write activity", () => {
    const G = "vaults";
    const VAULT = formatResourceId({
      group: G,
      type: "Deniz.KeyVault/vaults",
      names: ["kv-a"],
    });
    const SECRET = `${VAULT}/secrets/db-password`;

    beforeAll(async () => {
      await putGroup(G);
    });

    test("a vault PUT writes a create entry", async () => {
      const response = await call(VAULT, { method: "PUT", body: {} });
      expect(response.status).toBe(201);
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(VAULT)}`,
      );
      expect(page.value.map((entry) => entry.action)).toEqual([
        "Deniz.KeyVault/vaults/put",
      ]);
      expect(page.value[0]?.beforeEtag).toBeNull();
      expect(page.value[0]?.afterEtag).not.toBeNull();
    });

    test("a secret PUT writes an entry for the secret", async () => {
      const response = await call(SECRET, {
        method: "PUT",
        body: { value: "hunter2" },
      });
      expect(response.status).toBe(201);
      const page = await groupActivity(
        G,
        `resourceId=${encodeURIComponent(SECRET)}`,
      );
      expect(page.value.map((entry) => entry.action)).toEqual([
        "Deniz.KeyVault/vaults/secrets/put",
      ]);
      expect(page.value[0]?.resourceId).toBe(SECRET);
    });

    test("a ReadOnly group lock refuses a vault update with 409 RESOURCE_LOCKED", async () => {
      expect((await lockRow(`/resourceGroups/${G}`, "ReadOnly")).status).toBe(
        201,
      );
      try {
        await expectError(
          await call(VAULT, { method: "PUT", body: { tags: { x: "1" } } }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(`/resourceGroups/${G}`, "ReadOnly");
      }
    });

    test("a ReadOnly vault lock refuses a new secret version", async () => {
      expect((await lockRow(VAULT, "ReadOnly")).status).toBe(201);
      try {
        await expectError(
          await call(SECRET, { method: "PUT", body: { value: "changed" } }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(VAULT, "ReadOnly");
      }
    });

    test("a CanNotDelete vault lock refuses deleting its secret", async () => {
      expect((await lockRow(VAULT, "CanNotDelete")).status).toBe(201);
      try {
        await expectError(
          await call(SECRET, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(VAULT, "CanNotDelete");
      }
    });
  });

  describe("recoverInterruptedOperations", () => {
    const G = "recovery";
    const UPDATING = indexId(G, "rc-upd");
    const CREATING = indexId(G, "rc-new");

    test("fails open operations and the resources they left mid-change", async () => {
      await putGroup(G);
      await ensure(UPDATING, { properties: INDEX_PROPS });

      const update = await put(UPDATING, { properties: { keyUid: "k2" } });
      expect(update.status).toBe(202);
      const updateOp = acceptedWriteSchema.parse(await update.json()).operation;
      const create = await put(CREATING, { properties: INDEX_PROPS });
      expect(create.status).toBe(202);
      const createOp = acceptedWriteSchema.parse(await create.json()).operation;
      expect((await read(UPDATING)).provisioningState).toBe("Updating");
      expect((await read(CREATING)).provisioningState).toBe("Creating");

      pending.length = 0;
      const recovered = await recoverInterruptedOperations(db);
      expect(recovered).toBeGreaterThan(0);

      for (const op of [updateOp, createOp]) {
        const settled = await operation(op.id);
        expect(settled.status).toBe("Failed");
        expect(settled.endedAt).not.toBeNull();
        expect(settled.error).not.toBeNull();
      }
      expect((await read(UPDATING)).provisioningState).toBe("Failed");
      expect((await read(CREATING)).provisioningState).toBe("Failed");

      const open = operationPageSchema.parse(
        await (await call(`/operations?group=${G}&status=Accepted`)).json(),
      );
      expect(open.value).toEqual([]);
    });

    test("a resource failed by recovery accepts the next write", async () => {
      const response = await put(UPDATING, { properties: { keyUid: "k3" } });
      expect(response.status).toBe(202);
      await drain();
      const after = await read(UPDATING);
      expect(after.provisioningState).toBe("Succeeded");
      expect(after.properties.keyUid).toBe("k3");
    });
  });
});
