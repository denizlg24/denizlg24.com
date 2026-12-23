import {
  and,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  sql,
} from "drizzle-orm";

import type { Database } from "../db";
import {
  rmReferences,
  rmResourceGroups,
  rmResources,
} from "../db/platform-schema";
import {
  resourceConnections as legacyConnections,
  deployments as legacyDeployments,
  deployDomains as legacyDomains,
  projects as legacyProjects,
  resources as legacyResources,
  deployTargets as legacyTargets,
} from "../db/schema";
import { BACKFILL_CALLER, type LegacySnapshot } from "./backfill";
import type { ChangeSet, ExistingRegistry } from "./backfill-diff";

/** cloud-core exports `Database` but not its transaction handle; derive it. */
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Selects named columns only. A credential column is never read, so nothing
 * downstream can copy one: moving secrets is plan 039 P3, not this.
 */
export async function readLegacySnapshot(
  db: Database,
): Promise<LegacySnapshot> {
  const [
    projectRows,
    targetRows,
    domainRows,
    resourceRows,
    connectionRows,
    deploymentRows,
  ] = await Promise.all([
    db
      .select({ id: legacyProjects.id, slug: legacyProjects.slug })
      .from(legacyProjects),
    db
      .select({
        id: legacyTargets.id,
        projectId: legacyTargets.projectId,
        name: legacyTargets.name,
        repoOwner: legacyTargets.repoOwner,
        repoName: legacyTargets.repoName,
        productionBranch: legacyTargets.productionBranch,
        rootDirectory: legacyTargets.rootDirectory,
        framework: legacyTargets.framework,
        builder: legacyTargets.builder,
        runtime: legacyTargets.runtime,
        runtimeVersion: legacyTargets.runtimeVersion,
        installCommand: legacyTargets.installCommand,
        buildCommand: legacyTargets.buildCommand,
        startCommand: legacyTargets.startCommand,
        dockerfilePath: legacyTargets.dockerfilePath,
        healthPath: legacyTargets.healthPath,
        healthTimeoutMs: legacyTargets.healthTimeoutMs,
        memoryReservationMb: legacyTargets.memoryReservationMb,
        memoryLimitMb: legacyTargets.memoryLimitMb,
        cpuLimit: legacyTargets.cpuLimit,
        autoDeploy: legacyTargets.autoDeploy,
        previewDeploys: legacyTargets.previewDeploys,
        productionTrigger: legacyTargets.productionTrigger,
        pausedAt: legacyTargets.pausedAt,
      })
      .from(legacyTargets),
    db
      .select({
        id: legacyDomains.id,
        targetId: legacyDomains.targetId,
        hostname: legacyDomains.hostname,
        mode: legacyDomains.mode,
        origin: legacyDomains.origin,
        isPrimary: legacyDomains.isPrimary,
        redirectTo: legacyDomains.redirectTo,
        status: legacyDomains.status,
      })
      .from(legacyDomains)
      .where(isNull(legacyDomains.retiredAt)),
    db
      .select({
        id: legacyResources.id,
        kind: legacyResources.kind,
        name: legacyResources.name,
        namespaceId: legacyResources.namespaceId,
        dbName: legacyResources.dbName,
        username: legacyResources.username,
        bucket: legacyResources.bucket,
        meiliApiKeyUid: legacyResources.meiliApiKeyUid,
      })
      .from(legacyResources)
      .where(isNull(legacyResources.deletedAt)),
    db
      .select({
        resourceId: legacyConnections.resourceId,
        projectId: legacyConnections.projectId,
        scopes: legacyConnections.scopes,
        environmentId: legacyConnections.environmentId,
        envPrefix: legacyConnections.envPrefix,
      })
      .from(legacyConnections),
    db.select({ total: count() }).from(legacyDeployments),
  ]);

  return {
    projects: projectRows,
    targets: targetRows,
    domains: domainRows,
    resources: resourceRows,
    connections: connectionRows,
    deploymentCount: deploymentRows[0]?.total ?? 0,
  };
}

export async function readExistingRegistry(
  db: Database,
): Promise<ExistingRegistry> {
  const [groups, resources, deleted, references] = await Promise.all([
    db
      .select()
      .from(rmResourceGroups)
      .where(isNull(rmResourceGroups.deletedAt)),
    db.select().from(rmResources).where(isNull(rmResources.deletedAt)),
    db
      .select({
        backingType: rmResources.backingType,
        backingId: rmResources.backingId,
      })
      .from(rmResources)
      .where(isNotNull(rmResources.deletedAt)),
    db.select().from(rmReferences),
  ]);
  const softDeletedKeys = new Set<string>();
  for (const row of deleted) {
    if (row.backingType !== null && row.backingId !== null) {
      softDeletedKeys.add(`${row.backingType}:${row.backingId}`);
    }
  }
  return { groups, resources, references, softDeletedKeys };
}

/**
 * One transaction: a half-applied backfill would leave a group with some of its
 * resources, which is the state the completeness check exists to rule out.
 */
