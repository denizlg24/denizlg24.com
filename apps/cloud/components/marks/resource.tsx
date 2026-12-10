import type { Resource, ResourceType } from "@repo/schemas/platform";
import { FrameworkMark } from "./framework";
import type { MarkProps } from "./glyph";
import { type Service, ServiceMark } from "./service";

const SERVICE_OF_TYPE: Partial<Record<ResourceType, Service>> = {
  "Deniz.Data/postgresDatabases": "postgres",
  "Deniz.Data/mongoDatabases": "mongo",
  "Deniz.Data/redisCaches": "redis",
  "Deniz.Storage/buckets": "s3",
  "Deniz.Search/meiliIndexes": "meilisearch",
  "Deniz.Search/meiliIndexes/sources": "meilisearch",
  "Deniz.KeyVault/vaults": "keyvault",
  "Deniz.KeyVault/vaults/secrets": "keyvault",
  "Deniz.KeyVault/vaults/keys": "keyvault",
  "Deniz.Identity/managedIdentities": "identity",
  "Deniz.Identity/servicePrincipals": "identity",
  "Deniz.Network/dnsRecords": "cloudflare",
  "Deniz.External/endpoints": "endpoint",
  "Deniz.Scheduler/jobs": "scheduler",
  "Deniz.Scheduler/schedulers": "scheduler",
};

/** The service a non-site resource type is drawn as; null for the site family. */
export function serviceOfType(type: ResourceType): Service | null {
  return SERVICE_OF_TYPE[type] ?? null;
}

/** A site's preset id, for any resource; null for everything else. */
export function frameworkOf(resource: Resource): string | null {
  return resource.type === "Deniz.Web/sites"
    ? resource.properties.framework
    : null;
}

/**
 * Any registry resource as its mark: a site (and its slots, deployments,
 * domains, settings) by framework, everything else by service.
 */
export function ResourceMark({
  type,
  framework = null,
  ...props
}: MarkProps & { type: ResourceType; framework?: string | null }) {
  const service = serviceOfType(type);
  return service ? (
    <ServiceMark service={service} {...props} />
  ) : (
    <FrameworkMark framework={framework} {...props} />
  );
}
