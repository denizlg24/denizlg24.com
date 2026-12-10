import type { AgentHealth } from "@repo/schemas/cloud";

export const HEALTHY_AGENT: AgentHealth = {
  status: "ok",
  version: "1.2.3",
  uptimeSeconds: 100,
  docker: {
    reachable: true,
    version: "27.3.1",
    containersRunning: 4,
    error: null,
  },
  disk: {
    path: "/var/lib/forge",
    totalBytes: 1_000_000,
    freeBytes: 500_000,
    usedPercent: 50,
    error: null,
  },
  memory: {
    totalMb: 16_000,
    availableMb: 9_000,
    allocatableMb: 6_000,
    headroomMb: 1_024,
    buildReserveMb: 4_096,
    error: null,
  },
  queue: { running: 0, capacity: 2, deploymentIds: [] },
};

export const DEGRADED_AGENT: AgentHealth = {
  ...HEALTHY_AGENT,
  status: "degraded",
  disk: { ...HEALTHY_AGENT.disk, freeBytes: 100_000, usedPercent: 90 },
};

/** Docker answers, disks are fine: low allocatable memory is the only cause. */
export const MEMORY_UNAVAILABLE_AGENT: AgentHealth = {
  ...HEALTHY_AGENT,
  status: "unavailable",
  memory: {
    totalMb: 3_000,
    availableMb: 2_000,
    allocatableMb: 0,
    headroomMb: 1_024,
    buildReserveMb: 4_096,
    error: null,
  },
};

export const DOCKER_UNAVAILABLE_AGENT: AgentHealth = {
  ...HEALTHY_AGENT,
  status: "unavailable",
  docker: {
    reachable: false,
    version: null,
    containersRunning: null,
    error: "connect ENOENT /var/run/docker.sock",
  },
};

export const DISK_FULL_AGENT: AgentHealth = {
  ...HEALTHY_AGENT,
  status: "unavailable",
  disk: { ...HEALTHY_AGENT.disk, freeBytes: 20_000, usedPercent: 98 },
};

export const DISK_ERROR_AGENT: AgentHealth = {
  ...HEALTHY_AGENT,
  status: "unavailable",
  disk: {
    path: "/var/lib/forge",
    totalBytes: null,
    freeBytes: null,
    usedPercent: null,
    error: "ENOENT: no such file or directory, statfs '/var/lib/forge'",
  },
};
