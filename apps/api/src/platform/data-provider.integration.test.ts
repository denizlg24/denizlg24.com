import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  createProvisionerRegistry,
  type PeekableRateLimitStore,
  type Provisioner,
  projects,
  type RateLimitDecision,
  resourceConnections,
  resources,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  type SearchKeyClient,
  users,
} from "@repo/cloud-core";
import {
  createDataProvider,
  createProviderRegistry,
  type Scheduler,
} from "@repo/cloud-core/platform";
import type { DbType } from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  activityEntrySchema,
  formatResourceId,
  mongoDatabaseSchema,
  operationSchema,
  parseEtag,
  platformErrorResponseSchema,
  postgresDatabaseSchema,
  type ResourceType,
  redisCacheSchema,
  resourceSchema,
  SOFT_DELETE_RETENTION_DAYS,
  whatIfResultSchema,
} from "@repo/schemas/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry and legacy resource tables are truncated.
 *
 * The engines are fake provisioners (the boundary the provider provisions
 * through) and the scheduler is manual so an accepted operation runs only
 * when a test drains it.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const DAY_MS = 24 * 60 * 60 * 1000;

const PG: ResourceType = "Deniz.Data/postgresDatabases";
const MONGO: ResourceType = "Deniz.Data/mongoDatabases";
const REDIS: ResourceType = "Deniz.Data/redisCaches";

function dataId(group: string, type: ResourceType, name: string): string {
  return formatResourceId({ group, type, names: [name] });
}

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];
type DeprovisionTarget = Parameters<Provisioner["deprovision"]>[0];

class FakeProvisioner implements Provisioner {
  readonly provisioned: ProvisionTarget[] = [];
  readonly deprovisioned: DeprovisionTarget[] = [];
  failNext = false;

  constructor(readonly type: DbType) {}

  async provision(target: ProvisionTarget): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("engine refused the database");
    }
    this.provisioned.push(target);
  }

  async deprovision(target: DeprovisionTarget): Promise<void> {
    this.deprovisioned.push(target);
  }
}

const refusingSearch: SearchKeyClient = {
  async createKey() {
    throw new Error("a data resource issued a search key");
  },
  async deleteKey() {
    throw new Error("a data resource revoked a search key");
  },
};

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

const resourcePageSchema = z.object({
  value: z.array(resourceSchema),
  nextCursor: z.string().nullable(),
});
const activityPageSchema = z.object({
  value: z.array(activityEntrySchema),
  nextCursor: z.string().nullable(),
});

function revision(etag: string): number {
  const parsed = parseEtag(etag);
  if (parsed === null) throw new Error(`not an etag: ${etag}`);
  return parsed;
}

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

