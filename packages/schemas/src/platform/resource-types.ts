import { z } from "zod";

import {
  DEFAULT_CPU_LIMIT,
  DEFAULT_HEALTH_TIMEOUT_MS,
  deployBuilderSchema,
  deployDomainModeSchema,
  deployDomainOriginSchema,
  deployDomainStatusSchema,
  deploymentKindSchema,
  deploymentStatusSchema,
  deployProductionTriggerSchema,
  deployRuntimeSchema,
  MAX_HEALTH_TIMEOUT_MS,
  MIN_HEALTH_TIMEOUT_MS,
} from "../cloud/deploy";
import {
  childResourceNameSchema,
  etagSchema,
  groupNameSchema,
  platformDateTimeSchema,
  platformErrorDetailSchema,
  provisioningStateSchema,
  resourceNameSchema,
  systemDataSchema,
  tagsSchema,
} from "./common";
import { settingValueSchema } from "./references";
import { resourceIdSchema } from "./resource-id";
import { jobProperties, schedulerProperties } from "./scheduler";
import { KEY_ALGORITHMS } from "./vault";

/**
 * Properties describe a resource, never authenticate to it: no schema below
 * carries a password, key or secret, and nothing may be added that does. A
 * credential is a vault secret the resource is `managedBy`.
 */

/** `shared` is the platform's engine; anything else is a dedicated instance. */
export const dataServerSchema = z.union([
  z.literal("shared"),
  z.string().regex(/^dedicated:[a-z][a-z0-9-]*$/),
]);
export type DataServer = z.infer<typeof dataServerSchema>;

export const dataPlacementSchema = z.enum(["platform", "host"]);

export const siteProperties = z.object({
  projectSlug: z.string(),
  repository: z.object({
    owner: z.string(),
    name: z.string(),
    productionBranch: z.string(),
  }),
  rootDirectory: z.string().nullable(),
  framework: z.string().nullable(),
  builder: deployBuilderSchema,
  runtime: deployRuntimeSchema.nullable(),
  runtimeVersion: z.string().nullable(),
  // Defaulted on read: registry rows written before these existed carry none.
  installCommand: z.string().nullable().default(null),
  buildCommand: z.string().nullable().default(null),
  startCommand: z.string().nullable().default(null),
  dockerfilePath: z.string().nullable().default(null),
  healthPath: z.string(),
  healthTimeoutMs: z
    .number()
    .int()
    .min(MIN_HEALTH_TIMEOUT_MS)
    .max(MAX_HEALTH_TIMEOUT_MS)
    .default(DEFAULT_HEALTH_TIMEOUT_MS),
  memoryReservationMb: z.number().int(),
  memoryLimitMb: z.number().int().nullable(),
  cpuLimit: z.number(),
  autoDeploy: z.boolean(),
  previewDeploys: z.boolean(),
  productionTrigger: deployProductionTriggerSchema.default("push"),
  pausedAt: platformDateTimeSchema.nullable(),
});

/**
 * What a create accepts: the deploy target's own defaults fill every field the
 * caller leaves out, and `pausedAt` can only be null because pausing is an
 * action, not a property.
 */
export const siteCreateProperties = siteProperties.extend({
  repository: siteProperties.shape.repository.extend({
    productionBranch: z.string().default("main"),
  }),
  rootDirectory: z.string().nullable().default(null),
  framework: z.string().nullable().default(null),
  builder: deployBuilderSchema.default("auto"),
  runtime: deployRuntimeSchema.nullable().default(null),
  runtimeVersion: z.string().nullable().default(null),
  installCommand: z.string().nullable().default(null),
  buildCommand: z.string().nullable().default(null),
  startCommand: z.string().nullable().default(null),
  dockerfilePath: z.string().nullable().default(null),
  healthPath: z.string().default("/"),
  healthTimeoutMs: siteProperties.shape.healthTimeoutMs.default(
    DEFAULT_HEALTH_TIMEOUT_MS,
  ),
  memoryReservationMb: z.number().int().default(256),
  memoryLimitMb: z.number().int().nullable().default(null),
  cpuLimit: z.number().default(DEFAULT_CPU_LIMIT),
  autoDeploy: z.boolean().default(true),
  previewDeploys: z.boolean().default(true),
  productionTrigger: deployProductionTriggerSchema.default("push"),
  pausedAt: z.null().default(null),
});

export const slotProperties = z.object({
  kind: z.enum(["environment", "preview"]),
  gitRef: z.string().nullable(),
});

