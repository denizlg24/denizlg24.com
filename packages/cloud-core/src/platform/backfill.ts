import type {
  DeployBuilder,
  DeployDomainMode,
  DeployDomainOrigin,
  DeployDomainStatus,
  DeployProductionTrigger,
  DeployRuntime,
  ResourceConnectionScope,
  ResourceKind,
} from "@repo/schemas/cloud";
import {
  childResourceNameSchema,
  type ExpectedCounts,
  type GroupsManifest,
  RESOURCE_KIND_TYPES,
  type ResourceType,
  resourceNameSchema,
  resourcePropertySchemas,
  type Tags,
} from "@repo/schemas/platform";

/**
 * Plan 039 P2: derive the registry from the legacy tables and the reviewed
 * `groups.yaml`. Pure on purpose — the planner never sees a connection, and it
 * is handed only the columns that describe a resource, never one that holds a
 * credential, so there is nothing here that could move a secret.
 */

export const BACKFILL_CALLER = "backfill";

export interface LegacyProject {
  id: string;
  slug: string;
}

export interface LegacyTarget {
  id: string;
  projectId: string;
  name: string;
  repoOwner: string;
  repoName: string;
  productionBranch: string;
  rootDirectory: string | null;
  framework: string | null;
  builder: DeployBuilder;
  runtime: DeployRuntime | null;
  runtimeVersion: string | null;
  installCommand?: string | null;
  buildCommand?: string | null;
  startCommand?: string | null;
  dockerfilePath?: string | null;
  healthPath: string;
  healthTimeoutMs: number;
  memoryReservationMb: number;
  memoryLimitMb: number | null;
  cpuLimit: string;
  autoDeploy: boolean;
  productionTrigger?: DeployProductionTrigger;
  previewDeploys: boolean;
  pausedAt: Date | null;
}

export interface LegacyDomain {
  id: string;
  targetId: string;
  hostname: string;
  mode: DeployDomainMode;
  origin: DeployDomainOrigin;
  isPrimary: boolean;
  redirectTo: string | null;
  status: DeployDomainStatus;
}

export interface LegacyResource {
  id: string;
  kind: ResourceKind;
  name: string;
  namespaceId: string | null;
  dbName: string | null;
  username: string | null;
  bucket: string | null;
  meiliApiKeyUid: string | null;
}

export interface LegacyConnection {
  resourceId: string;
  projectId: string;
  scopes: ResourceConnectionScope;
  environmentId: string | null;
  envPrefix: string;
}

export interface LegacySnapshot {
  projects: LegacyProject[];
  targets: LegacyTarget[];
  /** Active domains only: a retired one is already on its way out. */
  domains: LegacyDomain[];
  resources: LegacyResource[];
  connections: LegacyConnection[];
  deploymentCount: number;
}

export type BackingType =
  | "deploy_target"
  | "deploy_domain"
  | "resource"
  | "project"
  | "manifest";

export interface DesiredGroup {
  name: string;
  tags: Tags;
}

export interface DesiredResource {
  /** `<backingType>:<backingId>`, the identity that makes a re-run idempotent. */
  key: string;
  backingType: BackingType;
  backingId: string;
  group: string;
  type: ResourceType;
  name: string;
  parentKey: string | null;
  physicalName: string | null;
  properties: Record<string, unknown>;
  tags: Tags;
}

export interface DesiredReference {
  fromKey: string;
  toKey: string;
  kind: "connection";
  envPrefix: string;
  scope: ResourceConnectionScope;
}

export interface DesiredRegistry {
  groups: DesiredGroup[];
  resources: DesiredResource[];
  references: DesiredReference[];
}

export interface PlanReport {
  problems: string[];
  /** Facts worth a human look that do not block the run. */
  notes: string[];
  counts: {
    groups: number;
    byType: Record<string, number>;
    references: number;
    crossGroupReferences: number;
    deployments: number;
  };
}

export interface DesiredPlan {
  desired: DesiredRegistry;
  report: PlanReport;
}

/** The `Deniz.Web/sites` properties a deploy target row describes. */
export function legacySiteProperties(
  target: LegacyTarget,
  projectSlug: string,
): Record<string, unknown> {
  return {
    projectSlug,
    repository: {
      owner: target.repoOwner,
      name: target.repoName,
      productionBranch: target.productionBranch,
    },
    rootDirectory: target.rootDirectory,
    framework: target.framework,
    builder: target.builder,
    runtime: target.runtime,
    runtimeVersion: target.runtimeVersion,
    installCommand: target.installCommand ?? null,
    buildCommand: target.buildCommand ?? null,
    startCommand: target.startCommand ?? null,
    dockerfilePath: target.dockerfilePath ?? null,
    healthPath: target.healthPath,
    healthTimeoutMs: target.healthTimeoutMs,
    memoryReservationMb: target.memoryReservationMb,
    memoryLimitMb: target.memoryLimitMb,
    cpuLimit: Number(target.cpuLimit),
    autoDeploy: target.autoDeploy,
    previewDeploys: target.previewDeploys,
    productionTrigger: target.productionTrigger ?? "push",
    pausedAt: target.pausedAt?.toISOString() ?? null,
  };
}

