import {
  formatGroupId,
  formatResourceId,
  type Lock,
  type LockLevel,
  lockSchema,
  type ParsedResourceId,
  type PlatformCaller,
  parentResourceType,
  resourceTypeSchema,
} from "@repo/schemas/platform";
import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";

import type { Database } from "../db";
import {
  type RmLockRow,
  rmLocks,
  rmResourceGroups,
  rmResources,
} from "../db/platform-schema";
import { ConflictError, NotFoundError } from "../errors";
import { recordActivity } from "./activity";
import type { Executor } from "./executor";
import { findGroupRow, findResourceRecord, recordSource } from "./registry";

/** `write` is any PUT/PATCH; `delete` is a delete or purge. */
export type LockedVerb = "write" | "delete";

export interface BlockingLock {
  level: LockLevel;
  /** Group id or resource id the lock is attached to. */
  scope: string;
}

export interface ResolvedScope {
  groupId: string;
  /** Live rows from the outermost down to the target, where they exist. */
  resources: { id: string; path: string }[];
}

async function liveGroupId(
  executor: Executor,
  group: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ id: rmResourceGroups.id })
    .from(rmResourceGroups)
    .where(
      and(eq(rmResourceGroups.name, group), isNull(rmResourceGroups.deletedAt)),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The rows whose locks apply to `target`: its group, its parent and itself.
 * A target that does not exist yet still inherits from what does. Null when
 * the group is gone, which the write itself reports as a 404.
 */
export async function resolveScope(
  executor: Executor,
  group: string,
  target: ParsedResourceId | null,
  deleted = false,
): Promise<ResolvedScope | null> {
  const liveness = deleted
    ? isNotNull(rmResources.deletedAt)
    : isNull(rmResources.deletedAt);
  const groupId = await liveGroupId(executor, group);
  if (groupId === null) return null;
  const resources: ResolvedScope["resources"] = [];
  if (target !== null) {
    const [topName, childName] = target.names;
    const topType = parentResourceType(target.type) ?? target.type;
    const [top] = await executor
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(
        and(
          eq(rmResources.groupId, groupId),
          eq(rmResources.type, topType),
          eq(rmResources.name, topName ?? ""),
          isNull(rmResources.parentId),
          liveness,
        ),
      )
      .limit(1);
    if (top) {
      resources.push({
        id: top.id,
        path: formatResourceId({
          group,
          type: topType,
          names: [topName ?? ""],
        }),
      });
      if (childName !== undefined) {
        const [child] = await executor
          .select({ id: rmResources.id })
          .from(rmResources)
          .where(
            and(
              eq(rmResources.parentId, top.id),
              eq(rmResources.type, target.type),
              eq(rmResources.name, childName),
              liveness,
            ),
          )
          .limit(1);
        if (child) {
          resources.push({ id: child.id, path: formatResourceId(target) });
        }
      }
    }
  }
  return { groupId, resources };
}

/** The first lock that forbids `verb`, or null. ReadOnly forbids both verbs. */
export async function findBlockingLock(
  executor: Executor,
  group: string,
  target: ParsedResourceId | null,
  verb: LockedVerb,
  deleted = false,
): Promise<BlockingLock | null> {
  const scope = await resolveScope(executor, group, target, deleted);
  if (scope === null) return null;
  const resourceIds = scope.resources.map((entry) => entry.id);
  const rows = await executor
    .select()
    .from(rmLocks)
    .where(
      or(
        eq(rmLocks.scopeGroupId, scope.groupId),
        resourceIds.length > 0
          ? inArray(rmLocks.scopeResourceId, resourceIds)
          : undefined,
      ),
    );
  const blocking = rows.filter(
    (row) => row.level === "ReadOnly" || verb === "delete",
  );
  const first = blocking.find((row) => row.level === "ReadOnly") ?? blocking[0];
  if (!first) return null;
  const path =
    first.scopeGroupId !== null
      ? formatGroupId(group)
      : (scope.resources.find((entry) => entry.id === first.scopeResourceId)
          ?.path ?? formatGroupId(group));
  return { level: first.level, scope: path };
}

export class ResourceLockedError extends ConflictError {
  constructor(readonly lock: BlockingLock) {
    super(`${lock.scope} is locked (${lock.level})`, "RESOURCE_LOCKED");
  }
}

export async function assertNotLocked(
  executor: Executor,
  group: string,
  target: ParsedResourceId | null,
  verb: LockedVerb,
  deleted = false,
): Promise<void> {
  const lock = await findBlockingLock(executor, group, target, verb, deleted);
  if (lock) throw new ResourceLockedError(lock);
}

export interface LockScope {
  group: string;
  /** Absent for a group-scope lock. */
  resource?: ParsedResourceId;
}

async function scopeId(
  executor: Executor,
  scope: LockScope,
): Promise<{ groupId: string | null; resourceId: string | null; id: string }> {
  const group = await findGroupRow(executor, scope.group);
  if (!scope.resource) {
    return {
      groupId: group.id,
      resourceId: null,
      id: formatGroupId(scope.group),
    };
  }
  const record = await findResourceRecord(executor, scope.resource);
  return {
    groupId: null,
    resourceId: record.row.id,
    id: formatResourceId(scope.resource),
  };
}

function toLock(row: RmLockRow, scope: string): Lock {
  return lockSchema.parse({
    id: row.id,
    scope,
    level: row.level,
    notes: row.notes,
    systemData: {
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
      lastModifiedAt: row.lastModifiedAt.toISOString(),
      lastModifiedBy: row.lastModifiedBy,
    },
  });
}

/** Create the lock, or update its notes when the level is already held. */
export async function putLock(
  db: Database,
  scope: LockScope,
  level: LockLevel,
  notes: string | null,
  caller: PlatformCaller,
): Promise<{ lock: Lock; created: boolean }> {
  return db.transaction(async (tx) => {
    const target = await scopeId(tx, scope);
    const [existing] = await tx
      .select()
      .from(rmLocks)
      .where(
        and(
          target.groupId
            ? eq(rmLocks.scopeGroupId, target.groupId)
            : eq(rmLocks.scopeResourceId, target.resourceId ?? ""),
          eq(rmLocks.level, level),
        ),
      )
      .limit(1);
    const now = new Date();
    let row: RmLockRow | undefined;
    if (existing) {
      [row] = await tx
        .update(rmLocks)
        .set({ notes, lastModifiedAt: now, lastModifiedBy: caller })
        .where(eq(rmLocks.id, existing.id))
        .returning();
    } else {
      [row] = await tx
        .insert(rmLocks)
        .values({
          scopeGroupId: target.groupId,
          scopeResourceId: target.resourceId,
          level,
          notes,
          createdBy: caller,
          lastModifiedBy: caller,
        })
        .returning();
    }
    if (!row) throw new Error("Failed to save lock");
    await recordActivity(tx, {
      caller,
      action: `locks/${level}/put`,
      resourceId: scope.resource ? target.id : null,
      group: scope.group,
      beforeEtag: null,
      afterEtag: null,
      operationId: null,
    });
    return { lock: toLock(row, target.id), created: !existing };
  });
}

export async function deleteLock(
  db: Database,
  scope: LockScope,
  level: LockLevel,
  caller: PlatformCaller,
): Promise<void> {
  await db.transaction(async (tx) => {
    const target = await scopeId(tx, scope);
    const removed = await tx
      .delete(rmLocks)
      .where(
        and(
          target.groupId
            ? eq(rmLocks.scopeGroupId, target.groupId)
            : eq(rmLocks.scopeResourceId, target.resourceId ?? ""),
          eq(rmLocks.level, level),
        ),
      )
      .returning({ id: rmLocks.id });
    if (removed.length === 0) {
      throw new NotFoundError(
        `${target.id} has no ${level} lock`,
        "LOCK_NOT_FOUND",
      );
    }
    await recordActivity(tx, {
      caller,
      action: `locks/${level}/delete`,
      resourceId: scope.resource ? target.id : null,
      group: scope.group,
      beforeEtag: null,
      afterEtag: null,
      operationId: null,
    });
  });
}

/** Locks held directly on one scope. */
export async function listScopeLocks(
  db: Database,
  scope: LockScope,
): Promise<Lock[]> {
  const target = await scopeId(db, scope);
  const rows = await db
    .select()
    .from(rmLocks)
    .where(
      target.groupId
        ? eq(rmLocks.scopeGroupId, target.groupId)
        : eq(rmLocks.scopeResourceId, target.resourceId ?? ""),
    )
    .orderBy(asc(rmLocks.level));
  return rows.map((row) => toLock(row, target.id));
}

/** Every lock in a group: on the group itself and on each of its resources. */
export async function listGroupLocks(
  db: Database,
  group: string,
): Promise<Lock[]> {
  const groupRow = await findGroupRow(db, group);
  const rows = await db
    .select()
    .from(rmLocks)
    .where(
      or(
        eq(rmLocks.scopeGroupId, groupRow.id),
        inArray(
          rmLocks.scopeResourceId,
          db
            .select({ id: rmResources.id })
            .from(rmResources)
            .where(eq(rmResources.groupId, groupRow.id)),
        ),
      ),
    )
    .orderBy(asc(rmLocks.createdAt), asc(rmLocks.id));

  const resourceIds = rows.flatMap((row) =>
    row.scopeResourceId === null ? [] : [row.scopeResourceId],
  );
  const records =
    resourceIds.length === 0
      ? []
      : await recordSource(db).where(inArray(rmResources.id, resourceIds));
  const idOf = new Map(
    records.map((record) => {
      const type = resourceTypeSchema.parse(record.row.type);
      return [
        record.row.id,
        formatResourceId({
          group,
          type,
          names:
            record.parentName === null
              ? [record.row.name]
              : [record.parentName, record.row.name],
        }),
      ];
    }),
  );
  return rows.flatMap((row) => {
    if (row.scopeGroupId !== null) {
      return [toLock(row, formatGroupId(group))];
    }
    const id = row.scopeResourceId ? idOf.get(row.scopeResourceId) : undefined;
    return id ? [toLock(row, id)] : [];
  });
}
