import type { ContainerSnapshot, ForgeContainer } from "@repo/schemas/cloud";

export const CONTAINER_ROLES = [
  "app",
  "platform",
  "observability",
  "other",
] as const;
export type ContainerRole = (typeof CONTAINER_ROLES)[number];

export const ROLE_LABELS: Record<ContainerRole, string> = {
  app: "App",
  platform: "Platform",
  observability: "Observability",
  other: "Other",
};

export interface HostContainer {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health: string | null;
  role: ContainerRole;
  project: string | null;
  /** production, preview, environment: the agent's `forge.kind` label. */
  slot: string | null;
  deploymentId: string | null;
  createdAt: string | null;
  cpuPercent: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  memoryPercent: number | null;
  networkRxBytes: number | null;
  networkTxBytes: number | null;
  pids: number | null;
}

const OBSERVABILITY =
  /(^|[-_])(prometheus|alertmanager|grafana|loki|alloy|cadvisor|[a-z]+-exporter|node-exporter)([-_]|$)/;

/** What a container the control plane reports is for, from its compose name. */
export function platformRole(name: string): ContainerRole {
  if (OBSERVABILITY.test(name) || name.startsWith("observability")) {
    return "observability";
  }
  if (name.startsWith("deniz-cloud-") || name.startsWith("deniz-platform-")) {
    return "platform";
  }
  return "other";
}

function sameContainer(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

function fromAgent(container: ForgeContainer): HostContainer {
  const metrics = container.metrics;
  return {
    id: container.id,
    shortId: container.id.slice(0, 12),
    name: container.name,
    image: container.image,
    state: container.state,
    status: container.status,
    health: container.health,
    role: "app",
    project: container.projectSlug,
    slot: container.kind,
    deploymentId: container.deploymentId,
    createdAt: container.createdAt,
    cpuPercent: metrics?.cpuPercent ?? null,
    memoryBytes: metrics?.memoryBytes ?? null,
    memoryLimitBytes: metrics?.memoryLimitBytes ?? null,
    memoryPercent: metrics?.memoryPercent ?? null,
    networkRxBytes: metrics?.networkRxBytes ?? null,
    networkTxBytes: metrics?.networkTxBytes ?? null,
    pids: metrics?.pids ?? null,
  };
}

function fromPlatform(container: ContainerSnapshot): HostContainer {
  return {
    id: container.id,
    shortId: container.id.slice(0, 12),
    name: container.name,
    image: container.image,
    state: container.state,
    status: container.status,
    health: container.health,
    role: platformRole(container.name),
    project: null,
    slot: null,
    deploymentId: null,
    createdAt: null,
    cpuPercent: container.cpuPercent,
    memoryBytes: container.memoryBytes,
    memoryLimitBytes: null,
    memoryPercent: container.memoryPercent,
    networkRxBytes: container.networkRxBytes,
    networkTxBytes: container.networkTxBytes,
    pids: null,
  };
}

/**
 * Every container on the host. The agent reports app containers with their
 * deployment labels; the control plane reports every container its Docker
 * sees. On one host the two overlap, and the agent's record wins because it
 * carries the deployment.
 */
export function mergeContainers(
  agent: readonly ForgeContainer[] | null,
  platform: readonly ContainerSnapshot[] | null,
): HostContainer[] {
  const apps = (agent ?? []).map(fromAgent);
  const rest = (platform ?? [])
    .filter((container) =>
      apps.every((app) => !sameContainer(app.id, container.id)),
    )
    .map(fromPlatform);
  return [...apps, ...rest];
}

export type ContainerCondition = "running" | "unhealthy" | "starting" | "down";

export function containerCondition(
  container: Pick<HostContainer, "state" | "health">,
): ContainerCondition {
  if (container.state === "restarting") return "starting";
  if (container.state !== "running") return "down";
  if (container.health === "unhealthy") return "unhealthy";
  if (container.health === "starting") return "starting";
  return "running";
}

export const CONDITION_LABELS: Record<ContainerCondition, string> = {
  running: "Running",
  unhealthy: "Unhealthy",
  starting: "Starting",
  down: "Stopped",
};

/** Containers a page lists as needing a look: stopped is only news for production apps and the platform. */
export function needsAttention(container: HostContainer): boolean {
  const condition = containerCondition(container);
  if (condition === "unhealthy") return true;
  if (condition !== "down") return false;
  return (
    container.role === "platform" ||
    (container.role === "app" && container.slot === "production")
  );
}
