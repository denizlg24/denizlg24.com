import { describe, expect, it } from "bun:test";
import type { ContainerSnapshot, ForgeContainer } from "@repo/schemas/cloud";

import {
  containerCondition,
  type HostContainer,
  mergeContainers,
  needsAttention,
  platformRole,
} from "./containers";

const FULL_ID_A =
  "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
const FULL_ID_B =
  "b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
const FULL_ID_C =
  "c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";

function agentContainer(
  overrides: Partial<ForgeContainer> = {},
): ForgeContainer {
  return {
    id: FULL_ID_A,
    name: "forge-blog-production",
    image: "forge/blog:abc",
    imageId: "sha256:feed",
    state: "running",
    status: "Up 2 hours",
    health: "healthy",
    createdAt: "2026-12-01T10:00:00.000Z",
    deploymentId: "dep-1",
    targetId: "target-1",
    projectSlug: "blog",
    kind: "production",
    metrics: {
      cpuPercent: 12.5,
      memoryBytes: 104_857_600,
      memoryLimitBytes: 536_870_912,
      memoryPercent: 19.53,
      networkRxBytes: 1_000,
      networkTxBytes: 2_000,
      blockReadBytes: 3_000,
      blockWriteBytes: 4_000,
      pids: 17,
    },
    ...overrides,
  };
}

function platformContainer(
  overrides: Partial<ContainerSnapshot> = {},
): ContainerSnapshot {
  return {
    id: FULL_ID_B,
    name: "deniz-cloud-api-1",
    image: "ghcr.io/denizlg24/deniz-cloud-api:latest",
    state: "running",
    status: "Up 3 days",
    health: null,
    cpuPercent: 3.25,
    memoryBytes: 52_428_800,
    memoryPercent: 2.5,
    networkRxBytes: 10,
    networkTxBytes: 20,
    ...overrides,
  };
}

function hostContainer(overrides: Partial<HostContainer> = {}): HostContainer {
  return {
    id: FULL_ID_C,
    shortId: FULL_ID_C.slice(0, 12),
    name: "container",
    image: "image",
    state: "running",
    status: "Up",
    health: null,
    role: "other",
    project: null,
    slot: null,
    deploymentId: null,
    createdAt: null,
    cpuPercent: null,
    memoryBytes: null,
    memoryLimitBytes: null,
    memoryPercent: null,
    networkRxBytes: null,
    networkTxBytes: null,
    pids: null,
    ...overrides,
  };
}