export async function applyChangeSet(
  db: Database,
  changes: ChangeSet,
  existing: ExistingRegistry,
): Promise<void> {
  await db.transaction(async (tx) => {
    const now = new Date();
    const groupIds = new Map(existing.groups.map((g) => [g.name, g.id]));
    const resourceIds = new Map<string, string>();
    for (const row of existing.resources) {
      if (row.backingType !== null && row.backingId !== null) {
        resourceIds.set(`${row.backingType}:${row.backingId}`, row.id);
      }
    }

    for (const group of changes.createGroups) {
      const [row] = await tx
        .insert(rmResourceGroups)
        .values({
          name: group.name,
          tags: group.tags,
          createdBy: BACKFILL_CALLER,
          lastModifiedBy: BACKFILL_CALLER,
        })
        .returning({ id: rmResourceGroups.id });
      if (!row) throw new Error(`Failed to insert group ${group.name}`);
      groupIds.set(group.name, row.id);
    }
    for (const update of changes.updateGroups) {
      await tx
        .update(rmResourceGroups)
        .set({
          tags: update.desired.tags,
          etag: sql`${rmResourceGroups.etag} + 1`,
          lastModifiedAt: now,
          lastModifiedBy: BACKFILL_CALLER,
        })
        .where(eq(rmResourceGroups.id, update.id));
    }

    if (changes.deleteReferences.length > 0) {
      await tx.delete(rmReferences).where(
        inArray(
          rmReferences.id,
          changes.deleteReferences.map((r) => r.id),
        ),
      );
    }

    for (const retire of changes.retireResources) {
      await tx
        .update(rmResources)
        .set({
          deletedAt: now,
          etag: sql`${rmResources.etag} + 1`,
          lastModifiedAt: now,
          lastModifiedBy: BACKFILL_CALLER,
        })
        .where(eq(rmResources.id, retire.id));
      resourceIds.delete(retire.key);
    }

    const groupId = (name: string): string => {
      const id = groupIds.get(name);
      if (id === undefined) throw new Error(`Unknown group ${name}`);
      return id;
    };
    const parentId = (key: string | null): string | null => {
      if (key === null) return null;
      const id = resourceIds.get(key);
      if (id === undefined) throw new Error(`Unknown parent ${key}`);
      return id;
    };

    for (const { id, desired } of changes.updateResources) {
      await tx
        .update(rmResources)
        .set({
          groupId: groupId(desired.group),
          type: desired.type,
          name: desired.name,
          parentId: parentId(desired.parentKey),
          physicalName: desired.physicalName,
          properties: desired.properties,
          tags: desired.tags,
          etag: sql`${rmResources.etag} + 1`,
          lastModifiedAt: now,
          lastModifiedBy: BACKFILL_CALLER,
        })
        .where(eq(rmResources.id, id));
    }

    for (const resource of changes.createResources) {
      const [row] = await tx
        .insert(rmResources)
        .values({
          groupId: groupId(resource.group),
          type: resource.type,
          name: resource.name,
          parentId: parentId(resource.parentKey),
          physicalName: resource.physicalName,
          properties: resource.properties,
          tags: resource.tags,
          backingType: resource.backingType,
          backingId: resource.backingId,
          createdBy: BACKFILL_CALLER,
          lastModifiedBy: BACKFILL_CALLER,
        })
        .returning({ id: rmResources.id });
      if (!row) throw new Error(`Failed to insert ${resource.key}`);
      resourceIds.set(resource.key, row.id);
    }

    for (const edge of changes.createReferences) {
      const from = resourceIds.get(edge.fromKey);
      const to = resourceIds.get(edge.toKey);
      if (from === undefined || to === undefined) {
        throw new Error(
          `Unresolved reference ${edge.fromKey} -> ${edge.toKey}`,
        );
      }
      await tx.insert(rmReferences).values({
        fromResourceId: from,
        toResourceId: to,
        kind: edge.kind,
        envPrefix: edge.envPrefix,
        scope: edge.scope,
        createdBy: BACKFILL_CALLER,
      });
    }
  });
}

export interface RollbackCounts {
  references: number;
  resources: number;
  groups: number;
  /** Backfill-created rows someone else has edited since; they go too. */
  editedSince: number;
}

async function countRollback(
  db: Database | Transaction,
): Promise<RollbackCounts> {
  const [references] = await db
    .select({ total: count() })
    .from(rmReferences)
    .where(eq(rmReferences.createdBy, BACKFILL_CALLER));
  const [resources] = await db
    .select({ total: count() })
    .from(rmResources)
    .where(eq(rmResources.createdBy, BACKFILL_CALLER));
  const [edited] = await db
    .select({ total: count() })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.createdBy, BACKFILL_CALLER),
        ne(rmResources.lastModifiedBy, BACKFILL_CALLER),
      ),
    );
  // Mirrors rollbackBackfill: a group survives while a resource someone else
  // created still lives in it.
  const [groups] = await db
    .select({ total: count() })
    .from(rmResourceGroups)
    .where(
      and(
        eq(rmResourceGroups.createdBy, BACKFILL_CALLER),
        notExists(
          db
            .select({ one: sql`1` })
            .from(rmResources)
            .where(
              and(
                eq(rmResources.groupId, rmResourceGroups.id),
                ne(rmResources.createdBy, BACKFILL_CALLER),
              ),
            ),
        ),
      ),
    );
  return {
    references: references?.total ?? 0,
    resources: resources?.total ?? 0,
    groups: groups?.total ?? 0,
    editedSince: edited?.total ?? 0,
  };
}

export function planRollback(db: Database): Promise<RollbackCounts> {
  return countRollback(db);
}

/**
 * Deletes everything with `created_by = 'backfill'`. A group is kept when a
 * resource someone else created still lives in it.
 */
export async function rollbackBackfill(db: Database): Promise<RollbackCounts> {
  return db.transaction(async (tx) => {
    const counts = await countRollback(tx);
    await tx
      .delete(rmReferences)
      .where(eq(rmReferences.createdBy, BACKFILL_CALLER));
    await tx
      .delete(rmResources)
      .where(eq(rmResources.createdBy, BACKFILL_CALLER));
    await tx
      .delete(rmResourceGroups)
      .where(
        and(
          eq(rmResourceGroups.createdBy, BACKFILL_CALLER),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(rmResources)
              .where(eq(rmResources.groupId, rmResourceGroups.id)),
          ),
        ),
      );
    return counts;
  });
}
