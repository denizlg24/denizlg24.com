import type { ResourceConnectionScope } from "@repo/schemas/cloud";
import type { Tags } from "@repo/schemas/platform";

import {
  BACKFILL_CALLER,
  type DesiredGroup,
  type DesiredReference,
  type DesiredRegistry,
  type DesiredResource,
  edgeKey,
} from "./backfill";

export interface ExistingGroup {
  id: string;
  name: string;
  tags: Tags;
  createdBy: string;
  lastModifiedBy: string;
}

export interface ExistingResource {
  id: string;
  groupId: string;
  type: string;
  name: string;
  parentId: string | null;
  physicalName: string | null;
  properties: Record<string, unknown>;
  tags: Tags;
  backingType: string | null;
  backingId: string | null;
  createdBy: string;
  lastModifiedBy: string;
}

export interface ExistingReference {
  id: string;
  fromResourceId: string;
  toResourceId: string;
  kind: string;
  envPrefix: string;
  scope: ResourceConnectionScope;
  createdBy: string;
}

export interface ExistingRegistry {
  groups: ExistingGroup[];
  resources: ExistingResource[];
  references: ExistingReference[];
  /**
   * Backing keys of soft-deleted rows. Their legacy rows stay live until
   * purge, so without this a re-run would mint a second row for them.
   */
  softDeletedKeys?: ReadonlySet<string>;
}

export interface ChangeSet {
  createGroups: DesiredGroup[];
  updateGroups: { id: string; desired: DesiredGroup }[];
  retireResources: { id: string; key: string }[];
  updateResources: { id: string; desired: DesiredResource }[];
  /** Parents before children. */
  createResources: DesiredResource[];
  deleteReferences: { id: string }[];
  createReferences: DesiredReference[];
  /** Differences left alone because something other than the backfill wrote the row. */
  skipped: string[];
  /** Writes that would violate a uniqueness rule; these block `--execute`. */
  conflicts: string[];
}