describe("mergeContainers", () => {
  it("maps an agent container to an app with its deployment labels and metrics", () => {
    const [merged] = mergeContainers([agentContainer()], []);
    expect(merged).toEqual({
      id: FULL_ID_A,
      shortId: FULL_ID_A.slice(0, 12),
      name: "forge-blog-production",
      image: "forge/blog:abc",
      state: "running",
      status: "Up 2 hours",
      health: "healthy",
      role: "app",
      project: "blog",
      slot: "production",
      deploymentId: "dep-1",
      createdAt: "2026-12-01T10:00:00.000Z",
      cpuPercent: 12.5,
      memoryBytes: 104_857_600,
      memoryLimitBytes: 536_870_912,
      memoryPercent: 19.53,
      networkRxBytes: 1_000,
      networkTxBytes: 2_000,
      pids: 17,
    });
  });

  it("gives an agent container null metrics when the agent reports none", () => {
    const [merged] = mergeContainers([agentContainer({ metrics: null })], null);
    expect(merged?.cpuPercent).toBeNull();
    expect(merged?.memoryBytes).toBeNull();
    expect(merged?.memoryLimitBytes).toBeNull();
    expect(merged?.memoryPercent).toBeNull();
    expect(merged?.networkRxBytes).toBeNull();
    expect(merged?.networkTxBytes).toBeNull();
    expect(merged?.pids).toBeNull();
  });

  it("always gives agent containers the app role, whatever the name", () => {
    const [merged] = mergeContainers(
      [agentContainer({ name: "deniz-cloud-prometheus-1" })],
      [],
    );
    expect(merged?.role).toBe("app");
  });

  it("maps a platform container with no deployment fields and a role from its name", () => {
    const [merged] = mergeContainers(null, [platformContainer()]);
    expect(merged).toEqual({
      id: FULL_ID_B,
      shortId: FULL_ID_B.slice(0, 12),
      name: "deniz-cloud-api-1",
      image: "ghcr.io/denizlg24/deniz-cloud-api:latest",
      state: "running",
      status: "Up 3 days",
      health: null,
      role: "platform",
      project: null,
      slot: null,
      deploymentId: null,
      createdAt: null,
      cpuPercent: 3.25,
      memoryBytes: 52_428_800,
      memoryLimitBytes: null,
      memoryPercent: 2.5,
      networkRxBytes: 10,
      networkTxBytes: 20,
      pids: null,
    });
  });

  it("derives a platform container's role with platformRole", () => {
    const names = ["deniz-cloud-prometheus-1", "nginx", "deniz-platform-x"];
    const merged = mergeContainers(
      null,
      names.map((name, index) =>
        platformContainer({ id: `${index}`.repeat(64), name }),
      ),
    );
    expect(merged.map((container) => container.role)).toEqual(
      names.map((name) => platformRole(name)),
    );
  });

  it("lists agent containers before platform containers", () => {
    const merged = mergeContainers(
      [agentContainer({ id: FULL_ID_A })],
      [
        platformContainer({ id: FULL_ID_B }),
        platformContainer({ id: FULL_ID_C }),
      ],
    );
    expect(merged.map((container) => container.id)).toEqual([
      FULL_ID_A,
      FULL_ID_B,
      FULL_ID_C,
    ]);
    expect(merged[0]?.role).toBe("app");
  });

  it("keeps every agent container and every distinct platform container", () => {
    const merged = mergeContainers(
      [
        agentContainer({ id: FULL_ID_A }),
        agentContainer({
          id: FULL_ID_C,
          name: "forge-docs-preview",
          kind: "preview",
        }),
      ],
      [platformContainer({ id: FULL_ID_B })],
    );
    expect(merged).toHaveLength(3);
  });

  it("drops a platform container whose short id prefixes an agent container's full id", () => {
    const merged = mergeContainers(
      [agentContainer({ id: FULL_ID_A })],
      [
        platformContainer({
          id: FULL_ID_A.slice(0, 12),
          name: "forge-blog-production",
        }),
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.role).toBe("app");
    expect(merged[0]?.deploymentId).toBe("dep-1");
  });

  it("drops a platform container whose full id is prefixed by an agent container's short id", () => {
    const merged = mergeContainers(
      [agentContainer({ id: FULL_ID_A.slice(0, 12) })],
      [platformContainer({ id: FULL_ID_A, name: "forge-blog-production" })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.role).toBe("app");
    expect(merged[0]?.project).toBe("blog");
  });

  it("drops a platform container with exactly the agent container's id", () => {
    const merged = mergeContainers(
      [agentContainer({ id: FULL_ID_A })],
      [platformContainer({ id: FULL_ID_A })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.role).toBe("app");
  });

  it("keeps a platform container whose id shares a leading run but is not a prefix", () => {
    const merged = mergeContainers(
      [agentContainer({ id: "abcdef123456aaaa" })],
      [platformContainer({ id: "abcdef123456bbbb" })],
    );
    expect(merged).toHaveLength(2);
  });

  it("takes the first 12 characters of the id as the short id", () => {
    const merged = mergeContainers(
      [agentContainer({ id: FULL_ID_A })],
      [platformContainer({ id: FULL_ID_B })],
    );
    expect(merged.map((container) => container.shortId)).toEqual([
      "a1b2c3d4e5f6",
      "b1b2c3d4e5f6",
    ]);
  });

  it("treats both sources unavailable as no containers", () => {
    expect(mergeContainers(null, null)).toEqual([]);
  });

  it("treats an unavailable agent as no agent containers", () => {
    const merged = mergeContainers(null, [platformContainer()]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(FULL_ID_B);
  });

  it("treats an unavailable control plane as no platform containers", () => {
    const merged = mergeContainers([agentContainer()], null);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(FULL_ID_A);
  });
});

describe("platformRole", () => {
  it.each([
    "deniz-cloud-api-1",
    "deniz-cloud-postgres-1",
    "deniz-platform-scheduler-1",
    "deniz-platform-",
  ])("classifies %s as platform", (name) => {
    expect(platformRole(name)).toBe("platform");
  });

  it.each([
    "prometheus",
    "alertmanager",
    "grafana",
    "loki",
    "alloy",
    "cadvisor",
    "node-exporter",
    "postgres-exporter",
    "redis-exporter",
    "obs-grafana-1",
    "obs_loki_1",
    "stack_cadvisor",
    "observability",
    "observability-stack-1",
  ])("classifies %s as observability", (name) => {
    expect(platformRole(name)).toBe("observability");
  });

  it.each([
    "deniz-cloud-prometheus-1",
    "deniz-cloud-grafana-1",
    "deniz-platform-alertmanager-1",
    "deniz-platform-loki-1",
    "deniz-cloud-node-exporter-1",
    "deniz-cloud-postgres-exporter-1",
    "deniz-cloud_alloy_1",
  ])("lets observability win over platform for %s", (name) => {
    expect(platformRole(name)).toBe("observability");
  });

  it.each([
    "nginx",
    "postgres",
    "my-app-1",
    "grafanalytics",
    "unlokid",
    "alloyed-metal",
    "prometheusish-1",
    "cloud-deniz-api",
    "deniz-cloudy",
  ])("classifies %s as other", (name) => {
    expect(platformRole(name)).toBe("other");
  });

  it("does not take a component name embedded in a word for observability", () => {
    expect(platformRole("deniz-cloud-alloyed-1")).toBe("platform");
    expect(platformRole("deniz-cloud-grafanalike-1")).toBe("platform");
  });
});

describe("containerCondition", () => {
  it("reads a restarting container as starting", () => {
    expect(containerCondition({ state: "restarting", health: null })).toBe(
      "starting",
    );
    expect(
      containerCondition({ state: "restarting", health: "unhealthy" }),
    ).toBe("starting");
  });

  it.each(["exited", "dead", "created", "paused", "removing"])(
    "reads a %s container as down",
    (state) => {
      expect(containerCondition({ state, health: null })).toBe("down");
      expect(containerCondition({ state, health: "healthy" })).toBe("down");
    },
  );

  it("reads a running container that fails its health check as unhealthy", () => {
    expect(containerCondition({ state: "running", health: "unhealthy" })).toBe(
      "unhealthy",
    );
  });

  it("reads a running container whose health check has not settled as starting", () => {
    expect(containerCondition({ state: "running", health: "starting" })).toBe(
      "starting",
    );
  });

  it("reads a running container with no or a passing health check as running", () => {
    expect(containerCondition({ state: "running", health: null })).toBe(
      "running",
    );
    expect(containerCondition({ state: "running", health: "healthy" })).toBe(
      "running",
    );
  });
});

describe("needsAttention", () => {
  it("flags an unhealthy container of any role", () => {
    for (const role of ["app", "platform", "observability", "other"] as const) {
      expect(
        needsAttention(
          hostContainer({ role, state: "running", health: "unhealthy" }),
        ),
      ).toBe(true);
    }
  });

  it("flags a stopped platform container", () => {
    expect(
      needsAttention(hostContainer({ role: "platform", state: "exited" })),
    ).toBe(true);
  });

  it("flags a stopped production app", () => {
    expect(
      needsAttention(
        hostContainer({ role: "app", slot: "production", state: "exited" }),
      ),
    ).toBe(true);
  });

  it("ignores a stopped preview app", () => {
    expect(
      needsAttention(
        hostContainer({ role: "app", slot: "preview", state: "exited" }),
      ),
    ).toBe(false);
  });

  it("ignores a stopped app with no slot", () => {
    expect(
      needsAttention(
        hostContainer({ role: "app", slot: null, state: "exited" }),
      ),
    ).toBe(false);
  });

  it("ignores stopped other and observability containers", () => {
    expect(
      needsAttention(hostContainer({ role: "other", state: "exited" })),
    ).toBe(false);
    expect(
      needsAttention(hostContainer({ role: "observability", state: "exited" })),
    ).toBe(false);
  });

  it("ignores starting containers, even production and platform ones", () => {
    expect(
      needsAttention(
        hostContainer({
          role: "platform",
          state: "running",
          health: "starting",
        }),
      ),
    ).toBe(false);
    expect(
      needsAttention(
        hostContainer({ role: "app", slot: "production", state: "restarting" }),
      ),
    ).toBe(false);
  });

  it("ignores healthy running containers", () => {
    expect(
      needsAttention(
        hostContainer({ role: "app", slot: "production", state: "running" }),
      ),
    ).toBe(false);
    expect(
      needsAttention(
        hostContainer({
          role: "platform",
          state: "running",
          health: "healthy",
        }),
      ),
    ).toBe(false);
  });
});
