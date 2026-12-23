import { describe, expect, test } from "bun:test";
import {
  type GroupsManifest,
  groupsManifestSchema,
  type ResourceType,
  resourcePropertySchemas,
} from "@repo/schemas/platform";

import {
  type ChangeSet,
  countChanges,
  type DesiredRegistry,
  type DesiredResource,
  diffRegistry,
  type ExistingRegistry,
  type ExistingResource,
  type LegacyConnection,
  type LegacyDomain,
  type LegacyProject,
  type LegacyResource,
  type LegacySnapshot,
  type LegacyTarget,
  planDesiredRegistry,
} from "./index";

const IDS = {
  acmeProject: "6f1c3b0e-0000-4000-8000-000000000001",
  otherProject: "6f1c3b0e-0000-4000-8000-000000000002",
  fudlProject: "6f1c3b0e-0000-4000-8000-000000000003",
  acmeWeb: "6f1c3b0e-0000-4000-8000-000000000011",
  orphanWeb: "6f1c3b0e-0000-4000-8000-000000000012",
  acmeDomain: "6f1c3b0e-0000-4000-8000-000000000021",
  acmeDb: "6f1c3b0e-0000-4000-8000-000000000031",
  orphanDb: "6f1c3b0e-0000-4000-8000-000000000032",
  fudlDb: "6f1c3b0e-0000-4000-8000-000000000033",
  goneTarget: "6f1c3b0e-0000-4000-8000-000000000099",
};

const EMPTY_REGISTRY: ExistingRegistry = {
  groups: [],
  resources: [],
  references: [],
};

function project(id: string, slug: string): LegacyProject {
  return { id, slug };
}

function target(
  overrides: Partial<LegacyTarget> & Pick<LegacyTarget, "id" | "name">,
): LegacyTarget {
  return {
    projectId: IDS.acmeProject,
    repoOwner: "denizlg24",
    repoName: "acme",
    productionBranch: "main",
    rootDirectory: null,
    framework: "nextjs",
    builder: "dockerfile",
    runtime: "node",
    runtimeVersion: null,
    healthPath: "/",
    healthTimeoutMs: 90_000,
    memoryReservationMb: 256,
    memoryLimitMb: 512,
    cpuLimit: "1",
    autoDeploy: true,
    previewDeploys: false,
    pausedAt: null,
    ...overrides,
  };
}

function domain(id: string, targetId: string, hostname: string): LegacyDomain {
  return {
    id,
    targetId,
    hostname,
    mode: "zone_record",
    origin: "generated",
    isPrimary: true,
    redirectTo: null,
    status: "active",
  };
}

function postgres(id: string, name: string): LegacyResource {
  return {
    id,
    kind: "postgres",
    name,
    namespaceId: null,
    dbName: `proj_${name.replaceAll("-", "_")}`,
    username: `${name.replaceAll("-", "_")}_user`,
    bucket: null,
    meiliApiKeyUid: null,
  };
}

function connection(resourceId: string, projectId: string): LegacyConnection {
  return {
    resourceId,
    projectId,
    scopes: "both",
    environmentId: null,
    envPrefix: "DATABASE",
  };
}

/** The inventory the spec counts against, computed from the snapshot by definition. */
function countsOf(snapshot: LegacySnapshot): GroupsManifest["expected"] {
  const withTargets = new Set(snapshot.targets.map((t) => t.projectId));
  return {
    projects: snapshot.projects.length,
    databaseOnlyProjects: snapshot.projects.filter(
      (p) => !withTargets.has(p.id),
    ).length,
    targets: snapshot.targets.length,
    pausedTargets: snapshot.targets.filter((t) => t.pausedAt !== null).length,
    resources: snapshot.resources.length,
    activeDomains: snapshot.domains.length,
  };
}