describeDb("Deniz.Data provider through /platform/v1", () => {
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

  const postgres = new FakeProvisioner("postgres");
  const mongo = new FakeProvisioner("mongodb");
  const redis = new FakeProvisioner("redis");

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
      kms: null,
      providers: createProviderRegistry([
        createDataProvider({
          registry: createProvisionerRegistry([postgres, mongo, redis]),
          encryptionSecret: "data-provider-test-encryption-secret",
          search: refusingSearch,
        }),
      ]),
      schedule,
    }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "data-provider-preview-share-secret-32-bytes",
    }),
  });

  let superCookie = "";
  let ownerId = "";

  async function seedOwner(username: string): Promise<{
    cookie: string;
    id: string;
  }> {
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
    return { cookie: cookieHeader(signIn.headers), id };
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

  async function putGroup(name: string): Promise<void> {
    const response = await call(`/resourceGroups/${name}`, {
      method: "PUT",
      body: {},
    });
    expect([200, 201]).toContain(response.status);
  }

  async function readPostgres(id: string) {
    const response = await call(id);
    expect(response.status).toBe(200);
    return postgresDatabaseSchema.parse(await response.json());
  }

  /** PUTs a database, expects the 202, and settles the operation. */
  async function createDatabase(
    id: string,
    body: Record<string, unknown> = {},
  ): Promise<void> {
    const response = await call(id, { method: "PUT", body });
    expect(response.status).toBe(202);
    await drain();
  }

  async function registryRow(id: string, deleted: boolean) {
    const parsed = id.split("/");
    const group = parsed[2] ?? "";
    const name = parsed.at(-1) ?? "";
    const type = `${parsed[4]}/${parsed[5]}`;
    const rows = await db
      .select({
        id: rmResources.id,
        deletedAt: rmResources.deletedAt,
        scheduledPurgeAt: rmResources.scheduledPurgeAt,
      })
      .from(rmResources)
      .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
      .where(
        and(
          eq(rmResourceGroups.name, group),
          eq(rmResources.type, type),
          eq(rmResources.name, name),
          deleted
            ? sql`${rmResources.deletedAt} IS NOT NULL`
            : isNull(rmResources.deletedAt),
        ),
      );
    return rows;
  }

  async function listIds(group: string, deleted: boolean): Promise<string[]> {
    const response = await call(
      `/resourceGroups/${group}/resources${deleted ? "?deleted=true" : ""}`,
    );
    expect(response.status).toBe(200);
    return resourcePageSchema
      .parse(await response.json())
      .value.map((resource) => resource.id);
  }

  async function activityActions(id: string): Promise<string[]> {
    const response = await call(`${id}/activity`);
    expect(response.status).toBe(200);
    return activityPageSchema
      .parse(await response.json())
      .value.map((entry) => entry.action);
  }

  async function legacyIdFor(database: string): Promise<string> {
    const rows = await db
      .select({ id: resources.id })
      .from(resources)
      .where(eq(resources.dbName, database));
    const row = rows[0];
    if (row === undefined) throw new Error(`no legacy row for ${database}`);
    return row.id;
  }

  async function groupRowId(name: string): Promise<string> {
    const rows = await db
      .select({ id: rmResourceGroups.id })
      .from(rmResourceGroups)
      .where(
        and(
          eq(rmResourceGroups.name, name),
          isNull(rmResourceGroups.deletedAt),
        ),
      );
    const row = rows[0];
    if (row === undefined) throw new Error(`no group ${name}`);
    return row.id;
  }

  async function softDelete(id: string, name: string): Promise<void> {
    const response = await call(`${id}?confirm=${name}`, { method: "DELETE" });
    expect(response.status).toBe(204);
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${resourceConnections}, ${resources}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedOwner("data-owner");
    superCookie = owner.cookie;
    ownerId = owner.id;
    await putGroup("data");
    await putGroup("data-locks");
  });

  afterAll(async () => {
    pending.length = 0;
    await db.$client.end({ timeout: 5 });
  });

  describe("create", () => {
    const ORDERS = dataId("data", PG, "orders");

    test("PUT answers 202 with the operation and a Creating resource", async () => {
      const response = await call(ORDERS, {
        method: "PUT",
        body: { properties: { server: "shared" } },
      });
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      expect(response.headers.get("operation-location")).toBe(
        `/platform/v1/operations/${body.operation.id}`,
      );
      expect(response.headers.get("retry-after")).toBe("2");
      expect(body.operation.status).toBe("Accepted");
      expect(body.resource?.provisioningState).toBe("Creating");
      expect(postgres.provisioned).toHaveLength(0);

      await drain();
      const op = operationSchema.parse(
        await (await call(`/operations/${body.operation.id}`)).json(),
      );
      expect(op.status).toBe("Succeeded");
    });

    test("provisions exactly once through the postgres provisioner", async () => {
      expect(postgres.provisioned).toHaveLength(1);
      expect(mongo.provisioned).toHaveLength(0);
      expect(redis.provisioned).toHaveLength(0);
    });

    test("the settled resource reports the shared server, the default placement and what was provisioned", async () => {
      const resource = await readPostgres(ORDERS);
      const target = postgres.provisioned[0];
      expect(resource.provisioningState).toBe("Succeeded");
      expect(resource.provisioningError).toBeNull();
      expect(resource.properties.server).toBe("shared");
      expect(resource.properties.placement).toBe("platform");
      expect(resource.properties.database).toBe(target?.dbName ?? "");
      expect(resource.properties.username).toBe(target?.username ?? "");
      expect(resource.physicalName).toBe(target?.dbName ?? "");
      expect(resource.properties.database.length).toBeGreaterThan(0);
    });

    test("never puts the database password on the wire", async () => {
      const password = postgres.provisioned[0]?.password ?? "";
      expect(password.length).toBeGreaterThan(0);
      const text = await (await call(ORDERS)).text();
      expect(text).not.toContain(password);
      const list = await (await call("/resourceGroups/data/resources")).text();
      expect(list).not.toContain(password);
    });

    test("server defaults to shared when no properties are sent", async () => {
      const id = dataId("data", PG, "no-props");
      await createDatabase(id);
      expect((await readPostgres(id)).properties.server).toBe("shared");
    });

    test("a mongo database provisions through the mongo provisioner and keeps a requested placement", async () => {
      const id = dataId("data", MONGO, "events");
      await createDatabase(id, { properties: { placement: "host" } });
      expect(mongo.provisioned).toHaveLength(1);
      const response = await call(id);
      expect(response.status).toBe(200);
      const resource = mongoDatabaseSchema.parse(await response.json());
      expect(resource.properties.placement).toBe("host");
      expect(resource.properties.database).toBe(
        mongo.provisioned[0]?.dbName ?? "",
      );
    });

    test("a redis cache provisions through the redis provisioner", async () => {
      const id = dataId("data", REDIS, "cache");
      await createDatabase(id);
      expect(redis.provisioned).toHaveLength(1);
      const response = await call(id);
      expect(response.status).toBe(200);
      const resource = redisCacheSchema.parse(await response.json());
      expect(resource.properties.server).toBe("shared");
      expect(resource.provisioningState).toBe("Succeeded");
    });

    test("a server other than shared is 400 UNSUPPORTED_SERVER and creates nothing", async () => {
      const id = dataId("data", PG, "dedicated");
      const before = postgres.provisioned.length;
      await expectError(
        await call(id, {
          method: "PUT",
          body: { properties: { server: "dedicated:big" } },
        }),
        400,
        "UNSUPPORTED_SERVER",
      );
      expect(pending).toHaveLength(0);
      expect(postgres.provisioned).toHaveLength(before);
      await expectError(await call(id), 404, "RESOURCE_NOT_FOUND");
    });

    test("a client-set database, username or keyPrefix is 400 READ_ONLY_PROPERTY", async () => {
      const cases: [string, Record<string, unknown>][] = [
        [dataId("data", PG, "ro-db"), { database: "mine" }],
        [dataId("data", PG, "ro-user"), { username: "mine" }],
        [dataId("data", REDIS, "ro-prefix"), { keyPrefix: "mine:" }],
      ];
      for (const [id, properties] of cases) {
        await expectError(
          await call(id, { method: "PUT", body: { properties } }),
          400,
          "READ_ONLY_PROPERTY",
        );
        await expectError(await call(id), 404, "RESOURCE_NOT_FOUND");
      }
      expect(pending).toHaveLength(0);
    });

    test("a legacy resource of the same kind and name is 409 PHYSICAL_NAME_TAKEN", async () => {
      await db.insert(resources).values({
        kind: "postgres",
        name: "legacy-taken",
        dbName: "legacy_taken_db",
        username: "legacy_taken_user",
        encryptedPassword: "ciphertext",
        iv: "iv",
        authTag: "tag",
      });
      const id = dataId("data", PG, "legacy-taken");
      await expectError(
        await call(id, { method: "PUT", body: {} }),
        409,
        "PHYSICAL_NAME_TAKEN",
      );
      expect(pending).toHaveLength(0);
    });

    test("a failed create leaves the resource Failed and repeating the PUT retries it", async () => {
      const id = dataId("data", PG, "flaky");
      postgres.failNext = true;
      const first = await call(id, { method: "PUT", body: {} });
      expect(first.status).toBe(202);
      const firstOp = acceptedWriteSchema.parse(await first.json()).operation;
      await drain();

      const failedOp = operationSchema.parse(
        await (await call(`/operations/${firstOp.id}`)).json(),
      );
      expect(failedOp.status).toBe("Failed");
      expect(failedOp.error).not.toBeNull();
      const failed = await readPostgres(id);
      expect(failed.provisioningState).toBe("Failed");
      expect(failed.provisioningError).not.toBeNull();
      expect(await activityActions(id)).toContain(
        "Deniz.Data/postgresDatabases/put:failed",
      );

      const provisionedBefore = postgres.provisioned.length;
      const retry = await call(id, { method: "PUT", body: {} });
      expect(retry.status).toBe(202);
      await drain();
      const settled = await readPostgres(id);
      expect(settled.provisioningState).toBe("Succeeded");
      expect(settled.provisioningError).toBeNull();
      expect(postgres.provisioned).toHaveLength(provisionedBefore + 1);
      expect(settled.properties.database).toBe(
        postgres.provisioned.at(-1)?.dbName ?? "",
      );
    });
  });

  describe("update", () => {
    const ID = dataId("data", PG, "ledger");

    beforeAll(async () => {
      await createDatabase(ID, { properties: {}, tags: { stage: "dev" } });
    });

    test("a tags-only PUT finishes inline with 200, replaces tags and bumps the etag by one", async () => {
      const before = await readPostgres(ID);
      const provisioned = postgres.provisioned.length;
      const response = await call(ID, {
        method: "PUT",
        body: { tags: { stage: "prod", owner: "deniz" } },
      });
      expect(response.status).toBe(200);
      const after = postgresDatabaseSchema.parse(await response.json());
      expect(after.tags).toEqual({ stage: "prod", owner: "deniz" });
      expect(after.properties).toEqual(before.properties);
      expect(revision(after.etag)).toBe(revision(before.etag) + 1);
      expect(response.headers.get("etag")).toBe(after.etag);
      expect(pending).toHaveLength(0);
      expect(postgres.provisioned).toHaveLength(provisioned);
    });

    test("a PATCH of tags with If-Match finishes inline with 200", async () => {
      const before = await readPostgres(ID);
      const response = await call(ID, {
        method: "PATCH",
        body: { tags: { stage: "staging" } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      const after = postgresDatabaseSchema.parse(await response.json());
      expect(after.tags).toEqual({ stage: "staging" });
      expect(revision(after.etag)).toBe(revision(before.etag) + 1);
    });

    test("sending an existing property with its current value is a no-change 200", async () => {
      const before = await readPostgres(ID);
      const response = await call(ID, {
        method: "PUT",
        body: {
          properties: {
            server: before.properties.server,
            placement: before.properties.placement,
          },
        },
      });
      expect(response.status).toBe(200);
      expect((await readPostgres(ID)).etag).toBe(before.etag);
    });

    test("a PUT with neither properties nor tags is a no-change 200", async () => {
      const before = await readPostgres(ID);
      const response = await call(ID, { method: "PUT", body: {} });
      expect(response.status).toBe(200);
      const after = await readPostgres(ID);
      expect(after.etag).toBe(before.etag);
      expect(after.tags).toEqual(before.tags);
    });

    test("changing an existing property is 400 IMMUTABLE_PROPERTY and changes nothing", async () => {
      const before = await readPostgres(ID);
      await expectError(
        await call(ID, {
          method: "PUT",
          body: { properties: { placement: "host" } },
        }),
        400,
        "IMMUTABLE_PROPERTY",
      );
      const after = await readPostgres(ID);
      expect(after.etag).toBe(before.etag);
      expect(after.properties.placement).toBe("platform");
    });
  });

  describe("soft delete and recover", () => {
    const NAME = "archive";
    const ID = dataId("data", PG, NAME);

    beforeAll(async () => {
      await createDatabase(ID);
    });

    test("DELETE without ?confirm is 400 CONFIRMATION_REQUIRED", async () => {
      await expectError(
        await call(ID, { method: "DELETE" }),
        400,
        "CONFIRMATION_REQUIRED",
      );
      expect((await readPostgres(ID)).id).toBe(ID);
    });

    test("DELETE with the wrong name is 400 CONFIRMATION_MISMATCH", async () => {
      await expectError(
        await call(`${ID}?confirm=orders`, { method: "DELETE" }),
        400,
        "CONFIRMATION_MISMATCH",
      );
      expect((await readPostgres(ID)).id).toBe(ID);
    });

    test("DELETE with the name answers 204 without deprovisioning", async () => {
      await softDelete(ID, NAME);
      expect(postgres.deprovisioned).toHaveLength(0);
      expect(pending).toHaveLength(0);
    });

    test("a soft-deleted database is scheduled for purge 14 days after deletion", async () => {
      const rows = await registryRow(ID, true);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      const deletedAt = row?.deletedAt?.getTime() ?? Number.NaN;
      const purgeAt = row?.scheduledPurgeAt?.getTime() ?? Number.NaN;
      expect(SOFT_DELETE_RETENTION_DAYS).toBe(14);
      expect(Math.abs(purgeAt - deletedAt - 14 * DAY_MS)).toBeLessThan(1000);
      expect(Math.abs(deletedAt - Date.now())).toBeLessThan(60_000);
    });

    test("a soft-deleted database reads 404 and leaves the default list", async () => {
      await expectError(await call(ID), 404, "RESOURCE_NOT_FOUND");
      expect(await listIds("data", false)).not.toContain(ID);
    });

    test("?deleted=true lists the soft-deleted database and nothing live", async () => {
      const deleted = await listIds("data", true);
      expect(deleted).toContain(ID);
      expect(deleted).not.toContain(dataId("data", PG, "orders"));
    });

    test("recover answers 200 with the resource and puts it back", async () => {
      const response = await call(`${ID}/recover`, { method: "POST" });
      expect(response.status).toBe(200);
      const resource = postgresDatabaseSchema.parse(await response.json());
      expect(resource.id).toBe(ID);
      expect((await readPostgres(ID)).id).toBe(ID);
      expect(await listIds("data", false)).toContain(ID);
      expect(await listIds("data", true)).not.toContain(ID);
      expect(
        postgres.provisioned.filter(
          (target) => target.dbName === resource.properties.database,
        ),
      ).toHaveLength(1);
    });

    test("delete and recover each write an activity entry", async () => {
      const actions = await activityActions(ID);
      expect(actions.slice(0, 2)).toEqual([
        "Deniz.Data/postgresDatabases/recover",
        "Deniz.Data/postgresDatabases/delete",
      ]);
    });

    test("recover after the name was reused is 409 RESOURCE_EXISTS", async () => {
      await softDelete(ID, NAME);
      await db.insert(rmResources).values({
        groupId: await groupRowId("data"),
        type: PG,
        name: NAME,
        createdBy: "portal",
        lastModifiedBy: "portal",
      });
      await expectError(
        await call(`${ID}/recover`, { method: "POST" }),
        409,
        "RESOURCE_EXISTS",
      );
      expect(await registryRow(ID, true)).toHaveLength(1);
      await db
        .delete(rmResources)
        .where(
          and(
            eq(rmResources.name, NAME),
            eq(rmResources.type, PG),
            isNull(rmResources.deletedAt),
          ),
        );
    });

    test("a database something references is 409 RESOURCE_REFERENCED on delete", async () => {
      const id = dataId("data", PG, "shared-db");
      await createDatabase(id);
      const target = (await registryRow(id, false))[0];
      if (target === undefined) throw new Error("no registry row");
      const [site] = await db
        .insert(rmResources)
        .values({
          groupId: await groupRowId("data"),
          type: "Deniz.Web/sites",
          name: "consumer-web",
          createdBy: "portal",
          lastModifiedBy: "portal",
        })
        .returning({ id: rmResources.id });
      if (site === undefined) throw new Error("no site row");
      await db.insert(rmReferences).values({
        fromResourceId: site.id,
        toResourceId: target.id,
        kind: "connection",
        envPrefix: "DATABASE",
      });
      try {
        await expectError(
          await call(`${id}?confirm=shared-db`, { method: "DELETE" }),
          409,
          "RESOURCE_REFERENCED",
        );
        expect((await readPostgres(id)).id).toBe(id);
      } finally {
        await db.delete(rmResources).where(eq(rmResources.id, site.id));
      }
    });
  });

  describe("purge", () => {
    const NAME = "scratch";
    const ID = dataId("data", PG, NAME);
    let database = "";

    beforeAll(async () => {
      await createDatabase(ID);
      database = (await readPostgres(ID)).properties.database;
    });

    test("purging a database that is not soft-deleted is 404", async () => {
      await expectError(
        await call(`${ID}/purge?confirm=${NAME}`, { method: "POST" }),
        404,
      );
      expect(pending).toHaveLength(0);
      expect(postgres.deprovisioned).toHaveLength(0);
    });

    test("purge without ?confirm is 400 CONFIRMATION_REQUIRED", async () => {
      await softDelete(ID, NAME);
      await expectError(
        await call(`${ID}/purge`, { method: "POST" }),
        400,
        "CONFIRMATION_REQUIRED",
      );
    });

    test("purge with the wrong name is 400 CONFIRMATION_MISMATCH", async () => {
      await expectError(
        await call(`${ID}/purge?confirm=orders`, { method: "POST" }),
        400,
        "CONFIRMATION_MISMATCH",
      );
      expect(postgres.deprovisioned).toHaveLength(0);
    });

    test("purge with a legacy connection still in place is 409 RESOURCE_CONNECTED", async () => {
      const [project] = await db
        .insert(projects)
        .values({ name: "Consumer", slug: "consumer", ownerId })
        .returning({ id: projects.id });
      if (project === undefined) throw new Error("no project");
      const [connection] = await db
        .insert(resourceConnections)
        .values({
          resourceId: await legacyIdFor(database),
          projectId: project.id,
          envPrefix: "DATABASE",
        })
        .returning({ id: resourceConnections.id });
      if (connection === undefined) throw new Error("no connection");
      try {
        await expectError(
          await call(`${ID}/purge?confirm=${NAME}`, { method: "POST" }),
          409,
          "RESOURCE_CONNECTED",
        );
        expect(pending).toHaveLength(0);
        expect(postgres.deprovisioned).toHaveLength(0);
      } finally {
        await db
          .delete(resourceConnections)
          .where(eq(resourceConnections.id, connection.id));
      }
    });

    test("purge answers 202, deprovisions the database and removes the registry row", async () => {
      const response = await call(`${ID}/purge?confirm=${NAME}`, {
        method: "POST",
      });
      expect(response.status).toBe(202);
      const body = acceptedWriteSchema.parse(await response.json());
      expect(response.headers.get("operation-location")).toBe(
        `/platform/v1/operations/${body.operation.id}`,
      );
      expect(postgres.deprovisioned).toHaveLength(0);
      await drain();

      const op = operationSchema.parse(
        await (await call(`/operations/${body.operation.id}`)).json(),
      );
      expect(op.status).toBe("Succeeded");
      expect(postgres.deprovisioned.map((target) => target.dbName)).toEqual([
        database,
      ]);
      expect(await registryRow(ID, true)).toHaveLength(0);
      expect(await registryRow(ID, false)).toHaveLength(0);
      expect(await listIds("data", true)).not.toContain(ID);
    });

    test("the purge is in the group's activity", async () => {
      const response = await call(
        `/resourceGroups/data/activity?resourceId=${encodeURIComponent(ID)}`,
      );
      expect(response.status).toBe(200);
      const actions = activityPageSchema
        .parse(await response.json())
        .value.map((entry) => entry.action);
      expect(actions[0]).toBe("Deniz.Data/postgresDatabases/purge");
      expect(actions).toContain("Deniz.Data/postgresDatabases/delete");
    });
  });

  describe("locks on data resources", () => {
    const GROUP = "/resourceGroups/data-locks";

    async function lock(scope: string, level: "CanNotDelete" | "ReadOnly") {
      const response = await call(`${scope}/locks/${level}`, {
        method: "PUT",
        body: {},
      });
      expect(response.status).toBe(201);
    }
    async function unlock(scope: string, level: "CanNotDelete" | "ReadOnly") {
      const response = await call(`${scope}/locks/${level}`, {
        method: "DELETE",
      });
      expect(response.status).toBe(204);
    }

    test("CanNotDelete on the database refuses its delete", async () => {
      const id = dataId("data-locks", PG, "kept");
      await createDatabase(id);
      await lock(id, "CanNotDelete");
      try {
        await expectError(
          await call(`${id}?confirm=kept`, { method: "DELETE" }),
          409,
          "RESOURCE_LOCKED",
        );
      } finally {
        await unlock(id, "CanNotDelete");
      }
    });

    test("a CanNotDelete group lock refuses purge but allows recover", async () => {
      const id = dataId("data-locks", PG, "lk-cnd");
      await createDatabase(id);
      await softDelete(id, "lk-cnd");
      await lock(GROUP, "CanNotDelete");
      try {
        await expectError(
          await call(`${id}/purge?confirm=lk-cnd`, { method: "POST" }),
          409,
          "RESOURCE_LOCKED",
        );
        expect(pending).toHaveLength(0);
        const recovered = await call(`${id}/recover`, { method: "POST" });
        expect(recovered.status).toBe(200);
      } finally {
        await unlock(GROUP, "CanNotDelete");
      }
    });

    test("a ReadOnly group lock refuses both recover and purge", async () => {
      const id = dataId("data-locks", PG, "lk-ro");
      await createDatabase(id);
      await softDelete(id, "lk-ro");
      await lock(GROUP, "ReadOnly");
      try {
        await expectError(
          await call(`${id}/recover`, { method: "POST" }),
          409,
          "RESOURCE_LOCKED",
        );
        await expectError(
          await call(`${id}/purge?confirm=lk-ro`, { method: "POST" }),
          409,
          "RESOURCE_LOCKED",
        );
        expect(pending).toHaveLength(0);
      } finally {
        await unlock(GROUP, "ReadOnly");
      }
      expect(await listIds("data-locks", true)).toContain(id);
    });
  });

  describe("what-if over data resources", () => {
    test("plans a create as async, a tag change as sync, and a delete as needing confirmation", async () => {
      const existing = dataId("data", PG, "orders");
      const fresh = dataId("data", PG, "planned");
      const ledger = dataId("data", PG, "ledger");
      const response = await call("/resourceGroups/data/whatIf", {
        method: "POST",
        body: {
          resources: [
            { id: fresh, properties: {} },
            { id: ledger, tags: { stage: "planned" } },
            { id: existing, operation: "delete" },
          ],
        },
      });
      expect(response.status).toBe(200);
      const result = whatIfResultSchema.parse(await response.json());
      const byId = new Map(
        result.changes.map((change) => [change.resourceId, change]),
      );
      expect(byId.get(fresh)?.change).toBe("create");
      expect(byId.get(fresh)?.execution).toBe("async");
      expect(byId.get(ledger)?.change).toBe("modify");
      expect(byId.get(ledger)?.execution).toBe("sync");
      expect(byId.get(existing)?.change).toBe("delete");
      expect(byId.get(existing)?.confirmationRequired).toBe(true);
      expect(byId.get(fresh)?.blockedBy).toBeNull();
      await expectError(await call(fresh), 404, "RESOURCE_NOT_FOUND");
      expect(pending).toHaveLength(0);
    });
  });
});
