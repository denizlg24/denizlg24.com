import { describe, expect, it } from "bun:test";
import {
  type ForgeHostSnapshot,
  forgeHostSnapshotSchema,
  type ObservabilityAlert,
} from "@repo/schemas/cloud";

import { type AttentionItem, attentionItems } from "./attention";
import type { HostContainer } from "./containers";
import type { CheckStatus, HealthRow } from "./health";

type Filesystem = ForgeHostSnapshot["filesystems"][number];
type Sensor = ForgeHostSnapshot["sensors"][number];
type Pressure = NonNullable<ForgeHostSnapshot["pressure"]>;
type PressureResource = NonNullable<Pressure["memory"]>;

const BASE_HOST: ForgeHostSnapshot = forgeHostSnapshotSchema.parse({
  cpu: {
    usagePercent: 10,
    cores: 8,
    load1: 0.5,
    load5: 0.4,
    load15: 0.3,
    temperatureCelsius: null,
  },
  memory: {
    totalBytes: 16_000_000_000,
    usedBytes: 4_000_000_000,
    availableBytes: 12_000_000_000,
    usagePercent: 25,
  },
});

function host(overrides: Partial<ForgeHostSnapshot> = {}): ForgeHostSnapshot {
  return { ...BASE_HOST, ...overrides };
}

function filesystem(mount: string, usagePercent: number): Filesystem {
  const totalBytes = 1_000_000_000;
  const usedBytes = Math.round((totalBytes * usagePercent) / 100);
  return {
    mount,
    device: `/dev/${mount.replaceAll("/", "") || "root"}`,
    fstype: "ext4",
    totalBytes,
    usedBytes,
    freeBytes: totalBytes - usedBytes,
    usagePercent,
  };
}

function sensor(overrides: Partial<Sensor> = {}): Sensor {
  return {
    chip: "coretemp-isa-0000",
    key: "temp1",
    label: "Package id 0",
    kind: "temperature",
    value: 50,
    critical: 100,
    max: 90,
    ...overrides,
  };
}

function pressureResource(
  someAvg10: number,
  fullAvg10: number | null,
): PressureResource {
  return {
    some: { avg10: someAvg10, avg60: 0, avg300: 0 },
    full: fullAvg10 === null ? null : { avg10: fullAvg10, avg60: 0, avg300: 0 },
  };
}

function healthRow(
  area: string,
  check: string,
  status: CheckStatus,
): HealthRow {
  return {
    id: `${area}/${check}`,
    area,
    check,
    site: null,
    status,
    latencyMs: null,
    consecutiveFailures: 0,
    lastOkAt: null,
    sampledAt: null,
    message: null,
  };
}