function manifestFor(
  snapshot: LegacySnapshot,
  groups: Record<string, unknown>,
  expected: Partial<GroupsManifest["expected"]> = {},
): GroupsManifest {
  return groupsManifestSchema.parse({
    version: 1,
    expected: { ...countsOf(snapshot), ...expected },
    groups,
  });
}

function baseSnapshot(): LegacySnapshot {
  return {
    projects: [project(IDS.acmeProject, "acme")],
    targets: [target({ id: IDS.acmeWeb, name: "acme-web" })],
    domains: [domain(IDS.acmeDomain, IDS.acmeWeb, "acme.example.com")],
    resources: [postgres(IDS.acmeDb, "acme")],
    connections: [connection(IDS.acmeDb, IDS.acmeProject)],
    deploymentCount: 7,
  };
}

const BASE_GROUPS = {
  acme: {
    tags: { product: "acme", stage: "prod" },
    sites: ["acme-web"],
    resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
  },
};

function basePlan() {
  const snapshot = baseSnapshot();
  return planDesiredRegistry(snapshot, manifestFor(snapshot, BASE_GROUPS));
}

/** Writes a desired registry the way the backfill would have, so a diff can be run against it. */
function materialize(desired: DesiredRegistry): ExistingRegistry {
  const groupIds = new Map(
    desired.groups.map((group, index) => [group.name, `group-${index}`]),
  );
  const resourceIds = new Map(
    desired.resources.map((resource, index) => [
      resource.key,
      `resource-${index}`,
    ]),
  );
  const lookup = (map: Map<string, string>, key: string): string => {
    const id = map.get(key);
    if (id === undefined) throw new Error(`fixture: no id for ${key}`);
    return id;
  };
  return {
    groups: desired.groups.map((group) => ({
      id: lookup(groupIds, group.name),
      name: group.name,
      tags: { ...group.tags },
      createdBy: "backfill",
      lastModifiedBy: "backfill",
    })),
    resources: desired.resources.map((resource) => ({
      id: lookup(resourceIds, resource.key),
      groupId: lookup(groupIds, resource.group),
      type: resource.type,
      name: resource.name,
      parentId:
        resource.parentKey === null
          ? null
          : lookup(resourceIds, resource.parentKey),
      physicalName: resource.physicalName,
      properties: structuredClone(resource.properties),
      tags: { ...resource.tags },
      backingType: resource.backingType,
      backingId: resource.backingId,
      createdBy: "backfill",
      lastModifiedBy: "backfill",
    })),
    references: desired.references.map((reference, index) => ({
      id: `reference-${index}`,
      fromResourceId: lookup(resourceIds, reference.fromKey),
      toResourceId: lookup(resourceIds, reference.toKey),
      kind: reference.kind,
      envPrefix: reference.envPrefix,
      scope: reference.scope,
      createdBy: "backfill",
    })),
  };
}

function ofType(
  resources: DesiredResource[],
  type: ResourceType,
): DesiredResource[] {
  return resources.filter((resource) => resource.type === type);
}

function emptyChangeLists(changes: ChangeSet) {
  return {
    createGroups: changes.createGroups,
    updateGroups: changes.updateGroups,
    retireResources: changes.retireResources,
    updateResources: changes.updateResources,
    createResources: changes.createResources,
    deleteReferences: changes.deleteReferences,
    createReferences: changes.createReferences,
    conflicts: changes.conflicts,
  };
}

const NO_CHANGES = {
  createGroups: [],
  updateGroups: [],
  retireResources: [],
  updateResources: [],
  createResources: [],
  deleteReferences: [],
  createReferences: [],
  conflicts: [],
};