/** The `Deniz.Web/sites/domains` properties a deploy domain row describes. */
export function legacyDomainProperties(
  domain: LegacyDomain,
): Record<string, unknown> {
  return {
    hostname: domain.hostname,
    mode: domain.mode,
    origin: domain.origin,
    isPrimary: domain.isPrimary,
    redirectTo: domain.redirectTo,
    status: domain.status,
  };
}

export function backingKey(type: BackingType, id: string): string {
  return `${type}:${id}`;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const existing = grouped.get(key(item));
    if (existing) existing.push(item);
    else grouped.set(key(item), [item]);
  }
  return grouped;
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

export function planDesiredRegistry(
  snapshot: LegacySnapshot,
  manifest: GroupsManifest,
): DesiredPlan {
  const problems: string[] = [];
  const notes: string[] = [];
  const resources: DesiredResource[] = [];
  const references: DesiredReference[] = [];

  const projectById = new Map(snapshot.projects.map((p) => [p.id, p]));
  const projectSlug = (id: string) => projectById.get(id)?.slug ?? id;

  checkExpectedCounts(snapshot, manifest, problems);

  const groupOfTarget = new Map<string, string>();
  const groupOfResource = new Map<string, string>();
  const keyOfTarget = new Map<string, string>();
  const keyOfResource = new Map<string, string>();

  const targetsByName = groupBy(snapshot.targets, (t) => t.name);
  const resourcesByKindName = groupBy(
    snapshot.resources,
    (r) => `${r.kind}/${r.name}`,
  );

  const claim = <T extends { id: string }>(
    claimed: Map<string, string>,
    row: T,
    group: string,
    label: string,
  ): boolean => {
    const previous = claimed.get(row.id);
    if (previous !== undefined) {
      problems.push(
        `${label} is assigned to both ${previous} and ${group}; it must appear in exactly one group`,
      );
      return false;
    }
    claimed.set(row.id, group);
    return true;
  };

  const namesByGroup = new Map<string, Set<string>>();
  const reserveName = (group: string, type: ResourceType, name: string) => {
    const key = `${group}|${type}|${name}`;
    const seen = namesByGroup.get(group) ?? new Set<string>();
    namesByGroup.set(group, seen);
    if (seen.has(key)) {
      problems.push(`Group ${group} already has a ${type} named ${name}`);
    }
    seen.add(key);
  };

  for (const [group, entry] of Object.entries(manifest.groups)) {
    for (const site of entry.sites) {
      const candidates = (targetsByName.get(site.target) ?? []).filter(
        (t) =>
          site.project === null || projectSlug(t.projectId) === site.project,
      );
      const label = `Site ${site.project ? `${site.project}/` : ""}${site.target}`;
      if (candidates.length === 0) {
        problems.push(`${label} is in the manifest but is not a deploy target`);
        continue;
      }
      if (candidates.length > 1) {
        problems.push(
          `${label} matches ${candidates.length} targets (projects ${sortedUnique(candidates.map((t) => projectSlug(t.projectId))).join(", ")}); add project:`,
        );
        continue;
      }
      const [target] = candidates;
      if (!target || !claim(groupOfTarget, target, group, label)) continue;

      const name = site.as ?? site.target;
      if (!resourceNameSchema.safeParse(name).success) {
        problems.push(`${label} cannot be named ${name}`);
        continue;
      }
      reserveName(group, "Deniz.Web/sites", name);
      const key = backingKey("deploy_target", target.id);
      keyOfTarget.set(target.id, key);
      const parsed = resourcePropertySchemas["Deniz.Web/sites"].safeParse(
        legacySiteProperties(target, projectSlug(target.projectId)),
      );
      if (!parsed.success) {
        problems.push(`${label}: ${parsed.error.message}`);
        continue;
      }
      resources.push({
        key,
        backingType: "deploy_target",
        backingId: target.id,
        group,
        type: "Deniz.Web/sites",
        name,
        parentKey: null,
        physicalName: target.name,
        properties: parsed.data,
        tags: {},
      });
    }

    for (const legacy of entry.resources) {
      const label = `Resource ${legacy.kind}/${legacy.name}`;
      const candidates = resourcesByKindName.get(
        `${legacy.kind}/${legacy.name}`,
      );
      const [row] = candidates ?? [];
      if (!row) {
        problems.push(`${label} is in the manifest but not in resources`);
        continue;
      }
      if (!claim(groupOfResource, row, group, label)) continue;

      const type = RESOURCE_KIND_TYPES[row.kind];
      const name = legacy.as ?? legacy.name;
      if (!resourceNameSchema.safeParse(name).success) {
        problems.push(`${label} cannot be named ${name}`);
        continue;
      }
      reserveName(group, type, name);
      const key = backingKey("resource", row.id);
      keyOfResource.set(row.id, key);
      const built = describeResource(row, projectById);
      if (typeof built === "string") {
        problems.push(`${label}: ${built}`);
        continue;
      }
      resources.push({
        key,
        backingType: "resource",
        backingId: row.id,
        group,
        type,
        name,
        parentKey: null,
        physicalName: built.physicalName,
        properties: built.properties,
        tags: {},
      });
    }

    for (const declared of entry.declared) {
      reserveName(group, declared.type, declared.name);
      const id = `${group}/${declared.type}/${declared.name}`;
      resources.push({
        key: backingKey("manifest", id),
        backingType: "manifest",
        backingId: id,
        group,
        type: declared.type,
        name: declared.name,
        parentKey: null,
        physicalName: declared.physicalName,
        properties: declared.properties,
        tags: declared.tags,
      });
    }
  }

  for (const target of snapshot.targets) {
    if (!groupOfTarget.has(target.id)) {
      problems.push(
        `Target ${projectSlug(target.projectId)}/${target.name} is in no group`,
      );
    }
  }
  for (const row of snapshot.resources) {
    if (!groupOfResource.has(row.id)) {
      problems.push(`Resource ${row.kind}/${row.name} is in no group`);
    }
  }

  for (const domain of snapshot.domains) {
    const parentKey = keyOfTarget.get(domain.targetId);
    const group = groupOfTarget.get(domain.targetId);
    if (parentKey === undefined || group === undefined) continue;
    if (!childResourceNameSchema.safeParse(domain.hostname).success) {
      problems.push(`Domain ${domain.hostname} is not a valid resource name`);
      continue;
    }
    resources.push({
      key: backingKey("deploy_domain", domain.id),
      backingType: "deploy_domain",
      backingId: domain.id,
      group,
      type: "Deniz.Web/sites/domains",
      name: domain.hostname,
      parentKey,
      physicalName: domain.hostname,
      properties: legacyDomainProperties(domain),
      tags: {},
    });
  }

  const targetsByProject = groupBy(snapshot.targets, (t) => t.projectId);
  const connectionsByProject = groupBy(
    snapshot.connections,
    (c) => c.projectId,
  );
  const endpointKeyOfProject = new Map<string, string>();

  for (const project of snapshot.projects) {
    if (targetsByProject.has(project.id)) continue;
    const connections = connectionsByProject.get(project.id) ?? [];
    if (connections.length === 0) {
      notes.push(`Project ${project.slug} has no target and no connection`);
      continue;
    }
    const groups = sortedUnique(
      connections.flatMap((c) => groupOfResource.get(c.resourceId) ?? []),
    );
    const override = manifest.projects[project.slug];
    const group = override ?? (groups.length === 1 ? groups[0] : undefined);
    if (group === undefined) {
      problems.push(
        `Database-only project ${project.slug} spans groups ${groups.join(", ") || "(none)"}; name its group under projects:`,
      );
      continue;
    }
    if (!manifest.groups[group]) {
      problems.push(`Project ${project.slug} maps to unknown group ${group}`);
      continue;
    }
    if (!resourceNameSchema.safeParse(project.slug).success) {
      problems.push(`Project ${project.slug} cannot be an endpoint name`);
      continue;
    }
    reserveName(group, "Deniz.External/endpoints", project.slug);
    const key = backingKey("project", project.id);
    endpointKeyOfProject.set(project.id, key);
    resources.push({
      key,
      backingType: "project",
      backingId: project.id,
      group,
      type: "Deniz.External/endpoints",
      name: project.slug,
      parentKey: null,
      physicalName: project.slug,
      properties: { consumer: "external", projectSlug: project.slug },
      tags: {},
    });
  }

  const seenEdges = new Set<string>();
  for (const connection of snapshot.connections) {
    const toKey = keyOfResource.get(connection.resourceId);
    if (toKey === undefined) continue;
    if (connection.environmentId !== null) {
      problems.push(
        `Connection of ${projectSlug(connection.projectId)} to resource ${connection.resourceId} is environment-scoped; the registry has no environments yet`,
      );
      continue;
    }
    const consumers = (
      targetsByProject.get(connection.projectId) ?? []
    ).flatMap((t) => keyOfTarget.get(t.id) ?? []);
    const endpoint = endpointKeyOfProject.get(connection.projectId);
    for (const fromKey of endpoint !== undefined ? [endpoint] : consumers) {
      const edge: DesiredReference = {
        fromKey,
        toKey,
        kind: "connection",
        envPrefix: connection.envPrefix,
        scope: connection.scopes,
      };
      const id = edgeKey(edge);
      if (seenEdges.has(id)) continue;
      seenEdges.add(id);
      references.push(edge);
    }
  }

  const groupByKey = new Map(resources.map((r) => [r.key, r.group]));
  const crossGroup = references.filter(
    (edge) => groupByKey.get(edge.fromKey) !== groupByKey.get(edge.toKey),
  );
  for (const edge of crossGroup) {
    notes.push(
      `Cross-group reference ${edge.fromKey} (${groupByKey.get(edge.fromKey)}) -> ${edge.toKey} (${groupByKey.get(edge.toKey)})`,
    );
  }

  const byType: Record<string, number> = {};
  for (const resource of resources) {
    byType[resource.type] = (byType[resource.type] ?? 0) + 1;
  }

  return {
    desired: {
      groups: Object.entries(manifest.groups).map(([name, entry]) => ({
        name,
        tags: entry.tags,
      })),
      resources,
      references,
    },
    report: {
      problems,
      notes,
      counts: {
        groups: Object.keys(manifest.groups).length,
        byType,
        references: references.length,
        crossGroupReferences: crossGroup.length,
        deployments: snapshot.deploymentCount,
      },
    },
  };
}

