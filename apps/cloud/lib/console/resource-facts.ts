import type { Resource } from "@repo/schemas/platform";

export interface Fact {
  label: string;
  value: string;
  /** Identifiers, hashes, hostnames: set in mono. */
  mono: boolean;
  /** Absent, off or default values read quieter. */
  muted: boolean;
}

const fact = (
  label: string,
  value: string | number | boolean | null,
  mono = false,
): Fact => ({
  label,
  value:
    value === null
      ? "—"
      : typeof value === "boolean"
        ? value
          ? "on"
          : "off"
        : String(value),
  mono: mono && value !== null,
  muted: value === null || value === false,
});

/** `shared`, or `dedicated <name>` for `dedicated:<name>`. */
export function serverLabel(server: string): string {
  return server === "shared"
    ? "shared"
    : server.replace(/^dedicated:/, "dedicated ");
}

/**
 * The two to four facts that matter for a resource, in hero order. Values
 * are display text: null reads as a dash, booleans as on/off.
 */
export function resourceFacts(resource: Resource): Fact[] {
  switch (resource.type) {
    case "Deniz.Web/sites": {
      const site = resource.properties;
      return [
        fact(
          "Repository",
          `${site.repository.owner}/${site.repository.name}`,
          true,
        ),
        fact("Branch", site.repository.productionBranch, true),
        fact("Runtime", site.runtime ?? site.builder),
        fact("Root", site.rootDirectory, true),
      ];
    }
    case "Deniz.Data/postgresDatabases":
    case "Deniz.Data/mongoDatabases":
      return [
        fact("Database", resource.properties.database, true),
        fact("Server", serverLabel(resource.properties.server)),
        fact("Placement", resource.properties.placement),
      ];
    case "Deniz.Data/redisCaches":
      return [
        fact("Key prefix", resource.properties.keyPrefix, true),
        fact("Server", serverLabel(resource.properties.server)),
        fact("Placement", resource.properties.placement),
      ];
    case "Deniz.Storage/buckets":
      return [fact("Bucket", resource.properties.bucket, true)];
    case "Deniz.Search/meiliIndexes":
      return [
        fact("Index prefix", resource.properties.indexPrefix, true),
        fact("Key", resource.properties.keyUid, true),
      ];
    case "Deniz.Search/meiliIndexes/sources":
      return [
        fact("Source", resource.properties.sourceType),
        fact("Index", resource.properties.indexUid, true),
        fact("Sync", resource.properties.syncEnabled),
      ];
    case "Deniz.KeyVault/vaults":
      return [
        fact("Retention", `${resource.properties.softDeleteRetentionDays}d`),
        fact("Purge protection", resource.properties.purgeProtection),
      ];
    case "Deniz.KeyVault/vaults/secrets":
      return [
        fact("Enabled", resource.properties.enabled),
        fact(
          "Version",
          resource.properties.currentVersion === null
            ? null
            : `v${resource.properties.currentVersion}`,
          true,
        ),
        fact("Content type", resource.properties.contentType, true),
      ];
    case "Deniz.KeyVault/vaults/keys":
      return [
        fact("Algorithm", resource.properties.algorithm, true),
        fact("Enabled", resource.properties.enabled),
      ];
    case "Deniz.Identity/managedIdentities":
      return [fact("Client id", resource.properties.clientId, true)];
    case "Deniz.Identity/servicePrincipals":
      return [
        fact("Client id", resource.properties.clientId, true),
        fact("Description", resource.properties.description),
      ];
    case "Deniz.Network/dnsRecords":
      return [
        fact("Type", resource.properties.recordType, true),
        fact("Content", resource.properties.content, true),
        fact("Proxied", resource.properties.proxied),
      ];
    case "Deniz.External/endpoints":
      return [
        fact("Consumer", resource.properties.consumer),
        fact("Project", resource.properties.projectSlug, true),
      ];
    case "Deniz.Scheduler/jobs":
      return [
        fact("Schedule", resource.properties.schedule.expression, true),
        fact("Zone", resource.properties.schedule.timeZone),
        fact("Target", resource.properties.target.kind),
        fact("Enabled", resource.properties.enabled),
      ];
    case "Deniz.Scheduler/schedulers":
      return [
        fact("URL", resource.properties.baseUrl, true),
        fact("Health", resource.properties.health),
      ];
    case "Deniz.Web/sites/domains":
      return [
        fact("Status", resource.properties.status),
        fact("Mode", resource.properties.mode),
        fact("Origin", resource.properties.origin),
        fact("Redirect", resource.properties.redirectTo, true),
      ];
    case "Deniz.Web/sites/slots":
      return [
        fact("Kind", resource.properties.kind),
        fact("Git ref", resource.properties.gitRef, true),
      ];
    case "Deniz.Web/sites/deployments":
      return [
        fact("Status", resource.properties.status),
        fact("Kind", resource.properties.kind),
        fact("Commit", resource.properties.gitSha.slice(0, 7), true),
      ];
    case "Deniz.Web/sites/settings":
      return [fact("Values", Object.keys(resource.properties.values).length)];
  }
}
