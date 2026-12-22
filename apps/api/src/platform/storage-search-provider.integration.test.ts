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
  type RateLimitDecision,
  type SearchKeyClient,
} from "@repo/cloud-core";
import {
  projects,
  resourceConnections,
  resources,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  createProviderRegistry,
  createSearchProvider,
  createStorageProvider,
  type Scheduler,
} from "@repo/cloud-core/platform";
import type { DbType } from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  bucketSchema,
  formatResourceId,
  meiliIndexSchema,
  operationSchema,
  platformErrorResponseSchema,
  type ResourceType,
  resourceSchema,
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
 * the auth, registry, project and legacy resource tables are truncated.
 *
 * The registry holds only the storage and search providers, the shape of a
 * host with no deploy agent: Deniz.Web types must then answer
 * PROVIDER_NOT_REGISTERED while buckets and indexes still work. The search
 * daemon is a fake key client and the engines are fake provisioners; the
 * scheduler is manual so an accepted operation runs only when drained.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const GROUP = "store";

const BUCKET: ResourceType = "Deniz.Storage/buckets";
const INDEX: ResourceType = "Deniz.Search/meiliIndexes";
const SOURCE: ResourceType = "Deniz.Search/meiliIndexes/sources";

function bucketId(name: string): string {
  return formatResourceId({ group: GROUP, type: BUCKET, names: [name] });
}
function indexId(name: string): string {
  return formatResourceId({ group: GROUP, type: INDEX, names: [name] });
}

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];
type DeprovisionTarget = Parameters<Provisioner["deprovision"]>[0];

class RefusingProvisioner implements Provisioner {
  readonly calls: (ProvisionTarget | DeprovisionTarget)[] = [];

  constructor(readonly type: DbType) {}

  async provision(target: ProvisionTarget): Promise<void> {
    this.calls.push(target);
    throw new Error(`a bucket or index provisioned a ${this.type} database`);
  }

  async deprovision(target: DeprovisionTarget): Promise<void> {
    this.calls.push(target);
    throw new Error(`a bucket or index deprovisioned a ${this.type} database`);
  }
}

interface CreatedKey {
  uid: string;
  description: string;
  actions: string[];
  indexes: string[];
}

class FakeSearch implements SearchKeyClient {
  readonly created: CreatedKey[] = [];
  readonly deleted: string[] = [];

  async createKey(input: {
    description: string;
    actions: string[];
    indexes: string[];
    expiresAt: null;
  }): Promise<{ key: string; uid: string }> {
    const uid = crypto.randomUUID();
    this.created.push({
      uid,
      description: input.description,
      actions: input.actions,
      indexes: input.indexes,
    });
    return { key: `search-key-${uid}`, uid };
  }

