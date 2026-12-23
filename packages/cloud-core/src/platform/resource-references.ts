import type { DeploymentKind } from "@repo/schemas/cloud";
import type { ResourceReferenceProperty } from "@repo/schemas/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";

import { rmResources } from "../db/platform-schema";
import { deployTargets, type ResourceRow, resources } from "../db/schema";
import { databaseConnectionValues } from "../deploy/bindings";
import type { ProjectDatabaseHosts } from "../projects/provisioning";
import { findConnectedResources } from "../resources/resources";
import type { Executor } from "./executor";

const DATA_RESOURCE_TYPES = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
] as const;
const DATABASE_KINDS = ["postgres", "mongodb", "redis"] as const;
const DATA_BACKING = "resource";

export interface ReferenceSite {
  groupId: string;
  targetId: string;
}

/** Absent means "in any slot", which is what a settings write can check. */
export interface ReferenceSlot {
  deploymentKind: DeploymentKind;
  environmentId: string | null;
  /** The reference sits in this slot's own settings document. */
  ownDocument?: boolean;
}

/** Null for a target the registry does not know. */
export async function referenceSiteOf(
  executor: Executor,
  targetId: string,
): Promise<ReferenceSite | null> {
  const [site] = await executor
    .select({ groupId: rmResources.groupId })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.backingType, "deploy_target"),
        eq(rmResources.backingId, targetId),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  return site ? { groupId: site.groupId, targetId } : null;
}

async function projectOf(
  executor: Executor,
  targetId: string,
): Promise<string | null> {
  const [target] = await executor
    .select({ projectId: deployTargets.projectId })
    .from(deployTargets)
    .where(eq(deployTargets.id, targetId))
    .limit(1);
  return target?.projectId ?? null;
}

async function registryResources(executor: Executor, backingIds: string[]) {
  if (backingIds.length === 0) return [];
  return executor
    .select({
      id: rmResources.id,
      name: rmResources.name,
      backingId: rmResources.backingId,
    })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.backingType, DATA_BACKING),
        inArray(rmResources.backingId, backingIds),
        inArray(rmResources.type, [...DATA_RESOURCE_TYPES]),
        isNull(rmResources.deletedAt),
      ),
    );
}

async function connectedDatabases(
  executor: Executor,
  projectId: string,
  slot?: ReferenceSlot,
): Promise<ResourceRow[]> {
  const found = new Map<string, ResourceRow>();
  for (const kind of DATABASE_KINDS) {
    const connected = await findConnectedResources(executor, {
      projectId,
      kind,
      deploymentKind: slot?.deploymentKind,
      environmentId: slot?.environmentId,
    });
    for (const { resource } of connected) found.set(resource.id, resource);
  }
  return [...found.values()];
}

/**
 * The database a site may read under `name`: one in its own group, else one
 * connected to its target. A connection's scope still holds, so a resource
 * connected for production only is not handed to a preview by either route.
 * A preview or environment also needs a connection for an in-group database,
 * unless its own document names it: otherwise disconnecting a production
 * database would hand it to every slot reading `default`. Null when there is
 * none, or when `name` means more than one.
 */
export async function findReferencedResource(
  executor: Executor,
  site: ReferenceSite,
  name: string,
  slot?: ReferenceSlot,
): Promise<ResourceRow | null> {
  const projectId = await projectOf(executor, site.targetId);
  if (projectId === null) return null;
  const linked = await connectedDatabases(executor, projectId);
  const covered = slot
    ? await connectedDatabases(executor, projectId, slot)
    : linked;
  const coveredIds = new Set(covered.map((row) => row.id));

  const grouped = await executor
    .select({ backingId: rmResources.backingId })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.groupId, site.groupId),
        eq(rmResources.name, name),
        eq(rmResources.backingType, DATA_BACKING),
        inArray(rmResources.type, [...DATA_RESOURCE_TYPES]),
        isNull(rmResources.parentId),
        isNull(rmResources.deletedAt),
      ),
    );
  if (grouped.length > 0) {
    const [only, ...others] = grouped;
    if (others.length > 0 || !only?.backingId) return null;
    const id = only.backingId;
    if (!coveredIds.has(id)) {
      const open =
        !slot || slot.deploymentKind === "production" || slot.ownDocument;
      if (!open || linked.some((row) => row.id === id)) return null;
    }
    const [row] = await executor
      .select()
      .from(resources)
      .where(and(eq(resources.id, id), isNull(resources.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  const registered = await registryResources(
    executor,
    covered.map((row) => row.id),
  );
  const aliased = new Set(
    registered.flatMap((row) =>
      row.name === name && row.backingId !== null ? [row.backingId] : [],
    ),
  );
  const [match, ...others] = covered.filter(
    (row) => row.name === name || aliased.has(row.id),
  );
  return others.length === 0 ? (match ?? null) : null;
}

/** Registry ids behind `names`, for the site's "uses" edges. */
export async function referencedResourceIds(
  executor: Executor,
  site: ReferenceSite,
  names: readonly string[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const resource = await findReferencedResource(executor, site, name);
    if (!resource) continue;
    const registered = await registryResources(executor, [resource.id]);
    ids.push(...registered.map((row) => row.id));
  }
  return ids;
}

/** Whether a kind of resource exposes a property at all. */
export function resourceHasProperty(
  kind: ResourceRow["kind"],
  property: ResourceReferenceProperty,
): boolean {
  if (!DATABASE_KINDS.some((candidate) => candidate === kind)) return false;
  if (property === "database") return kind !== "redis";
  if (property === "keyPrefix") return kind === "redis";
  return true;
}

/** Null for a resource that is missing, out of reach or lacks the property. */
export type ResourceReader = (
  resource: string,
  property: ResourceReferenceProperty,
  ownDocument?: boolean,
) => Promise<string | null>;

export interface ResourceReaderOptions extends ReferenceSite, ReferenceSlot {
  encryptionSecret: string;
  hosts: ProjectDatabaseHosts;
}

export function createResourceReader(
  executor: Executor,
  options: ResourceReaderOptions,
): ResourceReader {
  return async (name, property, ownDocument = false) => {
    const resource = await findReferencedResource(executor, options, name, {
      ...options,
      ownDocument,
    });
    const projectId = await projectOf(executor, options.targetId);
    if (!resource || projectId === null) return null;
    if (!resourceHasProperty(resource.kind, property)) return null;
    const values = databaseConnectionValues(
      resource,
      projectId,
      options.encryptionSecret,
      options.hosts,
    );
    switch (property) {
      case "connectionString":
        return values.url;
      case "host":
        return values.host;
      case "port":
        return values.port;
      case "username":
        return values.username;
      case "password":
        return values.password;
      case "database":
      case "keyPrefix":
        return values.dbName;
    }
  };
}
