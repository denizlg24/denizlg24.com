import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type GroupsManifest,
  groupsManifestSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createDb, type Database } from "../db";
import { rmReferences, rmResourceGroups, rmResources } from "../db/schema";
import {
  applyChangeSet,
  countChanges,
  diffRegistry,
  type LegacySnapshot,
  type LegacyTarget,
  planDesiredRegistry,
  planRollback,
  readExistingRegistry,
  rollbackBackfill,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * every registry table is truncated between tests.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const IDS = {
  acmeProject: "7a2d0c11-0000-4000-8000-000000000001",
  bravoProject: "7a2d0c11-0000-4000-8000-000000000002",
  acmeWeb: "7a2d0c11-0000-4000-8000-000000000011",
  bravoWeb: "7a2d0c11-0000-4000-8000-000000000012",
  acmeDomain: "7a2d0c11-0000-4000-8000-000000000021",
  acmeDb: "7a2d0c11-0000-4000-8000-000000000031",
};

function target(id: string, name: string, projectId: string): LegacyTarget {
  return {
    id,
    projectId,
    name,
    repoOwner: "denizlg24",
    repoName: name,
    productionBranch: "main",
    rootDirectory: null,
    framework: null,
    builder: "dockerfile",
    runtime: null,
    runtimeVersion: null,
    healthPath: "/",
    healthTimeoutMs: 90_000,
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: "1",
    autoDeploy: true,
    previewDeploys: false,
    pausedAt: null,
  };
}

function fullSnapshot(): LegacySnapshot {
  return {
    projects: [
      { id: IDS.acmeProject, slug: "acme" },
      { id: IDS.bravoProject, slug: "bravo" },
    ],
    targets: [
      target(IDS.acmeWeb, "acme-web", IDS.acmeProject),
      target(IDS.bravoWeb, "bravo-web", IDS.bravoProject),
    ],
    domains: [
      {
        id: IDS.acmeDomain,
        targetId: IDS.acmeWeb,
        hostname: "acme.example.com",
        mode: "zone_record",
        origin: "generated",
        isPrimary: true,
        redirectTo: null,
        status: "active",
      },
    ],
    resources: [
      {
        id: IDS.acmeDb,
        kind: "postgres",
        name: "acme",
        namespaceId: null,
        dbName: "proj_acme",
        username: "acme_user",
        bucket: null,
        meiliApiKeyUid: null,
      },
    ],
    connections: [
      {
        resourceId: IDS.acmeDb,
        projectId: IDS.acmeProject,
        scopes: "both",
        environmentId: null,
        envPrefix: "DATABASE",
      },
    ],
    deploymentCount: 3,
  };
}

function manifest(
  groups: Record<string, unknown>,
  expected: GroupsManifest["expected"],
) {
  return groupsManifestSchema.parse({ version: 1, expected, groups });
}

const FULL_MANIFEST = manifest(
  {
    acme: {
      sites: ["acme-web"],
      resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
    },
    bravo: { sites: ["bravo-web"] },
  },
  {
    projects: 2,
    databaseOnlyProjects: 0,
    targets: 2,
    pausedTargets: 0,
    resources: 1,
    activeDomains: 1,
  },
);

async function backfill(
  db: Database,
  snapshot: LegacySnapshot,
  groups: GroupsManifest,
) {
  const plan = planDesiredRegistry(snapshot, groups);
  expect(plan.report.problems).toEqual([]);
  const existing = await readExistingRegistry(db);
  const changes = diffRegistry(plan.desired, existing);
  expect(changes.conflicts).toEqual([]);
  await applyChangeSet(db, changes, existing);
  return plan;
}

async function rowCounts(db: Database) {
  const [groups, resources, references] = await Promise.all([
    db
      .select({ id: rmResourceGroups.id })
      .from(rmResourceGroups)
      .where(sql`${rmResourceGroups.deletedAt} is null`),
    db
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(sql`${rmResources.deletedAt} is null`),
    db.select({ id: rmReferences.id }).from(rmReferences),
  ]);
  return {
    groups: groups.length,
    resources: resources.length,
    references: references.length,
  };
}

describeDb("platform backfill against Postgres", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  beforeEach(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${rmReferences}, ${rmResources}, ${rmResourceGroups} CASCADE`,
    );
  });

  test("applying the plan to an empty registry writes every group, resource and reference", async () => {
    await backfill(db, fullSnapshot(), FULL_MANIFEST);
    const registry = await readExistingRegistry(db);
    expect(registry.groups.map((group) => group.name).sort()).toEqual([
      "acme",
      "bravo",
    ]);
    expect(registry.resources.map((resource) => resource.name).sort()).toEqual(
      ["acme-db", "acme-web", "acme.example.com", "bravo-web"].sort(),
    );
    expect(registry.references).toHaveLength(1);
  });

  test("marks every row it writes as created by the backfill", async () => {
    await backfill(db, fullSnapshot(), FULL_MANIFEST);
    const registry = await readExistingRegistry(db);
    expect(new Set(registry.groups.map((group) => group.createdBy))).toEqual(
      new Set(["backfill"]),
    );
    expect(
      new Set(registry.resources.map((resource) => resource.createdBy)),
    ).toEqual(new Set(["backfill"]));
    expect(
      new Set(registry.references.map((reference) => reference.createdBy)),
    ).toEqual(new Set(["backfill"]));
  });

  test("a second run over unchanged inputs plans zero changes", async () => {
    const plan = await backfill(db, fullSnapshot(), FULL_MANIFEST);
    const again = diffRegistry(plan.desired, await readExistingRegistry(db));
    expect(countChanges(again)).toBe(0);
  });

  test("a rerun drops a stale connection and keeps a setting reference beside it", async () => {
    await backfill(db, fullSnapshot(), FULL_MANIFEST);
    const [edge] = await db.select().from(rmReferences);
    if (edge === undefined) throw new Error("no connection reference");
    await db.insert(rmReferences).values({
      fromResourceId: edge.fromResourceId,
      toResourceId: edge.toResourceId,
      kind: "setting",
      createdBy: "backfill",
    });

    const disconnected = { ...fullSnapshot(), connections: [] };
    const plan = await backfill(db, disconnected, FULL_MANIFEST);
    const left = await db.select().from(rmReferences);
    expect(left.map(({ kind }) => kind)).toEqual(["setting"]);
    expect(
      countChanges(diffRegistry(plan.desired, await readExistingRegistry(db))),
    ).toBe(0);
  });

  test("a vanished target is soft-deleted with its domain and references, and a rerun is clean", async () => {
    await backfill(db, fullSnapshot(), FULL_MANIFEST);
    const [site] = await db
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(eq(rmResources.backingId, IDS.acmeWeb));
    const [domainRow] = await db
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(eq(rmResources.backingId, IDS.acmeDomain));
    expect(site).toBeDefined();
    expect(domainRow).toBeDefined();

    const shrunk = fullSnapshot();
    shrunk.projects = shrunk.projects.filter((p) => p.id !== IDS.acmeProject);
    shrunk.targets = shrunk.targets.filter((t) => t.id !== IDS.acmeWeb);
    shrunk.domains = [];
    shrunk.connections = [];
    const shrunkManifest = manifest(
      {
        acme: {
          resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
        },
        bravo: { sites: ["bravo-web"] },
      },
      {
        projects: 1,
        databaseOnlyProjects: 0,
        targets: 1,
        pausedTargets: 0,
        resources: 1,
        activeDomains: 0,
      },
    );
    const plan = await backfill(db, shrunk, shrunkManifest);

    const retired = await db
      .select({ id: rmResources.id, deletedAt: rmResources.deletedAt })
      .from(rmResources)
      .where(
        sql`${rmResources.id} in (${site?.id ?? null}, ${domainRow?.id ?? null})`,
      );
    expect(retired).toHaveLength(2);
    for (const row of retired) expect(row.deletedAt).not.toBeNull();

    const edges = await db
      .select({ id: rmReferences.id })
      .from(rmReferences)
      .where(eq(rmReferences.fromResourceId, site?.id ?? ""));
    expect(edges).toEqual([]);

    expect(
      countChanges(diffRegistry(plan.desired, await readExistingRegistry(db))),
    ).toBe(0);
  });

  describe("rollback", () => {
    async function seedMixedRegistry() {
      await backfill(db, fullSnapshot(), FULL_MANIFEST);
      const [acme] = await db
        .select({ id: rmResourceGroups.id })
        .from(rmResourceGroups)
        .where(eq(rmResourceGroups.name, "acme"));
      if (!acme) throw new Error("fixture: acme group missing");
      await db.insert(rmResources).values({
        groupId: acme.id,
        type: "Deniz.Data/redisCaches",
        name: "hand-cache",
        properties: { server: "shared", keyPrefix: null, username: null },
        createdBy: "portal",
        lastModifiedBy: "portal",
      });
      await db.insert(rmResourceGroups).values({
        name: "manual",
        createdBy: "portal",
        lastModifiedBy: "portal",
      });
      await db
        .update(rmResources)
        .set({ lastModifiedBy: "portal" })
        .where(eq(rmResources.backingId, IDS.acmeWeb));
    }

    test("planRollback counts only backfill-created rows and keeps a group someone else still uses", async () => {
      await seedMixedRegistry();
      expect(await planRollback(db)).toEqual({
        references: 1,
        resources: 4,
        groups: 1,
        editedSince: 1,
      });
    });

    test("planRollback deletes nothing", async () => {
      await seedMixedRegistry();
      const before = await rowCounts(db);
      await planRollback(db);
      expect(await rowCounts(db)).toEqual(before);
    });

    test("rollbackBackfill removes backfill rows and keeps others' rows and their groups", async () => {
      await seedMixedRegistry();
      await rollbackBackfill(db);
      const groups = await db
        .select({ name: rmResourceGroups.name })
        .from(rmResourceGroups)
        .where(sql`${rmResourceGroups.deletedAt} is null`);
      expect(groups.map((group) => group.name).sort()).toEqual([
        "acme",
        "manual",
      ]);
      const resources = await db
        .select({ name: rmResources.name, createdBy: rmResources.createdBy })
        .from(rmResources)
        .where(sql`${rmResources.deletedAt} is null`);
      expect(resources).toEqual([{ name: "hand-cache", createdBy: "portal" }]);
      expect((await rowCounts(db)).references).toBe(0);
    });

    test("rollbackBackfill reports the counts planRollback predicted", async () => {
      await seedMixedRegistry();
      const predicted = await planRollback(db);
      expect(await rollbackBackfill(db)).toEqual(predicted);
    });

    test("a group with only backfill resources is deleted by rollback", async () => {
      await backfill(db, fullSnapshot(), FULL_MANIFEST);
      await rollbackBackfill(db);
      expect(await rowCounts(db)).toEqual({
        groups: 0,
        resources: 0,
        references: 0,
      });
    });
  });
});