export const deploymentProperties = z.object({
  kind: deploymentKindSchema,
  status: deploymentStatusSchema,
  gitRef: z.string(),
  gitSha: z.string(),
  hostname: z.string(),
});

export const settingsProperties = z.object({
  values: z.record(z.string(), settingValueSchema),
});

export const domainProperties = z.object({
  hostname: z.string(),
  mode: deployDomainModeSchema,
  origin: deployDomainOriginSchema,
  isPrimary: z.boolean(),
  redirectTo: z.string().nullable(),
  status: deployDomainStatusSchema,
});

export const postgresProperties = z.object({
  server: dataServerSchema,
  placement: dataPlacementSchema.default("platform"),
  database: z.string(),
  username: z.string().nullable(),
});

export const mongoProperties = postgresProperties;

export const redisProperties = z.object({
  server: dataServerSchema,
  placement: dataPlacementSchema.default("platform"),
  keyPrefix: z.string().nullable(),
  username: z.string().nullable(),
});

export const bucketProperties = z.object({
  bucket: z.string(),
});

export const meiliIndexProperties = z.object({
  indexPrefix: z.string(),
  keyUid: z.string().nullable(),
});

export const meiliSourceProperties = z.object({
  sourceType: z.enum(["mongodb", "postgres"]),
  indexUid: z.string(),
  syncEnabled: z.boolean(),
});

export const vaultProperties = z.object({
  softDeleteRetentionDays: z.number().int().default(14),
  purgeProtection: z.boolean().default(false),
});

export const secretProperties = z.object({
  contentType: z.string().nullable(),
  enabled: z.boolean(),
  notBefore: platformDateTimeSchema.nullable(),
  expiresAt: platformDateTimeSchema.nullable(),
  currentVersion: z.number().int().nullable(),
});

export const keyProperties = z.object({
  algorithm: z.enum(KEY_ALGORITHMS),
  enabled: z.boolean(),
});

export const managedIdentityProperties = z.object({
  clientId: z.string().nullable(),
});

export const servicePrincipalProperties = z.object({
  clientId: z.string().nullable(),
  description: z.string().nullable(),
});

export const dnsRecordProperties = z.object({
  recordType: z.string(),
  content: z.string(),
  proxied: z.boolean(),
});

export const endpointProperties = z.object({
  consumer: z.enum(["external", "relay", "job", "other"]),
  projectSlug: z.string().nullable(),
});

export const resourcePropertySchemas = {
  "Deniz.Web/sites": siteProperties,
  "Deniz.Web/sites/slots": slotProperties,
  "Deniz.Web/sites/deployments": deploymentProperties,
  "Deniz.Web/sites/settings": settingsProperties,
  "Deniz.Web/sites/domains": domainProperties,
  "Deniz.Data/postgresDatabases": postgresProperties,
  "Deniz.Data/mongoDatabases": mongoProperties,
  "Deniz.Data/redisCaches": redisProperties,
  "Deniz.Storage/buckets": bucketProperties,
  "Deniz.Search/meiliIndexes": meiliIndexProperties,
  "Deniz.Search/meiliIndexes/sources": meiliSourceProperties,
  "Deniz.KeyVault/vaults": vaultProperties,
  "Deniz.KeyVault/vaults/secrets": secretProperties,
  "Deniz.KeyVault/vaults/keys": keyProperties,
  "Deniz.Identity/managedIdentities": managedIdentityProperties,
  "Deniz.Identity/servicePrincipals": servicePrincipalProperties,
  "Deniz.Network/dnsRecords": dnsRecordProperties,
  "Deniz.External/endpoints": endpointProperties,
  "Deniz.Scheduler/jobs": jobProperties,
  "Deniz.Scheduler/schedulers": schedulerProperties,
} as const;

function envelope<T extends string, P extends z.ZodType>(
  type: T,
  properties: P,
  names: z.ZodType<string> = resourceNameSchema,
) {
  return z.object({
    id: resourceIdSchema,
    type: z.literal(type),
    name: names,
    group: groupNameSchema,
    tags: tagsSchema,
    physicalName: z.string().nullable(),
    properties,
    provisioningState: provisioningStateSchema,
    provisioningError: platformErrorDetailSchema.nullable(),
    etag: etagSchema,
    managedBy: resourceIdSchema.nullable(),
    systemData: systemDataSchema,
  });
}