  async deleteKey(uid: string): Promise<unknown> {
    this.deleted.push(uid);
    return {};
  }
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

const resourcePageSchema = z.object({
  value: z.array(resourceSchema),
  nextCursor: z.string().nullable(),
});

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

describeDb(
  "Deniz.Storage and Deniz.Search providers through /platform/v1",
  () => {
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

    const engines = [
      new RefusingProvisioner("postgres"),
      new RefusingProvisioner("mongodb"),
      new RefusingProvisioner("redis"),
    ];
    const search = new FakeSearch();
    const deps = {
      registry: createProvisionerRegistry(engines),
      encryptionSecret: "storage-search-test-encryption-secret",
      search,
    };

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
          createStorageProvider(deps),
          createSearchProvider(deps),
        ]),
        schedule,
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "storage-search-preview-share-secret-32-bytes",
      }),
    });

    let superCookie = "";
    let ownerId = "";
    const projectIds = new Map<string, string>();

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

    async function seedProject(slug: string): Promise<void> {
      const [project] = await db
        .insert(projects)
        .values({ name: slug, slug, ownerId })
        .returning({ id: projects.id });
      if (project === undefined) throw new Error(`no project ${slug}`);
      projectIds.set(slug, project.id);
    }

    function projectId(slug: string): string {
      const id = projectIds.get(slug);
      if (id === undefined) throw new Error(`no seeded project ${slug}`);
      return id;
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
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith(`${status} `);
      const body = platformErrorResponseSchema.parse(JSON.parse(text));
      if (code !== undefined) expect(body.error.code).toBe(code);
      expect(body.error.message.length).toBeGreaterThan(0);
    }

    async function operationStatus(id: string) {
      const response = await call(`/operations/${id}`);
      expect(response.status).toBe(200);
      return operationSchema.parse(await response.json());
    }

    /** Live legacy rows of a kind addressed by a project slug. */
    async function liveLegacy(kind: "s3" | "meilisearch", projectSlug: string) {
      const rows = await db
        .select({
          id: resources.id,
          bucket: resources.bucket,
          meiliApiKeyUid: resources.meiliApiKeyUid,
          namespaceId: resources.namespaceId,
          name: resources.name,
        })
        .from(resources)
        .where(and(eq(resources.kind, kind), isNull(resources.deletedAt)));
      const id = projectIds.get(projectSlug);
      return rows.filter(
        (row) =>
          row.namespaceId === id ||
          row.bucket === projectSlug ||
          row.name === projectSlug,
      );
    }

    async function connectionsOf(resourceId: string) {
      return await db
        .select({
          id: resourceConnections.id,
          projectId: resourceConnections.projectId,
        })
        .from(resourceConnections)
        .where(eq(resourceConnections.resourceId, resourceId));
    }

    async function registryRows(type: ResourceType, name: string) {
      return await db
        .select({ id: rmResources.id, deletedAt: rmResources.deletedAt })
        .from(rmResources)
        .where(and(eq(rmResources.type, type), eq(rmResources.name, name)));
    }

    async function listIds(deleted: boolean): Promise<string[]> {
      const response = await call(
        `/resourceGroups/${GROUP}/resources${deleted ? "?deleted=true" : ""}`,
      );
      expect(response.status).toBe(200);
      return resourcePageSchema
        .parse(await response.json())
        .value.map((resource) => resource.id);
    }

    /** Plants a `connection` edge from a site row to the given registry row. */
    async function referenceFromSite(
      toRowId: string,
      siteName: string,
    ): Promise<() => Promise<void>> {
      const [group] = await db
        .select({ id: rmResourceGroups.id })
        .from(rmResourceGroups)
        .where(
          and(
            eq(rmResourceGroups.name, GROUP),
            isNull(rmResourceGroups.deletedAt),
          ),
        );
      if (group === undefined) throw new Error("no group");
      const [site] = await db
        .insert(rmResources)
        .values({
          groupId: group.id,
          type: "Deniz.Web/sites",
          name: siteName,
          createdBy: "portal",
          lastModifiedBy: "portal",
        })
        .returning({ id: rmResources.id });
      if (site === undefined) throw new Error("no site row");
      await db.insert(rmReferences).values({
        fromResourceId: site.id,
        toResourceId: toRowId,
        kind: "connection",
        envPrefix: "S3",
      });
      return async () => {
        await db.delete(rmResources).where(eq(rmResources.id, site.id));
      };
    }

    async function disconnectAll(resourceId: string): Promise<void> {
      await db
        .delete(resourceConnections)
        .where(eq(resourceConnections.resourceId, resourceId));
    }

    beforeAll(async () => {
      const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
      if (!name.endsWith("_test"))
        throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
      await db.execute(
        sql`TRUNCATE TABLE ${resourceConnections}, ${resources}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
      );
      const owner = await seedOwner("store-owner");
      superCookie = owner.cookie;
      ownerId = owner.id;
      for (const slug of [
        "bkt-alpha",
        "bkt-legacy",
        "bkt-del",
        "idx-alpha",
        "idx-legacy",
        "idx-del",
      ]) {
        await seedProject(slug);
      }
      const response = await call(`/resourceGroups/${GROUP}`, {
        method: "PUT",
        body: {},
      });
      expect([200, 201]).toContain(response.status);
    });

    afterAll(async () => {
      pending.length = 0;
      await db.$client.end({ timeout: 5 });
    });

    describe("registration without a deploy agent", () => {
      test("a Deniz.Web site is 400 PROVIDER_NOT_REGISTERED", async () => {
        await expectError(
          await call(
            formatResourceId({
              group: GROUP,
              type: "Deniz.Web/sites",
              names: ["orphan-web"],
            }),
            {
              method: "PUT",
              body: {
                properties: {
                  projectSlug: "bkt-alpha",
                  repository: { owner: "denizlg24", name: "orphan" },
                },
              },
            },
          ),
          400,
          "PROVIDER_NOT_REGISTERED",
        );
      });

      test("a Deniz.Web domain and settings document are 400 PROVIDER_NOT_REGISTERED", async () => {
        await expectError(
          await call(
            formatResourceId({
              group: GROUP,
              type: "Deniz.Web/sites/domains",
              names: ["orphan-web", "orphan.denizlg24.com"],
            }),
            {
              method: "PUT",
              body: { properties: { hostname: "orphan.denizlg24.com" } },
            },
          ),
          400,
          "PROVIDER_NOT_REGISTERED",
        );
        await expectError(
          await call(
            formatResourceId({
              group: GROUP,
              type: "Deniz.Web/sites/settings",
              names: ["orphan-web", "default"],
            }),
            { method: "PUT", body: { properties: { values: {} } } },
          ),
          400,
          "PROVIDER_NOT_REGISTERED",
        );
      });
    });

    describe("buckets: create", () => {
      const NAME = "alpha-bucket";

      test("PUT finishes inline with 201 and reports the bucket", async () => {
        const response = await call(bucketId(NAME), {
          method: "PUT",
          body: { properties: { bucket: "bkt-alpha" } },
        });
        const text = await response.text();
        expect(`${response.status} ${text}`).toStartWith("201 ");
        expect(pending).toHaveLength(0);
        const bucket = bucketSchema.parse(JSON.parse(text));
        expect(bucket.properties.bucket).toBe("bkt-alpha");
        expect(bucket.provisioningState).toBe("Succeeded");
      });

      test("provisions exactly one S3 resource for the project, connected to it", async () => {
        const legacy = await liveLegacy("s3", "bkt-alpha");
        expect(legacy).toHaveLength(1);
        const row = legacy[0];
        if (row === undefined) throw new Error("no s3 row");
        expect(row.bucket).toBe("bkt-alpha");
        expect(
          (await connectionsOf(row.id)).map(
            (connection) => connection.projectId,
          ),
        ).toEqual([projectId("bkt-alpha")]);
      });

      test("touches no database engine or search key", () => {
        for (const engine of engines) expect(engine.calls).toHaveLength(0);
        expect(search.created).toHaveLength(0);
      });

      test("a bucket naming no project is 404 PROJECT_NOT_FOUND and creates nothing", async () => {
        await expectError(
          await call(bucketId("ghost-bucket"), {
            method: "PUT",
            body: { properties: { bucket: "no-such-project" } },
          }),
          404,
          "PROJECT_NOT_FOUND",
        );
        await expectError(
          await call(bucketId("ghost-bucket")),
          404,
          "RESOURCE_NOT_FOUND",
        );
      });

      test("an existing legacy S3 resource for the project is 409 PHYSICAL_NAME_TAKEN", async () => {
        const [legacy] = await db
          .insert(resources)
          .values({
            kind: "s3",
            name: "bkt-legacy",
            bucket: "bkt-legacy",
            namespaceId: projectId("bkt-legacy"),
          })
          .returning({ id: resources.id });
        if (legacy === undefined) throw new Error("no legacy row");
        await db.insert(resourceConnections).values({
          resourceId: legacy.id,
          projectId: projectId("bkt-legacy"),
        });
        await expectError(
          await call(bucketId("legacy-bucket"), {
            method: "PUT",
            body: { properties: { bucket: "bkt-legacy" } },
          }),
          409,
          "PHYSICAL_NAME_TAKEN",
        );
        expect(await liveLegacy("s3", "bkt-legacy")).toHaveLength(1);
        await expectError(
          await call(bucketId("legacy-bucket")),
          404,
          "RESOURCE_NOT_FOUND",
        );
      });

      test("a second bucket for a project that already has one is 409 PHYSICAL_NAME_TAKEN", async () => {
        await expectError(
          await call(bucketId("alpha-again"), {
            method: "PUT",
            body: { properties: { bucket: "bkt-alpha" } },
          }),
          409,
          "PHYSICAL_NAME_TAKEN",
        );
        expect(await liveLegacy("s3", "bkt-alpha")).toHaveLength(1);
      });

      test("a missing bucket property is 400 INVALID_PROPERTIES", async () => {
        await expectError(
          await call(bucketId("no-bucket"), {
            method: "PUT",
            body: { properties: {} },
          }),
          400,
          "INVALID_PROPERTIES",
        );
      });

      test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
        await expectError(
          await call(bucketId("odd-bucket"), {
            method: "PUT",
            body: { properties: { bucket: "bkt-del", region: "eu-west-1" } },
          }),
          400,
          "UNKNOWN_PROPERTY",
        );
        expect(await liveLegacy("s3", "bkt-del")).toHaveLength(0);
      });
    });

    describe("buckets: update", () => {
      const NAME = "alpha-bucket";

      async function readBucket() {
        const response = await call(bucketId(NAME));
        expect(response.status).toBe(200);
        return bucketSchema.parse(await response.json());
      }

      test("a tags-only PUT finishes inline with 200 and replaces the tags", async () => {
        const response = await call(bucketId(NAME), {
          method: "PUT",
          body: { tags: { tier: "hot" } },
        });
        expect(response.status).toBe(200);
        expect(pending).toHaveLength(0);
        expect((await readBucket()).tags).toEqual({ tier: "hot" });
      });

      test("sending bucket at its current value is accepted", async () => {
        const response = await call(bucketId(NAME), {
          method: "PUT",
          body: { properties: { bucket: "bkt-alpha" }, tags: { tier: "warm" } },
        });
        expect(response.status).toBe(200);
        expect((await readBucket()).tags).toEqual({ tier: "warm" });
      });

      test("changing bucket is 400 IMMUTABLE_PROPERTY and changes nothing", async () => {
        const before = await readBucket();
        await expectError(
          await call(bucketId(NAME), {
            method: "PUT",
            body: { properties: { bucket: "bkt-del" } },
          }),
          400,
          "IMMUTABLE_PROPERTY",
        );
        const after = await readBucket();
        expect(after.etag).toBe(before.etag);
        expect(after.properties.bucket).toBe("bkt-alpha");
        expect(await liveLegacy("s3", "bkt-del")).toHaveLength(0);
      });
    });

    describe("buckets: delete", () => {
      const NAME = "del-bucket";
      let legacyId = "";
      let rowId = "";

      beforeAll(async () => {
        const response = await call(bucketId(NAME), {
          method: "PUT",
          body: { properties: { bucket: "bkt-del" } },
        });
        expect(response.status).toBe(201);
        legacyId = (await liveLegacy("s3", "bkt-del"))[0]?.id ?? "";
        rowId = (await registryRows(BUCKET, NAME))[0]?.id ?? "";
      });

      test("a fresh bucket is connected to its project, so DELETE is 409 RESOURCE_CONNECTED", async () => {
        expect(legacyId.length).toBeGreaterThan(0);
        await expectError(
          await call(bucketId(NAME), { method: "DELETE" }),
          409,
          "RESOURCE_CONNECTED",
        );
        expect((await call(bucketId(NAME))).status).toBe(200);
        expect(await liveLegacy("s3", "bkt-del")).toHaveLength(1);
      });

      test("a bucket something references is 409 RESOURCE_REFERENCED", async () => {
        await disconnectAll(legacyId);
        const cleanup = await referenceFromSite(rowId, "bucket-consumer");
        try {
          await expectError(
            await call(bucketId(NAME), { method: "DELETE" }),
            409,
            "RESOURCE_REFERENCED",
          );
          expect((await call(bucketId(NAME))).status).toBe(200);
          expect(await liveLegacy("s3", "bkt-del")).toHaveLength(1);
        } finally {
          await cleanup();
        }
      });

      test("once disconnected and unreferenced, DELETE needs no confirmation and finishes inline with 204", async () => {
        const response = await call(bucketId(NAME), { method: "DELETE" });
        expect(response.status).toBe(204);
        expect(pending).toHaveLength(0);
      });

      test("the legacy S3 resource row is dropped and the project is untouched", async () => {
        expect(await liveLegacy("s3", "bkt-del")).toHaveLength(0);
        const project = await db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.slug, "bkt-del"));
        expect(project).toHaveLength(1);
      });

      test("the bucket is gone outright: no live or soft-deleted registry row", async () => {
        await expectError(
          await call(bucketId(NAME)),
          404,
          "RESOURCE_NOT_FOUND",
        );
        expect(await registryRows(BUCKET, NAME)).toHaveLength(0);
        expect(await listIds(true)).not.toContain(bucketId(NAME));
      });

      test("recover and purge answer 404", async () => {
        expect(
          (await call(`${bucketId(NAME)}/recover`, { method: "POST" })).status,
        ).toBe(404);
        expect(
          (
            await call(`${bucketId(NAME)}/purge?confirm=${NAME}`, {
              method: "POST",
            })
          ).status,
        ).toBe(404);
      });

      test("deleting touched no database engine", () => {
        for (const engine of engines) expect(engine.calls).toHaveLength(0);
      });
    });

    describe("meili indexes: create", () => {
      const NAME = "alpha-search";

      test("PUT answers 202 with a Creating index and the operation succeeds", async () => {
        const response = await call(indexId(NAME), {
          method: "PUT",
          body: { properties: { indexPrefix: "idx-alpha" } },
        });
        const text = await response.text();
        expect(`${response.status} ${text}`).toStartWith("202 ");
        const accepted = acceptedWriteSchema.parse(JSON.parse(text));
        expect(accepted.resource?.provisioningState).toBe("Creating");
        expect(search.created).toHaveLength(0);

        await drain();
        const op = await operationStatus(accepted.operation.id);
        expect(`${op.status} ${JSON.stringify(op.error)}`).toBe(
          "Succeeded null",
        );
      });

      test("issues exactly one search key and reports its uid", async () => {
        expect(search.created).toHaveLength(1);
        const response = await call(indexId(NAME));
        expect(response.status).toBe(200);
        const index = meiliIndexSchema.parse(await response.json());
        expect(index.provisioningState).toBe("Succeeded");
        expect(index.properties.indexPrefix).toBe("idx-alpha");
        expect(index.properties.keyUid).toBe(search.created[0]?.uid ?? "");
      });

      test("the key is the project's meilisearch resource, connected to the project", async () => {
        const legacy = await liveLegacy("meilisearch", "idx-alpha");
        expect(legacy).toHaveLength(1);
        const row = legacy[0];
        if (row === undefined) throw new Error("no meilisearch row");
        expect(row.meiliApiKeyUid).toBe(search.created[0]?.uid ?? "");
        expect(
          (await connectionsOf(row.id)).map(
            (connection) => connection.projectId,
          ),
        ).toEqual([projectId("idx-alpha")]);
      });

      test("never puts the search key itself on the wire", async () => {
        const uid = search.created[0]?.uid ?? "";
        const text = await (await call(indexId(NAME))).text();
        expect(text).not.toContain(`search-key-${uid}`);
      });

      test("an indexPrefix naming no project is a 404 and issues no key", async () => {
        const before = search.created.length;
        await expectError(
          await call(indexId("ghost-search"), {
            method: "PUT",
            body: { properties: { indexPrefix: "no-such-project" } },
          }),
          404,
        );
        expect(pending).toHaveLength(0);
        expect(search.created).toHaveLength(before);
      });

      test("a keyUid on create is 400 READ_ONLY_PROPERTY", async () => {
        await expectError(
          await call(indexId("keyed-search"), {
            method: "PUT",
            body: { properties: { indexPrefix: "idx-del", keyUid: "mine" } },
          }),
          400,
          "READ_ONLY_PROPERTY",
        );
        expect(pending).toHaveLength(0);
      });

      test("a project that already has a search key is 409 PHYSICAL_NAME_TAKEN", async () => {
        const before = search.created.length;
        await expectError(
          await call(indexId("alpha-again"), {
            method: "PUT",
            body: { properties: { indexPrefix: "idx-alpha" } },
          }),
          409,
          "PHYSICAL_NAME_TAKEN",
        );
        expect(pending).toHaveLength(0);
        expect(search.created).toHaveLength(before);
      });

      test("a legacy search key held by the project is 409 PHYSICAL_NAME_TAKEN", async () => {
        const [legacy] = await db
          .insert(resources)
          .values({
            kind: "meilisearch",
            name: "idx-legacy",
            namespaceId: projectId("idx-legacy"),
            meiliApiKey: "legacy-key",
            meiliApiKeyUid: "legacy-uid",
          })
          .returning({ id: resources.id });
        if (legacy === undefined) throw new Error("no legacy row");
        await db.insert(resourceConnections).values({
          resourceId: legacy.id,
          projectId: projectId("idx-legacy"),
        });
        await expectError(
          await call(indexId("legacy-search"), {
            method: "PUT",
            body: { properties: { indexPrefix: "idx-legacy" } },
          }),
          409,
          "PHYSICAL_NAME_TAKEN",
        );
        expect(pending).toHaveLength(0);
      });

      test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
        await expectError(
          await call(indexId("odd-search"), {
            method: "PUT",
            body: { properties: { indexPrefix: "idx-del", primaryKey: "id" } },
          }),
          400,
          "UNKNOWN_PROPERTY",
        );
      });

      test("a missing indexPrefix is 400 INVALID_PROPERTIES", async () => {
        await expectError(
          await call(indexId("bare-search"), {
            method: "PUT",
            body: { properties: {} },
          }),
          400,
          "INVALID_PROPERTIES",
        );
      });
    });

    describe("meili indexes: update", () => {
      const NAME = "alpha-search";

      test("changing keyUid is 400 READ_ONLY_PROPERTY", async () => {
        await expectError(
          await call(indexId(NAME), {
            method: "PUT",
            body: { properties: { keyUid: "another-uid" } },
          }),
          400,
          "READ_ONLY_PROPERTY",
        );
      });

      test("sending keyUid at its current value is accepted", async () => {
        const current = meiliIndexSchema.parse(
          await (await call(indexId(NAME))).json(),
        );
        const response = await call(indexId(NAME), {
          method: "PUT",
          body: {
            properties: { keyUid: current.properties.keyUid },
            tags: { owner: "deniz" },
          },
        });
        expect(response.status).toBe(200);
      });
    });

    describe("meili indexes: delete", () => {
      const NAME = "del-search";
      let legacyId = "";
      let rowId = "";
      let uid = "";

      beforeAll(async () => {
        const response = await call(indexId(NAME), {
          method: "PUT",
          body: { properties: { indexPrefix: "idx-del" } },
        });
        expect(response.status).toBe(202);
        await drain();
        const row = (await liveLegacy("meilisearch", "idx-del"))[0];
        legacyId = row?.id ?? "";
        uid = row?.meiliApiKeyUid ?? "";
        rowId = (await registryRows(INDEX, NAME))[0]?.id ?? "";
      });

      test("an index still connected to its project is 409 RESOURCE_CONNECTED", async () => {
        expect(legacyId.length).toBeGreaterThan(0);
        await expectError(
          await call(`${indexId(NAME)}?confirm=${NAME}`, { method: "DELETE" }),
          409,
          "RESOURCE_CONNECTED",
        );
        expect(pending).toHaveLength(0);
        expect(search.deleted).toHaveLength(0);
      });

      test("an index something references is 409 RESOURCE_REFERENCED", async () => {
        await disconnectAll(legacyId);
        const cleanup = await referenceFromSite(rowId, "search-consumer");
        try {
          await expectError(
            await call(`${indexId(NAME)}?confirm=${NAME}`, {
              method: "DELETE",
            }),
            409,
            "RESOURCE_REFERENCED",
          );
          expect(pending).toHaveLength(0);
          expect(search.deleted).toHaveLength(0);
        } finally {
          await cleanup();
        }
      });

      test("DELETE without ?confirm is 400 CONFIRMATION_REQUIRED", async () => {
        await expectError(
          await call(indexId(NAME), { method: "DELETE" }),
          400,
          "CONFIRMATION_REQUIRED",
        );
      });

      test("DELETE with the wrong name is 400 CONFIRMATION_MISMATCH", async () => {
        await expectError(
          await call(`${indexId(NAME)}?confirm=alpha-search`, {
            method: "DELETE",
          }),
          400,
          "CONFIRMATION_MISMATCH",
        );
        expect(search.deleted).toHaveLength(0);
      });

      test("DELETE with the name answers 202 and revokes the key once the operation runs", async () => {
        const response = await call(`${indexId(NAME)}?confirm=${NAME}`, {
          method: "DELETE",
        });
        const text = await response.text();
        expect(`${response.status} ${text}`).toStartWith("202 ");
        const accepted = acceptedWriteSchema.parse(JSON.parse(text));
        expect(search.deleted).toHaveLength(0);
        await drain();
        const op = await operationStatus(accepted.operation.id);
        expect(`${op.status} ${JSON.stringify(op.error)}`).toBe(
          "Succeeded null",
        );
        expect(search.deleted).toEqual([uid]);
      });

      test("the legacy key row and the registry row are both gone", async () => {
        expect(await liveLegacy("meilisearch", "idx-del")).toHaveLength(0);
        await expectError(await call(indexId(NAME)), 404, "RESOURCE_NOT_FOUND");
        expect(await registryRows(INDEX, NAME)).toHaveLength(0);
        expect(await listIds(true)).not.toContain(indexId(NAME));
      });

      test("recover and purge answer 404", async () => {
        expect(
          (await call(`${indexId(NAME)}/recover`, { method: "POST" })).status,
        ).toBe(404);
        expect(
          (
            await call(`${indexId(NAME)}/purge?confirm=${NAME}`, {
              method: "POST",
            })
          ).status,
        ).toBe(404);
      });
    });

    describe("meili index sources are read-only", () => {
      const INDEX_NAME = "alpha-search";
      const id = formatResourceId({
        group: GROUP,
        type: SOURCE,
        names: [INDEX_NAME, "orders"],
      });

      beforeAll(async () => {
        const [parent] = await db
          .select({ id: rmResources.id, groupId: rmResources.groupId })
          .from(rmResources)
          .where(
            and(eq(rmResources.type, INDEX), eq(rmResources.name, INDEX_NAME)),
          );
        if (parent === undefined) throw new Error("no index row");
        await db.insert(rmResources).values({
          groupId: parent.groupId,
          parentId: parent.id,
          type: SOURCE,
          name: "orders",
          properties: {
            sourceType: "postgres",
            indexUid: "idx-alpha_orders",
            syncEnabled: true,
          },
          createdBy: "backfill",
          lastModifiedBy: "backfill",
        });
      });

      test("PUT of a new source is 400 WRITE_NOT_SUPPORTED", async () => {
        await expectError(
          await call(
            formatResourceId({
              group: GROUP,
              type: SOURCE,
              names: [INDEX_NAME, "never-written"],
            }),
            {
              method: "PUT",
              body: {
                properties: {
                  sourceType: "mongodb",
                  indexUid: "idx-alpha_events",
                  syncEnabled: true,
                },
              },
            },
          ),
          400,
          "WRITE_NOT_SUPPORTED",
        );
        expect(pending).toHaveLength(0);
      });

      test("PUT on an existing source is 400 WRITE_NOT_SUPPORTED", async () => {
        await expectError(
          await call(id, { method: "PUT", body: { tags: { a: "b" } } }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
      });

      test("PATCH on an existing source is 400 WRITE_NOT_SUPPORTED", async () => {
        const current = await call(id);
        expect(current.status).toBe(200);
        await expectError(
          await call(id, {
            method: "PATCH",
            body: { tags: { a: "b" } },
            headers: { "if-match": current.headers.get("etag") ?? 'W/"1"' },
          }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
      });

      test("DELETE on an existing source is 400 WRITE_NOT_SUPPORTED", async () => {
        await expectError(
          await call(`${id}?confirm=orders`, { method: "DELETE" }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
        expect((await call(id)).status).toBe(200);
      });
    });
  },
);