export function edgeKey(edge: DesiredReference): string {
  return `${edge.fromKey}>${edge.toKey}|${edge.kind}|${edge.envPrefix}|${edge.scope}`;
}

const EXPECTED_COUNT_KEYS: (keyof ExpectedCounts)[] = [
  "projects",
  "databaseOnlyProjects",
  "targets",
  "pausedTargets",
  "resources",
  "activeDomains",
];

function checkExpectedCounts(
  snapshot: LegacySnapshot,
  manifest: GroupsManifest,
  problems: string[],
): void {
  const targetProjects = new Set(snapshot.targets.map((t) => t.projectId));
  const actual = {
    projects: snapshot.projects.length,
    databaseOnlyProjects: snapshot.projects.filter(
      (p) => !targetProjects.has(p.id),
    ).length,
    targets: snapshot.targets.length,
    pausedTargets: snapshot.targets.filter((t) => t.pausedAt !== null).length,
    resources: snapshot.resources.length,
    activeDomains: snapshot.domains.length,
  };
  for (const name of EXPECTED_COUNT_KEYS) {
    const found = actual[name];
    const expected = manifest.expected[name];
    if (found !== expected) {
      problems.push(
        `Inventory drifted from the reviewed manifest: ${name} is ${found}, expected ${expected}`,
      );
    }
  }
}