export function countChanges(changes: ChangeSet): number {
  return (
    changes.createGroups.length +
    changes.updateGroups.length +
    changes.retireResources.length +
    changes.updateResources.length +
    changes.createResources.length +
    changes.deleteReferences.length +
    changes.createReferences.length
  );
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function resourceKeyOf(row: ExistingResource): string | null {
  return row.backingType !== null && row.backingId !== null
    ? `${row.backingType}:${row.backingId}`
    : null;
}

const ownedByBackfill = (row: { createdBy: string; lastModifiedBy: string }) =>
  row.createdBy === BACKFILL_CALLER && row.lastModifiedBy === BACKFILL_CALLER;

/**
 * What it takes to make the registry match the plan. Rows the backfill did not
 * write are never modified: a difference on one is reported under `skipped`.
 * A second run over unchanged inputs yields an empty change set.
 */
export function diffRegistry(
  desired: DesiredRegistry,
  existing: ExistingRegistry,
): ChangeSet {
  const changes: ChangeSet = {
    createGroups: [],
    updateGroups: [],
    retireResources: [],
    updateResources: [],
    createResources: [],
    deleteReferences: [],
    createReferences: [],
    skipped: [],
    conflicts: [],
  };

  const groupByName = new Map(existing.groups.map((g) => [g.name, g]));
  const groupNameById = new Map(existing.groups.map((g) => [g.id, g.name]));
  for (const group of desired.groups) {
    const current = groupByName.get(group.name);
    if (!current) {
      changes.createGroups.push(group);
    } else if (stableJson(current.tags) !== stableJson(group.tags)) {
      if (ownedByBackfill(current)) {
        changes.updateGroups.push({ id: current.id, desired: group });
      } else {
        changes.skipped.push(
          `Group ${group.name} tags differ but it was not written by the backfill`,
        );
      }
    }
  }

  const existingByKey = new Map<string, ExistingResource>();
  for (const row of existing.resources) {
    const key = resourceKeyOf(row);
    if (key !== null) existingByKey.set(key, row);
  }
  const desiredByKey = new Map(desired.resources.map((r) => [r.key, r]));

  const idByKey = new Map<string, string>();
  for (const [key, row] of existingByKey) idByKey.set(key, row.id);

  const slot = (
    group: string | undefined,
    type: string,
    name: string,
    parent: string | null,
  ) => `${group ?? "?"}|${type}|${name}|${parent ?? ""}`;

  const foreignSlots = new Set<string>();
  for (const row of existing.resources) {
    const key = resourceKeyOf(row);
    const tracked = key !== null && desiredByKey.has(key);
    const retiring =
      key !== null &&
      !desiredByKey.has(key) &&
      row.createdBy === BACKFILL_CALLER;
    if (tracked || retiring) continue;
    foreignSlots.add(
      slot(groupNameById.get(row.groupId), row.type, row.name, row.parentId),
    );
  }

  for (const row of existing.resources) {
    const key = resourceKeyOf(row);
    if (
      key !== null &&
      !desiredByKey.has(key) &&
      row.createdBy === BACKFILL_CALLER
    ) {
      changes.retireResources.push({ id: row.id, key });
    }
  }

  const fresh: DesiredResource[] = [];
  for (const want of desired.resources) {
    const current = existingByKey.get(want.key);
    const parentId =
      want.parentKey === null ? null : (idByKey.get(want.parentKey) ?? null);
    const wantedSlot = slot(want.group, want.type, want.name, parentId);

    if (!current) {
      if (existing.softDeletedKeys?.has(want.key)) {
        changes.skipped.push(
          `${want.group}: ${want.type} ${want.name} is soft-deleted; recover or purge it`,
        );
        continue;
      }
      if (foreignSlots.has(wantedSlot)) {
        changes.conflicts.push(
          `${want.group}: ${want.type} ${want.name} already exists and was not written by the backfill`,
        );
        continue;
      }
      fresh.push(want);
      continue;
    }

    const same =
      groupNameById.get(current.groupId) === want.group &&
      current.type === want.type &&
      current.name === want.name &&
      current.parentId === parentId &&
      current.physicalName === want.physicalName &&
      stableJson(current.tags) === stableJson(want.tags) &&
      stableJson(current.properties) === stableJson(want.properties);
    if (same) continue;

    if (!ownedByBackfill(current)) {
      changes.skipped.push(
        `${want.group}: ${want.type} ${want.name} differs but was not last written by the backfill`,
      );
    } else if (foreignSlots.has(wantedSlot)) {
      changes.conflicts.push(
        `${want.group}: ${want.type} ${want.name} would collide with an existing resource`,
      );
    } else {
      changes.updateResources.push({ id: current.id, desired: want });
    }
  }

  const freshKeys = new Set(fresh.map((r) => r.key));
  const emitted = new Set<string>();
  const emit = (resource: DesiredResource) => {
    if (emitted.has(resource.key)) return;
    if (resource.parentKey !== null && freshKeys.has(resource.parentKey)) {
      const parent = desiredByKey.get(resource.parentKey);
      if (parent) emit(parent);
    }
    emitted.add(resource.key);
    changes.createResources.push(resource);
  };
  for (const resource of fresh) emit(resource);

  const keyById = new Map<string, string>();
  for (const [key, row] of existingByKey) keyById.set(row.id, key);

  const wantedEdges = new Map(desired.references.map((e) => [edgeKey(e), e]));
  const presentEdges = new Set<string>();
  for (const edge of existing.references) {
    // The vault import writes `setting` edges under the same caller.
    if (edge.createdBy !== BACKFILL_CALLER || edge.kind !== "connection") {
      continue;
    }
    const fromKey = keyById.get(edge.fromResourceId);
    const toKey = keyById.get(edge.toResourceId);
    const id =
      fromKey !== undefined && toKey !== undefined
        ? edgeKey({
            fromKey,
            toKey,
            kind: "connection",
            envPrefix: edge.envPrefix,
            scope: edge.scope,
          })
        : null;
    if (
      id === null ||
      !wantedEdges.has(id) ||
      presentEdges.has(id)
    ) {
      changes.deleteReferences.push({ id: edge.id });
    } else {
      presentEdges.add(id);
    }
  }
  for (const [id, edge] of wantedEdges) {
    if (!presentEdges.has(id)) changes.createReferences.push(edge);
  }

  return changes;
}
