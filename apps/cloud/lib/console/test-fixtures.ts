import {
  type DeploymentStatus,
  isTerminalDeploymentStatus,
} from "@repo/schemas/cloud";
import type {
  DeploymentFeedItem,
  Operation,
  OperationStatus,
  ProvisioningState,
  Resource,
  ResourceGroup,
  ResourceReference,
  ResourceType,
  Tags,
} from "@repo/schemas/platform";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const NOW = Date.parse("2026-06-15T12:00:00.000Z");

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** `/resourceGroups/{group}/providers/{Provider}/{seg}/{name}[/{seg}/{name}]`. */
export function idOf(
  group: string,
  type: ResourceType,
  names: string[],
): string {
  const [provider, ...segments] = type.split("/");
  const tail = segments.flatMap((segment, index) => [
    segment,
    names[index] ?? "",
  ]);
  return `/resourceGroups/${group}/providers/${provider}/${tail.join("/")}`;
}

/** The fields a deployment's `status` determines, for a run with no stored error. */
export function deploymentOutcome(
  status: DeploymentStatus,
): Pick<DeploymentFeedItem, "phase" | "terminal" | "failure"> {
  const code =
    status === "failed"
      ? "deployment_failed"
      : status === "interrupted"
        ? "agent_lost"
        : status === "cancelled" || status === "superseded"
          ? status
          : null;
  return {
    phase: null,
    terminal: isTerminalDeploymentStatus(status),
    failure: code === null ? null : { code, message: `fixture ${code}` },
  };
}

export interface EnvelopeOptions {
  state?: ProvisioningState;
  modifiedAt?: string;
  tags?: Tags;
}

function envelope(
  group: string,
  type: ResourceType,
  names: string[],
  name: string,
  options: EnvelopeOptions,
) {
  const modifiedAt = options.modifiedAt ?? iso(NOW - DAY);
  return {
    id: idOf(group, type, names),
    name,
    group,
    tags: options.tags ?? {},
    physicalName: null,
    provisioningState: options.state ?? "Succeeded",
    provisioningError: null,
    etag: 'W/"1"',
    managedBy: null,
    systemData: {
      createdAt: iso(NOW - 30 * DAY),
      createdBy: "portal" as const,
      lastModifiedAt: modifiedAt,
      lastModifiedBy: "portal" as const,
    },
  };
}

export function site(
  group: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(group, "Deniz.Web/sites", [name], name, options),
    type: "Deniz.Web/sites",
    properties: {
      projectSlug: name,
      repository: {
        owner: "denizlg24",
        name: "repo",
        productionBranch: "main",
      },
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
      cpuLimit: 1,
      autoDeploy: true,
      previewDeploys: true,
      productionTrigger: "push",
      pausedAt: null,
    },
  };
}

export function slot(
  group: string,
  siteName: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(
      group,
      "Deniz.Web/sites/slots",
      [siteName, name],
      name,
      options,
    ),
    type: "Deniz.Web/sites/slots",
    properties: { kind: "environment", gitRef: null },
  };
}

export function postgres(
  group: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(group, "Deniz.Data/postgresDatabases", [name], name, options),
    type: "Deniz.Data/postgresDatabases",
    properties: {
      server: "shared",
      placement: "platform",
      database: name,
      username: null,
    },
  };
}

export function bucket(
  group: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(group, "Deniz.Storage/buckets", [name], name, options),
    type: "Deniz.Storage/buckets",
    properties: { bucket: name },
  };
}

export function vault(
  group: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(group, "Deniz.KeyVault/vaults", [name], name, options),
    type: "Deniz.KeyVault/vaults",
    properties: { softDeleteRetentionDays: 14, purgeProtection: false },
  };
}

export interface SecretOptions extends EnvelopeOptions {
  enabled?: boolean;
  expiresAt?: string | null;
}

export function secret(
  group: string,
  vaultName: string,
  name: string,
  options: SecretOptions = {},
): Resource {
  return {
    ...envelope(
      group,
      "Deniz.KeyVault/vaults/secrets",
      [vaultName, name],
      name,
      options,
    ),
    type: "Deniz.KeyVault/vaults/secrets",
    properties: {
      contentType: null,
      enabled: options.enabled ?? true,
      notBefore: null,
      expiresAt: options.expiresAt ?? null,
      currentVersion: 1,
    },
  };
}

export function endpoint(
  group: string,
  name: string,
  options: EnvelopeOptions = {},
): Resource {
  return {
    ...envelope(group, "Deniz.External/endpoints", [name], name, options),
    type: "Deniz.External/endpoints",
    properties: { consumer: "external", projectSlug: null },
  };
}

let referenceCounter = 0;

export function reference(from: string, to: string): ResourceReference {
  referenceCounter += 1;
  const suffix = referenceCounter.toString(16).padStart(12, "0");
  return {
    id: `00000000-0000-4000-8000-${suffix}`,
    from,
    to,
    kind: "connection",
    envPrefix: "",
    scope: "production",
    crossGroup: false,
    createdAt: iso(NOW - DAY),
  };
}

export function resourceGroup(
  name: string,
  tags: Tags,
  modifiedAt: string = iso(NOW - 10 * DAY),
): ResourceGroup {
  return {
    id: `/resourceGroups/${name}`,
    name,
    location: "forge",
    tags,
    provisioningState: "Succeeded",
    etag: 'W/"1"',
    managedBy: null,
    systemData: {
      createdAt: iso(NOW - 30 * DAY),
      createdBy: "portal",
      lastModifiedAt: modifiedAt,
      lastModifiedBy: "portal",
    },
  };
}

let operationCounter = 0;

export function operation(input: {
  target: string;
  status: OperationStatus;
  startedAt: string;
  endedAt: string | null;
  action?: string;
  group?: string | null;
}): Operation {
  operationCounter += 1;
  const suffix = operationCounter.toString(16).padStart(12, "0");
  return {
    id: `00000000-0000-4000-9000-${suffix}`,
    status: input.status,
    action: input.action ?? "Deniz.Web/sites/put",
    target: input.target,
    group: input.group ?? null,
    caller: "portal",
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    error: null,
  };
}
