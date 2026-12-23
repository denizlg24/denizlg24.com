import type {
  DeploymentFeedItem,
  Operation,
  OperationStatus,
  PlatformErrorDetail,
  Resource,
  ResourceGroup,
  SettingValue,
  SiteResource,
  Tags,
  WhatIfChange,
} from "@repo/schemas/platform";

import { SYSTEM } from "./harness";

type Of<T extends Resource["type"]> = Extract<Resource, { type: T }>;

export function groupFixture(name: string, tags: Tags = {}): ResourceGroup {
  return {
    id: `/resourceGroups/${name}`,
    name,
    location: "forge",
    tags,
    provisioningState: "Succeeded",
    etag: 'W/"1"',
    managedBy: null,
    systemData: SYSTEM,
  };
}

function envelope(group: string, id: string, name: string, etag: string) {
  return {
    id,
    name,
    group,
    tags: {},
    physicalName: null,
    provisioningState: "Succeeded" as const,
    provisioningError: null,
    etag,
    managedBy: null,
    systemData: SYSTEM,
  };
}

export function postgresFixture(
  group: string,
  name: string,
  etag = 'W/"2"',
): Of<"Deniz.Data/postgresDatabases"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Data/postgresDatabases/${name}`,
      name,
      etag,
    ),
    type: "Deniz.Data/postgresDatabases",
    properties: {
      server: "shared",
      placement: "platform",
      database: name.replaceAll("-", "_"),
      username: null,
    },
  };
}

export function redisFixture(
  group: string,
  name: string,
  etag = 'W/"4"',
): Of<"Deniz.Data/redisCaches"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Data/redisCaches/${name}`,
      name,
      etag,
    ),
    type: "Deniz.Data/redisCaches",
    properties: {
      server: "shared",
      placement: "platform",
      keyPrefix: "app:",
      username: null,
    },
  };
}

export function bucketFixture(
  group: string,
  name: string,
  etag = 'W/"2"',
): Of<"Deniz.Storage/buckets"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Storage/buckets/${name}`,
      name,
      etag,
    ),
    type: "Deniz.Storage/buckets",
    properties: { bucket: `${group}-${name}` },
  };
}

export function siteFixture(
  group: string,
  name: string,
  overrides: Partial<SiteResource["properties"]> = {},
  etag = 'W/"3"',
): SiteResource {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
      name,
      etag,
    ),
    type: "Deniz.Web/sites",
    properties: {
      projectSlug: name,
      repository: { owner: "denizlg24", name, productionBranch: "main" },
      rootDirectory: null,
      framework: null,
      builder: "auto",
      runtime: null,
      runtimeVersion: null,
      installCommand: null,
      buildCommand: null,
      startCommand: null,
      dockerfilePath: null,
      healthPath: "/",
      healthTimeoutMs: 90_000,
      memoryReservationMb: 256,
      memoryLimitMb: null,
      cpuLimit: 10,
      autoDeploy: true,
      previewDeploys: true,
      productionTrigger: "push",
      pausedAt: null,
      ...overrides,
    },
  };
}

export function domainFixture(
  group: string,
  site: string,
  hostname: string,
  isPrimary = false,
): Of<"Deniz.Web/sites/domains"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Web/sites/${site}/domains/${hostname}`,
      hostname,
      'W/"1"',
    ),
    type: "Deniz.Web/sites/domains",
    properties: {
      hostname,
      mode: "zone_record",
      origin: "manual",
      isPrimary,
      redirectTo: null,
      status: "active",
    },
  };
}

export function settingsFixture(
  group: string,
  site: string,
  slot: string,
  values: Record<string, SettingValue>,
  etag = 'W/"5"',
): Of<"Deniz.Web/sites/settings"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.Web/sites/${site}/settings/${slot}`,
      slot,
      etag,
    ),
    type: "Deniz.Web/sites/settings",
    properties: { values },
  };
}

export function vaultFixture(
  group: string,
  name: string,
): Of<"Deniz.KeyVault/vaults"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.KeyVault/vaults/${name}`,
      name,
      'W/"1"',
    ),
    type: "Deniz.KeyVault/vaults",
    properties: { softDeleteRetentionDays: 14, purgeProtection: false },
  };
}

export function secretFixture(
  group: string,
  vault: string,
  name: string,
): Of<"Deniz.KeyVault/vaults/secrets"> {
  return {
    ...envelope(
      group,
      `/resourceGroups/${group}/providers/Deniz.KeyVault/vaults/${vault}/secrets/${name}`,
      name,
      'W/"2"',
    ),
    type: "Deniz.KeyVault/vaults/secrets",
    properties: {
      contentType: null,
      enabled: true,
      notBefore: null,
      expiresAt: null,
      currentVersion: 2,
    },
  };
}

export function operationFixture(
  id: string,
  status: OperationStatus,
  error: PlatformErrorDetail | null = null,
): Operation {
  return {
    id,
    status,
    action: "Deniz.Data/postgresDatabases/write",
    target:
      "/resourceGroups/prod/providers/Deniz.Data/postgresDatabases/app-db",
    group: "prod",
    caller: "cli",
    startedAt: "2026-12-01T10:00:00.000Z",
    endedAt: null,
    error,
  };
}

export function changeFixture(
  resourceId: string,
  type: WhatIfChange["type"],
  change: WhatIfChange["change"],
  overrides: Partial<WhatIfChange> = {},
): WhatIfChange {
  return {
    resourceId,
    type,
    change,
    operation: change === "delete" ? "delete" : "put",
    before: change === "create" ? null : { properties: {}, tags: {} },
    after: change === "delete" ? null : { properties: {}, tags: {} },
    diffs: [],
    etag: change === "create" ? null : 'W/"1"',
    execution: "sync",
    confirmationRequired: false,
    blockedBy: null,
    ...overrides,
  };
}

export function deploymentFixture(
  id: string,
  overrides: Partial<DeploymentFeedItem> = {},
): DeploymentFeedItem {
  return {
    id,
    siteId: "/resourceGroups/prod/providers/Deniz.Web/sites/web",
    site: "web",
    group: "prod",
    kind: "production",
    status: "queued",
    phase: null,
    terminal: false,
    failure: null,
    gitRef: "main",
    gitSha: "0123456789abcdef0123456789abcdef01234567",
    gitMessage: "Ship it",
    hostname: "web.example.com",
    createdAt: "2026-12-01T10:00:00.000Z",
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    screenshot: false,
    ...overrides,
  };
}
