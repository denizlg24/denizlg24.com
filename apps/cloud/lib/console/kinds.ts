import {
  formatResourceId,
  type ParsedResourceId,
  parentResourceType,
  parseResourceId,
  type ResourceProvider,
  type ResourceType,
  resourceTypeProvider,
} from "@repo/schemas/platform";

/** The group page's list sections, in display order. */
export const KINDS = [
  "sites",
  "data",
  "storage",
  "search",
  "vault",
  "identity",
  "network",
  "external",
  "scheduler",
] as const;
export type Kind = (typeof KINDS)[number];

const KIND_BY_PROVIDER: Record<ResourceProvider, Kind> = {
  "Deniz.Web": "sites",
  "Deniz.Data": "data",
  "Deniz.Storage": "storage",
  "Deniz.Search": "search",
  "Deniz.KeyVault": "vault",
  "Deniz.Identity": "identity",
  "Deniz.Network": "network",
  "Deniz.External": "external",
  "Deniz.Scheduler": "scheduler",
};

export const KIND_LABEL: Record<Kind, string> = {
  sites: "Sites",
  data: "Data",
  storage: "Storage",
  search: "Search",
  vault: "Vault",
  identity: "Identity",
  network: "Network",
  external: "External",
  scheduler: "Scheduler",
};

export function kindOf(type: ResourceType): Kind {
  return KIND_BY_PROVIDER[resourceTypeProvider(type)];
}

export const PROVIDER_LABEL: Record<ResourceProvider, string> = {
  "Deniz.Web": "Web",
  "Deniz.Data": "Data",
  "Deniz.Storage": "Storage",
  "Deniz.Search": "Search",
  "Deniz.KeyVault": "Key Vault",
  "Deniz.Identity": "Identity",
  "Deniz.Network": "Network",
  "Deniz.External": "External",
  "Deniz.Scheduler": "Scheduler",
};

export const TYPE_LABEL: Record<ResourceType, string> = {
  "Deniz.Web/sites": "site",
  "Deniz.Web/sites/slots": "slot",
  "Deniz.Web/sites/deployments": "deployment",
  "Deniz.Web/sites/settings": "settings",
  "Deniz.Web/sites/domains": "domain",
  "Deniz.Data/postgresDatabases": "postgres",
  "Deniz.Data/mongoDatabases": "mongo",
  "Deniz.Data/redisCaches": "redis",
  "Deniz.Storage/buckets": "bucket",
  "Deniz.Search/meiliIndexes": "search index",
  "Deniz.Search/meiliIndexes/sources": "index source",
  "Deniz.KeyVault/vaults": "vault",
  "Deniz.KeyVault/vaults/secrets": "secret",
  "Deniz.KeyVault/vaults/keys": "key",
  "Deniz.Identity/managedIdentities": "managed identity",
  "Deniz.Identity/servicePrincipals": "service principal",
  "Deniz.Network/dnsRecords": "dns record",
  "Deniz.External/endpoints": "endpoint",
  "Deniz.Scheduler/jobs": "job",
  "Deniz.Scheduler/schedulers": "scheduler",
};

/**
 * Map lanes, left to right. External endpoints sit with the sites because in
 * the registry they are consumers (the `from` end of a connection): a lane of
 * their own on the far right would draw every one of their edges backwards
 * across the vault lane.
 */
export const LANES = ["consumers", "data", "secrets"] as const;
export type Lane = (typeof LANES)[number];

export const LANE_OF_KIND: Record<Kind, Lane> = {
  sites: "consumers",
  external: "consumers",
  scheduler: "consumers",
  data: "data",
  storage: "data",
  search: "data",
  vault: "secrets",
  identity: "secrets",
  network: "secrets",
};

/**
 * A kind's map column. Jobs get a column of their own left of the consumers,
 * so the edge to the site a job calls runs forward instead of arcing inside
 * one column; it shows only in groups that have jobs.
 */
export function laneOf(kind: Kind): number {
  return kind === "scheduler" ? -1 : LANES.indexOf(LANE_OF_KIND[kind]);
}

/** Walks a child id up to the top-level resource that owns it. */
export function topLevelOf(parsed: ParsedResourceId): ParsedResourceId {
  let type = parsed.type;
  for (let parent = parentResourceType(type); parent; ) {
    type = parent;
    parent = parentResourceType(type);
  }
  return { group: parsed.group, type, names: parsed.names.slice(0, 1) };
}

/** The top-level resource id an id belongs to; null for a malformed id. */
export function topLevelId(id: string): string | null {
  const parsed = parseResourceId(id);
  return parsed ? formatResourceId(topLevelOf(parsed)) : null;
}
