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
  users,
} from "@repo/cloud-core";
import {
  applyChangeSet,
  createDataProvider,
  createProviderRegistry,
  diffRegistry,
  planDesiredRegistry,
  readExistingRegistry,
  readLegacySnapshot,
  type Scheduler,
} from "@repo/cloud-core/platform";
import type { DbType } from "@repo/schemas/cloud";
import {
  formatResourceId,
  groupsManifestSchema,
  postgresDatabaseSchema,
} from "@repo/schemas/platform";
import { and, eq, isNull, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry and legacy resource tables are truncated.
 *
 * The phase-1 backfill is re-run over the live legacy tables after a Data
 * resource created through the provider has been soft-deleted; it must not
 * resurrect the database as a second registry row.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;

const GROUP = "bf";
const NAME = "warehouse";
const PG = "Deniz.Data/postgresDatabases";
const ID = formatResourceId({ group: GROUP, type: PG, names: [NAME] });

class FakeProvisioner implements Provisioner {
  constructor(readonly type: DbType) {}
  async provision(): Promise<void> {}
  async deprovision(): Promise<void> {}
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

describeDb("phase-1 backfill over a soft-deleted Data resource", () => {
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
          registry: createProvisionerRegistry([
            new FakeProvisioner("postgres"),
            new FakeProvisioner("mongodb"),
            new FakeProvisioner("redis"),
          ]),
          encryptionSecret: "data-backfill-test-encryption-secret",
          search: {
            async createKey() {
              throw new Error("unexpected search key");
            },
            async deleteKey() {
              throw new Error("unexpected search key");
            },
          },
        }),
      ]),
      schedule,
    }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "data-backfill-preview-share-secret-32-bytes",
    }),
  });

  let superCookie = "";
  let database = "";

  async function call(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = { cookie: superCookie };
    if (body !== undefined) headers["content-type"] = "application/json";
    return await app.request(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function rowsFor(name: string) {
    return await db
      .select({ id: rmResources.id, deletedAt: rmResources.deletedAt })
      .from(rmResources)
      .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
      .where(
        and(
          eq(rmResourceGroups.name, GROUP),
          isNull(rmResourceGroups.deletedAt),
          eq(rmResources.type, PG),
          eq(rmResources.name, name),
        ),
      );
  }

  /** The phase-1 run: snapshot, plan against a manifest that claims every legacy row, diff, apply. */
  async function rerunBackfill() {
    const snapshot = await readLegacySnapshot(db);
    const claims = snapshot.resources.map((resource) => ({
      kind: resource.kind,
      name: resource.name,
      as: resource.dbName === database ? NAME : undefined,
    }));
    const manifest = groupsManifestSchema.parse({
      version: 1,
      expected: {
        projects: snapshot.projects.length,
        databaseOnlyProjects: 0,
        targets: snapshot.targets.length,
        pausedTargets: 0,
        resources: snapshot.resources.length,
        activeDomains: snapshot.domains.length,
      },
      groups: { [GROUP]: { resources: claims } },
    });
    const plan = planDesiredRegistry(snapshot, manifest);
    expect(plan.report.problems).toEqual([]);
    const existing = await readExistingRegistry(db);
    const changes = diffRegistry(plan.desired, existing);
    if (changes.conflicts.length === 0) {
      await applyChangeSet(db, changes, existing);
    }
    return { snapshot, changes };
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${resourceConnections}, ${resources}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );

    const id = crypto.randomUUID();
    const username = "backfill-owner";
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
    superCookie = cookieHeader(signIn.headers);

    expect((await call(`/resourceGroups/${GROUP}`, "PUT", {})).status).toBe(
      201,
    );
    expect((await call(ID, "PUT", {})).status).toBe(202);
    await drain();
    const response = await call(ID);
    expect(response.status).toBe(200);
    database = postgresDatabaseSchema.parse(await response.json()).properties
      .database;
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("a re-run while the database is live leaves exactly one live row", async () => {
    await rerunBackfill();
    const rows = await rowsFor(NAME);
    expect(rows.filter((row) => row.deletedAt === null)).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  test("a re-run after soft delete creates no second row for the database", async () => {
    expect((await call(`${ID}?confirm=${NAME}`, "DELETE")).status).toBe(204);
    const { changes } = await rerunBackfill();
    expect(
      changes.createResources.filter((resource) => resource.name === NAME),
    ).toEqual([]);
    const rows = await rowsFor(NAME);
    expect(rows.filter((row) => row.deletedAt === null)).toHaveLength(0);
    expect(rows).toHaveLength(1);
  });

  test("after that re-run, recover brings back the one row", async () => {
    const response = await call(`${ID}/recover`, "POST");
    expect(response.status).toBe(200);
    const rows = await rowsFor(NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.deletedAt).toBeNull();
  });
});