interface DescribedResource {
  physicalName: string | null;
  properties: Record<string, unknown>;
}

function describeResource(
  row: LegacyResource,
  projectById: Map<string, LegacyProject>,
): DescribedResource | string {
  switch (row.kind) {
    case "postgres":
    case "mongodb": {
      if (row.dbName === null) return "has no database name";
      return {
        physicalName: row.dbName,
        properties: resourcePropertySchemas[
          RESOURCE_KIND_TYPES[row.kind]
        ].parse({
          server: "shared",
          placement: "platform",
          database: row.dbName,
          username: row.username,
        }),
      };
    }
    case "redis": {
      if (row.dbName === null) return "has no key prefix";
      return {
        physicalName: row.dbName,
        properties: resourcePropertySchemas["Deniz.Data/redisCaches"].parse({
          server: "shared",
          placement: "platform",
          keyPrefix: row.dbName,
          username: row.username,
        }),
      };
    }
    case "s3": {
      if (row.bucket === null) return "has no bucket";
      return {
        physicalName: row.bucket,
        properties: resourcePropertySchemas["Deniz.Storage/buckets"].parse({
          bucket: row.bucket,
        }),
      };
    }
    case "meilisearch": {
      const namespace = row.namespaceId
        ? projectById.get(row.namespaceId)
        : undefined;
      const prefix = namespace?.slug ?? row.name;
      return {
        physicalName: prefix,
        properties: resourcePropertySchemas["Deniz.Search/meiliIndexes"].parse({
          indexPrefix: prefix,
          keyUid: row.meiliApiKeyUid,
        }),
      };
    }
  }
}
