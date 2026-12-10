import { z } from "zod";

import {
  childResourceNameSchema,
  groupNameSchema,
  resourceNameSchema,
} from "./common";

export const RESOURCE_PROVIDERS = [
  "Deniz.Web",
  "Deniz.Data",
  "Deniz.Storage",
  "Deniz.Search",
  "Deniz.KeyVault",
  "Deniz.Identity",
  "Deniz.Network",
  "Deniz.External",
  "Deniz.Scheduler",
] as const;
export type ResourceProvider = (typeof RESOURCE_PROVIDERS)[number];

export const RESOURCE_TYPES = [
  "Deniz.Web/sites",
  "Deniz.Web/sites/slots",
  "Deniz.Web/sites/deployments",
  "Deniz.Web/sites/settings",
  "Deniz.Web/sites/domains",
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.Search/meiliIndexes/sources",
  "Deniz.KeyVault/vaults",
  "Deniz.KeyVault/vaults/secrets",
  "Deniz.KeyVault/vaults/keys",
  "Deniz.Identity/managedIdentities",
  "Deniz.Identity/servicePrincipals",
  "Deniz.Network/dnsRecords",
  "Deniz.External/endpoints",
  "Deniz.Scheduler/jobs",
  "Deniz.Scheduler/schedulers",
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];
export const resourceTypeSchema = z.enum(RESOURCE_TYPES);

const TYPE_SET: ReadonlySet<string> = new Set(RESOURCE_TYPES);
const PROVIDER_SET: ReadonlySet<string> = new Set(RESOURCE_PROVIDERS);

export function isResourceType(value: string): value is ResourceType {
  return TYPE_SET.has(value);
}

function isResourceProvider(value: string): value is ResourceProvider {
  return PROVIDER_SET.has(value);
}

/** `Deniz.Web/sites/domains` -> `["sites", "domains"]`. */
export function resourceTypeSegments(type: ResourceType): string[] {
  return type.split("/").slice(1);
}

export function resourceTypeProvider(type: ResourceType): ResourceProvider {
  const provider = type.split("/")[0] ?? "";
  if (!isResourceProvider(provider)) {
    throw new Error(`Unknown provider in resource type ${type}`);
  }
  return provider;
}

/** Number of name segments an id of this type carries; one means top level. */
export function resourceTypeDepth(type: ResourceType): number {
  return resourceTypeSegments(type).length;
}

export function isChildResourceType(type: ResourceType): boolean {
  return resourceTypeDepth(type) > 1;
}

/** The type of the resource that owns a child type, or null for top level. */
export function parentResourceType(type: ResourceType): ResourceType | null {
  const segments = type.split("/");
  if (segments.length <= 2) return null;
  const parent = segments.slice(0, -1).join("/");
  return isResourceType(parent) ? parent : null;
}

export interface ParsedResourceId {
  group: string;
  type: ResourceType;
  /** One name per type segment, outermost first. */
  names: string[];
}

export function formatGroupId(group: string): string {
  return `/resourceGroups/${group}`;
}

export function parseGroupId(id: string): string | null {
  const match = /^\/resourceGroups\/([^/]+)$/.exec(id);
  const group = match?.[1];
  return group !== undefined && groupNameSchema.safeParse(group).success
    ? group
    : null;
}

export function formatResourceId(input: ParsedResourceId): string {
  const segments = resourceTypeSegments(input.type);
  if (segments.length !== input.names.length) {
    throw new Error(
      `${input.type} needs ${segments.length} name(s), got ${input.names.length}`,
    );
  }
  const path = segments
    .map((segment, index) => `${segment}/${input.names[index]}`)
    .join("/");
  return `/resourceGroups/${input.group}/providers/${resourceTypeProvider(input.type)}/${path}`;
}

/**
 * Returns null rather than throwing: an id comes off the wire and malformed
 * ones are an input error, not a bug.
 */
export function parseResourceId(id: string): ParsedResourceId | null {
  const parts = id.split("/");
  // ["", "resourceGroups", group, "providers", provider, type, name, ...]
  if (parts.length < 7 || parts[0] !== "" || parts[1] !== "resourceGroups") {
    return null;
  }
  const [, , group, providers, provider, ...rest] = parts;
  if (providers !== "providers" || group === undefined) return null;
  if (!groupNameSchema.safeParse(group).success) return null;
  if (provider === undefined || !isResourceProvider(provider)) return null;
  if (rest.length === 0 || rest.length % 2 !== 0) return null;

  const segments: string[] = [];
  const names: string[] = [];
  for (let index = 0; index < rest.length; index += 2) {
    const segment = rest[index];
    const name = rest[index + 1];
    if (segment === undefined || name === undefined) return null;
    segments.push(segment);
    names.push(name);
  }

  const type = `${provider}/${segments.join("/")}`;
  if (!isResourceType(type)) return null;
  const [top, ...children] = names;
  if (top === undefined || !resourceNameSchema.safeParse(top).success) {
    return null;
  }
  if (
    !children.every((name) => childResourceNameSchema.safeParse(name).success)
  ) {
    return null;
  }
  return { group, type, names };
}

export const resourceIdSchema = z
  .string()
  .refine((id) => parseResourceId(id) !== null, {
    message:
      "Expected /resourceGroups/{group}/providers/{Provider}/{type}/{name}",
  });
export const groupIdSchema = z
  .string()
  .refine((id) => parseGroupId(id) !== null, {
    message: "Expected /resourceGroups/{group}",
  });