function container(overrides: Partial<HostContainer> = {}): HostContainer {
  return {
    id: "c0ffee0000000000000000000000000000000000000000000000000000000000",
    shortId: "c0ffee000000",
    name: "deniz-cloud-api-1",
    image: "api",
    state: "running",
    status: "Up",
    health: null,
    role: "platform",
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

function items(input: {
  host?: ForgeHostSnapshot | null;
  containers?: readonly HostContainer[];
  health?: readonly HealthRow[];
}): AttentionItem[] {
  return attentionItems({
    host: input.host === undefined ? host() : input.host,
    containers: input.containers ?? [],
    health: input.health ?? [],
  });
}

function query(href: string): URLSearchParams {
  return new URL(href, "http://forge.local").searchParams;
}

describe("attentionItems: health rows", () => {
  it("raises a critical item for a check that is down", () => {
    const result = items({
      health: [healthRow("postgres", "primary", "down")],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises a warning for a degraded check", () => {
    const result = items({
      health: [healthRow("redis", "shared", "degraded")],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it.each(["ok", "slow", "unknown"] as const)(
    "raises nothing for a %s check",
    (status) => {
      expect(
        items({ health: [healthRow("mongo", "primary", status)] }),
      ).toEqual([]);
    },
  );

  it("links a failing check to the health page filtered by its area and status", () => {
    const [down] = items({ health: [healthRow("meili", "search", "down")] });
    expect(down?.href.startsWith("/health?")).toBe(true);
    const params = query(down?.href ?? "");
    expect(params.get("area")).toBe("meili");
    expect(params.get("status")).toBe("down");

    const [degraded] = items({
      health: [healthRow("s3", "bucket", "degraded")],
    });
    expect(degraded?.href.startsWith("/health?")).toBe(true);
    const degradedParams = query(degraded?.href ?? "");
    expect(degradedParams.get("area")).toBe("s3");
    expect(degradedParams.get("status")).toBe("degraded");
  });

  it("raises one item per failing check", () => {
    const result = items({
      health: [
        healthRow("postgres", "primary", "down"),
        healthRow("postgres", "replica", "down"),
        healthRow("redis", "shared", "degraded"),
        healthRow("mongo", "primary", "ok"),
      ],
    });
    expect(result).toHaveLength(3);
  });
});

describe("attentionItems: filesystems", () => {
  it("raises a critical item for a filesystem at 95%", () => {
    const result = items({
      host: host({ filesystems: [filesystem("/", 95)] }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises a critical item for a full filesystem", () => {
    const result = items({
      host: host({ filesystems: [filesystem("/", 100)] }),
    });
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises a warning for a filesystem at 85%", () => {
    const result = items({
      host: host({ filesystems: [filesystem("/data", 85)] }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it("raises a warning, not a critical item, just under 95%", () => {
    const result = items({
      host: host({ filesystems: [filesystem("/data", 94.9)] }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it("raises nothing just under 85%", () => {
    expect(
      items({ host: host({ filesystems: [filesystem("/", 84.9)] }) }),
    ).toEqual([]);
  });

  it("links a filling filesystem to the storage page", () => {
    const [item] = items({
      host: host({ filesystems: [filesystem("/", 97)] }),
    });
    expect(item?.href.startsWith("/storage")).toBe(true);
  });

  it("raises one item per filling filesystem", () => {
    const result = items({
      host: host({
        filesystems: [
          filesystem("/", 96),
          filesystem("/var/lib/docker", 90),
          filesystem("/boot", 10),
        ],
      }),
    });
    expect(result.map((item) => item.severity)).toEqual([
      "critical",
      "warning",
    ]);
  });
});

describe("attentionItems: containers", () => {
  it("raises a critical item for a stopped platform container", () => {
    const result = items({ containers: [container({ state: "exited" })] });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises a critical item for a stopped production app", () => {
    const result = items({
      containers: [
        container({ role: "app", slot: "production", state: "exited" }),
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises a warning for an unhealthy container", () => {
    const result = items({
      containers: [container({ state: "running", health: "unhealthy" })],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it("raises nothing for containers that need no attention", () => {
    expect(
      items({
        containers: [
          container({ role: "app", slot: "preview", state: "exited" }),
          container({ role: "other", state: "exited" }),
          container({ role: "platform", state: "running", health: "starting" }),
          container({ role: "platform", state: "running", health: "healthy" }),
        ],
      }),
    ).toEqual([]);
  });

  it("links a container item to the container's page by its encoded id", () => {
    const id = "weird id/with#chars";
    const [item] = items({ containers: [container({ id, state: "exited" })] });
    expect(item?.href).toBe(`/containers/${encodeURIComponent(id)}`);
  });

  it("links a hex container id unchanged", () => {
    const id =
      "c0ffee0000000000000000000000000000000000000000000000000000000000";
    const [item] = items({ containers: [container({ id, state: "exited" })] });
    expect(item?.href).toBe(`/containers/${id}`);
  });
});

describe("attentionItems: pressure", () => {
  function withPressure(pressure: Partial<Pressure>): ForgeHostSnapshot {
    return host({
      pressure: { cpu: null, memory: null, io: null, ...pressure },
    });
  }

  it("warns when memory stalls reach 10% over ten seconds", () => {
    const result = items({
      host: withPressure({ memory: pressureResource(10, 0) }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it("stays quiet when memory stalls are under 10%", () => {
    expect(
      items({ host: withPressure({ memory: pressureResource(9.99, 50) }) }),
    ).toEqual([]);
  });

  it("warns when every task stalls on IO 25% of the last ten seconds", () => {
    const result = items({
      host: withPressure({ io: pressureResource(0, 25) }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("warning");
  });

  it("reads IO pressure from full, not some", () => {
    expect(
      items({ host: withPressure({ io: pressureResource(90, 24.9) }) }),
    ).toEqual([]);
  });

  it("stays quiet when IO full pressure is not reported", () => {
    expect(
      items({ host: withPressure({ io: pressureResource(90, null) }) }),
    ).toEqual([]);
  });

  it("raises one warning each for memory and IO pressure", () => {
    const result = items({
      host: withPressure({
        memory: pressureResource(40, 30),
        io: pressureResource(60, 50),
      }),
    });
    expect(result).toHaveLength(2);
    expect(result.every((item) => item.severity === "warning")).toBe(true);
  });

  it("raises nothing for CPU pressure", () => {
    expect(
      items({ host: withPressure({ cpu: pressureResource(99, 99) }) }),
    ).toEqual([]);
  });

  it("raises nothing when the host reports no pressure", () => {
    expect(items({ host: host({ pressure: null }) })).toEqual([]);
  });
});

describe("attentionItems: sensors", () => {
  it("raises a critical item for a temperature at its critical limit", () => {
    const result = items({
      host: host({ sensors: [sensor({ value: 100, critical: 100, max: 90 })] }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("uses the critical limit rather than max when both are published", () => {
    expect(
      items({
        host: host({
          sensors: [sensor({ value: 95, critical: 100, max: 90 })],
        }),
      }),
    ).toEqual([]);
  });

  it("falls back to max when no critical limit is published", () => {
    const result = items({
      host: host({ sensors: [sensor({ value: 90, critical: null, max: 90 })] }),
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("critical");
  });

  it("raises nothing for a temperature below its limit", () => {
    expect(
      items({
        host: host({
          sensors: [sensor({ value: 89.9, critical: null, max: 90 })],
        }),
      }),
    ).toEqual([]);
  });

  it("raises nothing for a temperature sensor without limits", () => {
    expect(
      items({
        host: host({
          sensors: [sensor({ value: 150, critical: null, max: null })],
        }),
      }),
    ).toEqual([]);
  });

  it("raises nothing for a non-temperature sensor over its limit", () => {
    expect(
      items({
        host: host({
          sensors: [
            sensor({
              kind: "fan",
              key: "fan1",
              value: 9_000,
              critical: 5_000,
              max: 4_000,
            }),
            sensor({
              kind: "voltage",
              key: "in0",
              value: 20,
              critical: null,
              max: 12,
            }),
          ],
        }),
      }),
    ).toEqual([]);
  });
});

describe("attentionItems: composition", () => {
  it("with no host, reports only health and container items", () => {
    const result = items({
      host: null,
      health: [healthRow("postgres", "primary", "down")],
      containers: [container({ state: "running", health: "unhealthy" })],
    });
    expect(result).toHaveLength(2);
    expect(result.some((item) => item.href.startsWith("/health?"))).toBe(true);
    expect(result.some((item) => item.href.startsWith("/containers/"))).toBe(
      true,
    );
  });

  it("reports nothing for a quiet host", () => {
    expect(
      items({
        health: [healthRow("postgres", "primary", "ok")],
        containers: [container()],
      }),
    ).toEqual([]);
  });

  const busy = (): AttentionItem[] =>
    items({
      host: host({
        filesystems: [
          filesystem("/", 90),
          filesystem("/data", 99),
          filesystem("/srv", 86),
        ],
        pressure: {
          cpu: null,
          memory: pressureResource(30, 10),
          io: pressureResource(30, 40),
        },
        sensors: [
          sensor({ key: "temp1", value: 105, critical: 100 }),
          sensor({ key: "temp2", value: 101, critical: 100 }),
        ],
      }),
      health: [
        healthRow("redis", "shared", "degraded"),
        healthRow("postgres", "primary", "down"),
        healthRow("postgres", "replica", "down"),
        healthRow("mongo", "primary", "degraded"),
      ],
      containers: [
        container({
          id: "a".repeat(64),
          state: "running",
          health: "unhealthy",
        }),
        container({ id: "b".repeat(64), state: "exited" }),
        container({
          id: "c".repeat(64),
          role: "app",
          slot: "production",
          state: "exited",
        }),
        container({
          id: "d".repeat(64),
          state: "running",
          health: "unhealthy",
        }),
      ],
    });

  it("raises every expected item on a busy host", () => {
    // health: 2 down + 2 degraded; filesystems: 1 critical + 2 warnings;
    // containers: 2 down + 2 unhealthy; pressure: 2 warnings; sensors: 2 critical.
    const result = busy();
    expect(result).toHaveLength(15);
    expect(result.filter((item) => item.severity === "critical")).toHaveLength(
      7,
    );
    expect(result.filter((item) => item.severity === "warning")).toHaveLength(
      8,
    );
  });

  it("puts every critical item before every warning", () => {
    const severities = busy().map((item) => item.severity);
    const firstWarning = severities.indexOf("warning");
    const lastCritical = severities.lastIndexOf("critical");
    expect(firstWarning).toBeGreaterThan(lastCritical);
  });

  it("gives every item a distinct id", () => {
    const ids = busy().map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every item a title", () => {
    for (const item of busy()) expect(item.title.length).toBeGreaterThan(0);
  });
});

let alertCounter = 0;

function firing(
  name: string,
  overrides: Partial<ObservabilityAlert> & {
    extraLabels?: Record<string, string>;
  } = {},
): ObservabilityAlert {
  alertCounter += 1;
  const { extraLabels, ...rest } = overrides;
  return {
    fingerprint: `fp-${alertCounter}`,
    name,
    severity: "warning",
    state: "active",
    startsAt: "2026-12-18T10:00:00Z",
    endsAt: null,
    summary: "",
    labels: { alertname: name, ...extraLabels },
    annotations: {},
    silencedBy: [],
    inhibitedBy: [],
    ...rest,
  };
}

function alertItems(alerts: readonly ObservabilityAlert[]): AttentionItem[] {
  return attentionItems({
    host: host(),
    containers: [],
    health: [],
    alerts,
  }).filter((item) => item.id.startsWith("alert:"));
}

describe("attentionItems: alerts", () => {
  it("raises one item per firing alert name", () => {
    const result = alertItems([
      firing("DiskFull", { extraLabels: { instance: "a" } }),
      firing("HighCPU", { extraLabels: { instance: "a" } }),
      firing("DiskFull", { extraLabels: { instance: "b" } }),
    ]);
    expect(result.map((item) => item.id).sort()).toEqual([
      "alert:DiskFull",
      "alert:HighCPU",
    ]);
  });

  it("is critical when the alert pages", () => {
    const [item] = alertItems([firing("DiskFull", { severity: "page" })]);
    expect(item?.severity).toBe("critical");
  });

  it("is a warning for any other severity, or none", () => {
    for (const severity of ["warning", "critical", null]) {
      const [item] = alertItems([firing("DiskFull", { severity })]);
      expect(item?.severity).toBe("warning");
    }
  });

  it("is critical when any alert in the group pages", () => {
    const [item] = alertItems([
      firing("DiskFull", { extraLabels: { instance: "a" } }),
      firing("DiskFull", { severity: "page", extraLabels: { instance: "b" } }),
    ]);
    expect(item?.severity).toBe("critical");
  });

  it("titles a single alert with its summary", () => {
    const [item] = alertItems([
      firing("DiskFull", { summary: "Disk / is full" }),
    ]);
    expect(item?.title).toBe("DiskFull · Disk / is full");
  });

  it("titles an alert by name alone when the summary repeats the name", () => {
    const [item] = alertItems([firing("DiskFull", { summary: "DiskFull" })]);
    expect(item?.title).toBe("DiskFull");
  });

  it("titles a group with its shared summary and a count", () => {
    const [item] = alertItems(
      ["a", "b", "c"].map((instance) =>
        firing("HighCPU", { summary: "CPU hot", extraLabels: { instance } }),
      ),
    );
    expect(item?.title).toBe("HighCPU · CPU hot ×3");
  });

  it("titles a group by name and count when summaries differ", () => {
    const [item] = alertItems([
      firing("HighCPU", {
        summary: "CPU hot on a",
        extraLabels: { instance: "a" },
      }),
      firing("HighCPU", {
        summary: "CPU hot on b",
        extraLabels: { instance: "b" },
      }),
    ]);
    expect(item?.title).toBe("HighCPU ×2");
  });

  it("details a single alert by instance, then mountpoint, then job", () => {
    const detail = (extraLabels: Record<string, string>) =>
      alertItems([firing("DiskFull", { extraLabels })])[0]?.detail;
    expect(
      detail({ instance: "forge:9100", mountpoint: "/", job: "node" }),
    ).toBe("forge:9100");
    expect(detail({ mountpoint: "/data", job: "node" })).toBe("/data");
    expect(detail({ job: "node" })).toBe("node");
    expect(detail({ device: "sda" })).toBeNull();
  });

  it("details a group by the values of the labels that differ", () => {
    const [item] = alertItems(
      ["a", "b", "c"].map((instance) =>
        firing("HighCPU", { extraLabels: { instance, job: "node" } }),
      ),
    );
    expect(item?.detail).toBe("a, b, c");
  });

  it("shows the first four differing values and counts the rest", () => {
    const [item] = alertItems(
      ["a", "b", "c", "d", "e", "f"].map((instance) =>
        firing("HighCPU", { extraLabels: { instance, job: "node" } }),
      ),
    );
    expect(item?.detail).toBe("a, b, c, d +2");
  });

  it("links to the alerts page searched by the alert name", () => {
    const [item] = alertItems([firing("DiskFull")]);
    const url = new URL(item?.href ?? "", "http://forge.local");
    expect(url.pathname).toBe("/observability/alerts");
    expect(url.searchParams.get("q")).toBe("DiskFull");
  });

  it("leaves out suppressed, unprocessed and heartbeat alerts", () => {
    expect(
      alertItems([
        firing("DiskFull", { state: "suppressed" }),
        firing("HighCPU", { state: "unprocessed" }),
        firing("Watchdog", { extraLabels: { heartbeat: "true" } }),
      ]),
    ).toEqual([]);
  });

  it("counts only the firing alerts of a group", () => {
    const [item] = alertItems([
      firing("HighCPU", { summary: "CPU hot", extraLabels: { instance: "a" } }),
      firing("HighCPU", { summary: "CPU hot", extraLabels: { instance: "b" } }),
      firing("HighCPU", {
        summary: "CPU hot",
        state: "suppressed",
        extraLabels: { instance: "c" },
      }),
    ]);
    expect(item?.title).toBe("HighCPU · CPU hot ×2");
    expect(item?.detail).toBe("a, b");
  });

  it("treats an empty alert list like no alerts at all", () => {
    const health = [healthRow("postgres", "primary", "down")];
    expect(
      attentionItems({ host: host(), containers: [], health, alerts: [] }),
    ).toEqual(attentionItems({ host: host(), containers: [], health }));
  });

  it("puts firing alerts before failing checks", () => {
    const result = attentionItems({
      host: host(),
      containers: [],
      health: [healthRow("postgres", "primary", "down")],
      alerts: [firing("DiskFull", { severity: "page" })],
    });
    expect(result[0]?.id).toBe("alert:DiskFull");
    expect(result).toHaveLength(2);
  });
});
