import {
  formatGroupId,
  formatResourceId,
  type Lock,
  type ParsedResourceId,
  parentResourceType,
  parseResourceId,
  type ResourceType,
  SOFT_DELETE_RETENTION_DAYS,
} from "@repo/schemas/platform";

/**
 * The scopes whose locks apply to a resource: the resource itself, every
 * resource above it, then its group. Ordered nearest first.
 */
export function lockScopes(id: string): string[] {
  const parsed = parseResourceId(id);
  if (!parsed) return [];
  const scopes: string[] = [];
  let current: ParsedResourceId | null = parsed;
  while (current) {
    scopes.push(formatResourceId(current));
    const parentType: ResourceType | null = parentResourceType(current.type);
    current = parentType
      ? {
          group: parsed.group,
          type: parentType,
          names: current.names.slice(0, -1),
        }
      : null;
  }
  scopes.push(formatGroupId(parsed.group));
  return scopes;
}

/**
 * Locks that stop a delete of `id`: any level on the resource, an ancestor or
 * the group, nearest scope first. Both levels block a delete.
 */
export function blockingLocks(locks: readonly Lock[], id: string): Lock[] {
  const scopes = lockScopes(id);
  return locks
    .filter((lock) => scopes.includes(lock.scope))
    .sort(
      (a, b) =>
        scopes.indexOf(a.scope) - scopes.indexOf(b.scope) ||
        a.level.localeCompare(b.level),
    );
}

const SOFT_DELETED: readonly ResourceType[] = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
];

/** Types the console can delete; vaults and read-only types have no route. */
const DELETABLE: readonly ResourceType[] = [
  "Deniz.Web/sites",
  "Deniz.Web/sites/domains",
  "Deniz.Web/sites/settings",
  ...SOFT_DELETED,
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults/secrets",
  "Deniz.Scheduler/jobs",
];

export function isDeletable(type: ResourceType): boolean {
  return DELETABLE.includes(type);
}

/**
 * Days a delete leaves the resource recoverable: data resources keep the
 * platform's retention, a secret its vault's; null deletes outright.
 */
export function retentionDays(
  type: ResourceType,
  vaultRetentionDays: number | null = null,
): number | null {
  if (SOFT_DELETED.includes(type)) return SOFT_DELETE_RETENTION_DAYS;
  if (type === "Deniz.KeyVault/vaults/secrets") return vaultRetentionDays;
  return null;
}