describe("planDesiredRegistry", () => {
  test("plans a clean manifest with no problems", () => {
    expect(basePlan().report.problems).toEqual([]);
  });

  test("plans one group per manifest group, with its tags", () => {
    expect(basePlan().desired.groups).toEqual([
      { name: "acme", tags: { product: "acme", stage: "prod" } },
    ]);
  });

  test("plans a site named after its target, backed by the target row", () => {
    const sites = ofType(basePlan().desired.resources, "Deniz.Web/sites");
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      key: `deploy_target:${IDS.acmeWeb}`,
      backingType: "deploy_target",
      backingId: IDS.acmeWeb,
      group: "acme",
      name: "acme-web",
      parentKey: null,
    });
  });

  test("plans an active domain as a child of its site, named by hostname", () => {
    const { resources } = basePlan().desired;
    const domains = ofType(resources, "Deniz.Web/sites/domains");
    expect(domains).toHaveLength(1);
    expect(domains[0]).toMatchObject({
      key: `deploy_domain:${IDS.acmeDomain}`,
      group: "acme",
      name: "acme.example.com",
      parentKey: `deploy_target:${IDS.acmeWeb}`,
    });
  });

  test("plans a legacy resource under its manifest name, backed by the resource row", () => {
    const databases = ofType(
      basePlan().desired.resources,
      "Deniz.Data/postgresDatabases",
    );
    expect(databases).toHaveLength(1);
    expect(databases[0]).toMatchObject({
      key: `resource:${IDS.acmeDb}`,
      backingType: "resource",
      backingId: IDS.acmeDb,
      group: "acme",
      name: "acme-db",
      parentKey: null,
    });
  });

  test("plans a connection as a reference from the consuming site to the resource", () => {
    expect(basePlan().desired.references).toEqual([
      {
        fromKey: `deploy_target:${IDS.acmeWeb}`,
        toKey: `resource:${IDS.acmeDb}`,
        kind: "connection",
        envPrefix: "DATABASE",
        scope: "both",
      },
    ]);
  });

  test("reports counts of what it planned", () => {
    const { counts } = basePlan().report;
    expect(counts.groups).toBe(1);
    expect(counts.byType["Deniz.Web/sites"]).toBe(1);
    expect(counts.byType["Deniz.Web/sites/domains"]).toBe(1);
    expect(counts.byType["Deniz.Data/postgresDatabases"]).toBe(1);
    expect(counts.references).toBe(1);
    expect(counts.crossGroupReferences).toBe(0);
    expect(counts.deployments).toBe(7);
  });

  test("gives every planned resource properties valid for its type and free of credentials", () => {
    const snapshot = baseSnapshot();
    snapshot.targets[0] = target({
      id: IDS.acmeWeb,
      name: "acme-web",
      pausedAt: new Date("2026-11-01T00:00:00.000Z"),
    });
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, {
        acme: {
          ...BASE_GROUPS.acme,
          declared: [
            {
              type: "Deniz.Data/redisCaches",
              name: "acme-cache",
              physicalName: "acme-cache",
              properties: {
                server: "dedicated:acme-cache",
                placement: "host",
                keyPrefix: null,
                username: null,
              },
            },
          ],
        },
      }),
    );
    expect(plan.report.problems).toEqual([]);
    for (const resource of plan.desired.resources) {
      const result = resourcePropertySchemas[resource.type].safeParse(
        resource.properties,
      );
      expect({ type: resource.type, ok: result.success }).toEqual({
        type: resource.type,
        ok: true,
      });
      expect(Object.keys(resource.properties)).not.toContain("password");
    }
  });

  test("plans a declared resource from the manifest with its physical name", () => {
    const snapshot = baseSnapshot();
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, {
        acme: {
          ...BASE_GROUPS.acme,
          declared: [
            {
              type: "Deniz.Data/redisCaches",
              name: "acme-cache",
              physicalName: "acme-cache-phys",
              properties: {
                server: "dedicated:acme-cache",
                placement: "host",
                keyPrefix: null,
                username: null,
              },
            },
          ],
        },
      }),
    );
    const caches = ofType(plan.desired.resources, "Deniz.Data/redisCaches");
    expect(caches).toHaveLength(1);
    expect(caches[0]).toMatchObject({
      backingType: "manifest",
      group: "acme",
      name: "acme-cache",
      physicalName: "acme-cache-phys",
    });
  });

  test("plans a database-only project as an external endpoint in its resources' group", () => {
    const snapshot = baseSnapshot();
    snapshot.projects.push(project(IDS.fudlProject, "fudl"));
    snapshot.resources.push(postgres(IDS.fudlDb, "fudl"));
    snapshot.connections.push(connection(IDS.fudlDb, IDS.fudlProject));
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, {
        ...BASE_GROUPS,
        fudl: {
          resources: [{ kind: "postgres", name: "fudl", as: "fudl-db" }],
        },
      }),
    );
    expect(plan.report.problems).toEqual([]);
    const endpoints = ofType(
      plan.desired.resources,
      "Deniz.External/endpoints",
    );
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]?.group).toBe("fudl");
    const endpointKey = endpoints[0]?.key;
    expect(
      plan.desired.references.filter(
        (reference) =>
          reference.fromKey === endpointKey &&
          reference.toKey === `resource:${IDS.fudlDb}`,
      ),
    ).toHaveLength(1);
  });

  describe("blocking problems", () => {
    test("a target in the snapshot but in no group is a problem", () => {
      const snapshot = baseSnapshot();
      snapshot.targets.push(target({ id: IDS.orphanWeb, name: "orphan-web" }));
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, BASE_GROUPS),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    test("a target listed in two groups is a problem", () => {
      const snapshot = baseSnapshot();
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, {
          ...BASE_GROUPS,
          other: { sites: ["acme-web"] },
        }),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    test("a site listed in the manifest but missing from the snapshot is a problem", () => {
      const snapshot = baseSnapshot();
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, {
          acme: { ...BASE_GROUPS.acme, sites: ["acme-web", "ghost-web"] },
        }),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    test("a resource in the snapshot but in no group is a problem", () => {
      const snapshot = baseSnapshot();
      snapshot.resources.push(postgres(IDS.orphanDb, "orphan"));
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, BASE_GROUPS),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    test("a resource listed in two groups is a problem", () => {
      const snapshot = baseSnapshot();
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, {
          ...BASE_GROUPS,
          other: {
            resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
          },
        }),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    test("a resource listed in the manifest but missing from the snapshot is a problem", () => {
      const snapshot = baseSnapshot();
      const plan = planDesiredRegistry(
        snapshot,
        manifestFor(snapshot, {
          acme: {
            ...BASE_GROUPS.acme,
            resources: [
              { kind: "postgres", name: "acme", as: "acme-db" },
              { kind: "mongodb", name: "ghost", as: "ghost-mongo" },
            ],
          },
        }),
      );
      expect(plan.report.problems.length).toBeGreaterThan(0);
    });

    const countFields = [
      "projects",
      "databaseOnlyProjects",
      "targets",
      "pausedTargets",
      "resources",
      "activeDomains",
    ] as const;
    for (const field of countFields) {
      test(`an inventory mismatch on expected.${field} is a problem`, () => {
        const snapshot = baseSnapshot();
        const actual = countsOf(snapshot)[field];
        const plan = planDesiredRegistry(
          snapshot,
          manifestFor(snapshot, BASE_GROUPS, { [field]: actual + 1 }),
        );
        expect(plan.report.problems.length).toBeGreaterThan(0);
      });
    }
  });

  test("a reference across groups is a note, not a problem", () => {
    const snapshot = baseSnapshot();
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, {
        acme: { sites: ["acme-web"] },
        "shared-data": {
          resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
        },
      }),
    );
    expect(plan.report.problems).toEqual([]);
    expect(plan.report.notes.length).toBeGreaterThan(0);
    expect(plan.report.counts.crossGroupReferences).toBe(1);
    expect(plan.desired.references).toHaveLength(1);
  });
});

describe("diffRegistry", () => {
  test("against an empty registry, creates every planned group, resource and reference", () => {
    const { desired } = basePlan();
    const changes = diffRegistry(desired, EMPTY_REGISTRY);
    expect(changes.createGroups.map((group) => group.name)).toEqual(["acme"]);
    expect(
      changes.createResources.map((resource) => resource.key).sort(),
    ).toEqual(desired.resources.map((resource) => resource.key).sort());
    expect(changes.createReferences).toEqual(desired.references);
    expect(changes.updateGroups).toEqual([]);
    expect(changes.updateResources).toEqual([]);
    expect(changes.retireResources).toEqual([]);
    expect(changes.deleteReferences).toEqual([]);
    expect(changes.conflicts).toEqual([]);
    expect(countChanges(changes)).toBeGreaterThan(0);
  });

  test("creates parents before their children", () => {
    const changes = diffRegistry(basePlan().desired, EMPTY_REGISTRY);
    const order = changes.createResources.map((resource) => resource.key);
    for (const resource of changes.createResources) {
      if (resource.parentKey !== null) {
        expect(order.indexOf(resource.parentKey)).toBeGreaterThanOrEqual(0);
        expect(order.indexOf(resource.parentKey)).toBeLessThan(
          order.indexOf(resource.key),
        );
      }
    }
  });

  test("a second run over the registry the plan produced changes nothing", () => {
    const { desired } = basePlan();
    const changes = diffRegistry(desired, materialize(desired));
    expect(emptyChangeLists(changes)).toEqual(NO_CHANGES);
    expect(countChanges(changes)).toBe(0);
  });

  test("is idempotent for a plan with cross-group references, declared and endpoint resources", () => {
    const snapshot = baseSnapshot();
    snapshot.projects.push(project(IDS.fudlProject, "fudl"));
    snapshot.resources.push(postgres(IDS.fudlDb, "fudl"));
    snapshot.connections.push(connection(IDS.fudlDb, IDS.fudlProject));
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, {
        acme: {
          sites: ["acme-web"],
          declared: [
            {
              type: "Deniz.External/endpoints",
              name: "relay",
              properties: { consumer: "relay", projectSlug: null },
            },
          ],
        },
        data: {
          resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
        },
        fudl: {
          resources: [{ kind: "postgres", name: "fudl", as: "fudl-db" }],
        },
      }),
    );
    expect(plan.report.problems).toEqual([]);
    expect(
      countChanges(diffRegistry(plan.desired, materialize(plan.desired))),
    ).toBe(0);
  });

  test("carries the target's health timeout into the site's properties", () => {
    const snapshot = baseSnapshot();
    snapshot.targets[0] = target({
      id: IDS.acmeWeb,
      name: "acme-web",
      healthTimeoutMs: 240_000,
    });
    const plan = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, BASE_GROUPS),
    );

    const site = plan.desired.resources.find(
      (resource) =>
        resource.type === "Deniz.Web/sites" && resource.name === "acme-web",
    );
    expect(site?.properties.healthTimeoutMs).toBe(240_000);
  });

  test("updates the site when only the target's health timeout changed", () => {
    const existing = materialize(basePlan().desired);
    const snapshot = baseSnapshot();
    snapshot.targets[0] = target({
      id: IDS.acmeWeb,
      name: "acme-web",
      healthTimeoutMs: 300_000,
    });
    const after = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, BASE_GROUPS),
    ).desired;

    const changes = diffRegistry(after, existing);
    const siteRow = existing.resources.find(
      (resource) =>
        resource.backingId === IDS.acmeWeb &&
        resource.backingType === "deploy_target",
    );
    expect(changes.updateResources.map((update) => update.id)).toEqual([
      siteRow?.id ?? "missing",
    ]);
  });

  test("updates a backfill-written resource whose backing row changed", () => {
    const before = basePlan().desired;
    const existing = materialize(before);
    const snapshot = baseSnapshot();
    snapshot.targets[0] = target({
      id: IDS.acmeWeb,
      name: "acme-web",
      healthPath: "/healthz",
    });
    const after = planDesiredRegistry(
      snapshot,
      manifestFor(snapshot, BASE_GROUPS),
    ).desired;

    const changes = diffRegistry(after, existing);
    const siteRow = existing.resources.find(
      (resource) =>
        resource.backingId === IDS.acmeWeb &&
        resource.backingType === "deploy_target",
    );
    expect(changes.updateResources.map((update) => update.id)).toEqual([
      siteRow?.id ?? "missing",
    ]);
    expect(changes.createResources).toEqual([]);
    expect(changes.retireResources).toEqual([]);
  });

  test("soft-deletes a backfill-created row whose backing row disappeared, with its references", () => {
    const { desired } = basePlan();
    const existing = materialize(desired);
    const acmeGroupId = existing.groups[0]?.id ?? "missing";
    const dbRow = existing.resources.find(
      (resource) => resource.backingId === IDS.acmeDb,
    );
    const gone: ExistingResource = {
      id: "resource-gone",
      groupId: acmeGroupId,
      type: "Deniz.Web/sites",
      name: "gone-web",
      parentId: null,
      physicalName: null,
      properties: {},
      tags: {},
      backingType: "deploy_target",
      backingId: IDS.goneTarget,
      createdBy: "backfill",
      lastModifiedBy: "backfill",
    };
    existing.resources.push(gone);
    existing.references.push({
      id: "reference-gone",
      fromResourceId: gone.id,
      toResourceId: dbRow?.id ?? "missing",
      kind: "connection",
      envPrefix: "DATABASE",
      scope: "both",
      createdBy: "backfill",
    });

    const changes = diffRegistry(desired, existing);
    expect(changes.retireResources).toEqual([
      { id: "resource-gone", key: `deploy_target:${IDS.goneTarget}` },
    ]);
    expect(changes.deleteReferences).toEqual([{ id: "reference-gone" }]);
    expect(changes.createResources).toEqual([]);
    expect(changes.updateResources).toEqual([]);
    expect(changes.createReferences).toEqual([]);
  });

  test("never deletes a setting reference, whoever created it, and still deletes a stale connection", () => {
    const { desired } = basePlan();
    const existing = materialize(desired);
    const idOf = (backingId: string) =>
      existing.resources.find((resource) => resource.backingId === backingId)
        ?.id ?? "missing";
    const edge = {
      fromResourceId: idOf(IDS.acmeWeb),
      toResourceId: idOf(IDS.acmeDb),
      envPrefix: "",
      scope: "both",
    } as const;
    for (const createdBy of ["backfill", "portal"])
      existing.references.push({
        ...edge,
        id: `setting-${createdBy}`,
        kind: "setting",
        createdBy,
      });
    expect(countChanges(diffRegistry(desired, existing))).toBe(0);

    existing.references.push({
      ...edge,
      id: "stale-connection",
      kind: "connection",
      envPrefix: "STALE",
      createdBy: "backfill",
    });
    const changes = diffRegistry(desired, existing);
    expect(changes.deleteReferences).toEqual([{ id: "stale-connection" }]);
    expect(countChanges(changes)).toBe(1);
  });

  test("never modifies a row the backfill did not write, and reports it as skipped", () => {
    const { desired } = basePlan();
    const existing = materialize(desired);
    existing.resources = existing.resources.map((resource) =>
      resource.backingId === IDS.acmeDb
        ? {
            ...resource,
            properties: { ...resource.properties, database: "hand_edited" },
            createdBy: "portal",
            lastModifiedBy: "portal",
          }
        : resource,
    );
    const changes = diffRegistry(desired, existing);
    expect(changes.updateResources).toEqual([]);
    expect(changes.createResources).toEqual([]);
    expect(changes.retireResources).toEqual([]);
    expect(changes.skipped.length).toBeGreaterThan(0);
  });
});