export const siteSchema = envelope("Deniz.Web/sites", siteProperties);
export const slotSchema = envelope(
  "Deniz.Web/sites/slots",
  slotProperties,
  childResourceNameSchema,
);
export const deploymentSchema = envelope(
  "Deniz.Web/sites/deployments",
  deploymentProperties,
  childResourceNameSchema,
);
export const settingsSchema = envelope(
  "Deniz.Web/sites/settings",
  settingsProperties,
  childResourceNameSchema,
);
export const domainSchema = envelope(
  "Deniz.Web/sites/domains",
  domainProperties,
  childResourceNameSchema,
);
export const postgresDatabaseSchema = envelope(
  "Deniz.Data/postgresDatabases",
  postgresProperties,
);
export const mongoDatabaseSchema = envelope(
  "Deniz.Data/mongoDatabases",
  mongoProperties,
);
export const redisCacheSchema = envelope(
  "Deniz.Data/redisCaches",
  redisProperties,
);
export const bucketSchema = envelope("Deniz.Storage/buckets", bucketProperties);
export const meiliIndexSchema = envelope(
  "Deniz.Search/meiliIndexes",
  meiliIndexProperties,
);
export const meiliSourceSchema = envelope(
  "Deniz.Search/meiliIndexes/sources",
  meiliSourceProperties,
  childResourceNameSchema,
);
export const vaultSchema = envelope("Deniz.KeyVault/vaults", vaultProperties);
export const secretSchema = envelope(
  "Deniz.KeyVault/vaults/secrets",
  secretProperties,
  childResourceNameSchema,
);
export const keySchema = envelope(
  "Deniz.KeyVault/vaults/keys",
  keyProperties,
  childResourceNameSchema,
);
export const managedIdentitySchema = envelope(
  "Deniz.Identity/managedIdentities",
  managedIdentityProperties,
);
export const servicePrincipalSchema = envelope(
  "Deniz.Identity/servicePrincipals",
  servicePrincipalProperties,
);
export const dnsRecordSchema = envelope(
  "Deniz.Network/dnsRecords",
  dnsRecordProperties,
);
export const endpointSchema = envelope(
  "Deniz.External/endpoints",
  endpointProperties,
);

export const jobSchema = envelope("Deniz.Scheduler/jobs", jobProperties);
export const schedulerSchema = envelope(
  "Deniz.Scheduler/schedulers",
  schedulerProperties,
);

export const resourceEnvelopeSchemas = {
  "Deniz.Web/sites": siteSchema,
  "Deniz.Web/sites/slots": slotSchema,
  "Deniz.Web/sites/deployments": deploymentSchema,
  "Deniz.Web/sites/settings": settingsSchema,
  "Deniz.Web/sites/domains": domainSchema,
  "Deniz.Data/postgresDatabases": postgresDatabaseSchema,
  "Deniz.Data/mongoDatabases": mongoDatabaseSchema,
  "Deniz.Data/redisCaches": redisCacheSchema,
  "Deniz.Storage/buckets": bucketSchema,
  "Deniz.Search/meiliIndexes": meiliIndexSchema,
  "Deniz.Search/meiliIndexes/sources": meiliSourceSchema,
  "Deniz.KeyVault/vaults": vaultSchema,
  "Deniz.KeyVault/vaults/secrets": secretSchema,
  "Deniz.KeyVault/vaults/keys": keySchema,
  "Deniz.Identity/managedIdentities": managedIdentitySchema,
  "Deniz.Identity/servicePrincipals": servicePrincipalSchema,
  "Deniz.Network/dnsRecords": dnsRecordSchema,
  "Deniz.External/endpoints": endpointSchema,
  "Deniz.Scheduler/jobs": jobSchema,
  "Deniz.Scheduler/schedulers": schedulerSchema,
} as const;

export const resourceSchema = z.discriminatedUnion("type", [
  siteSchema,
  slotSchema,
  deploymentSchema,
  settingsSchema,
  domainSchema,
  postgresDatabaseSchema,
  mongoDatabaseSchema,
  redisCacheSchema,
  bucketSchema,
  meiliIndexSchema,
  meiliSourceSchema,
  vaultSchema,
  secretSchema,
  keySchema,
  managedIdentitySchema,
  servicePrincipalSchema,
  dnsRecordSchema,
  endpointSchema,
  jobSchema,
  schedulerSchema,
]);
export type Resource = z.infer<typeof resourceSchema>;
export type SiteResource = z.infer<typeof siteSchema>;
