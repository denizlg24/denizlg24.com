import { describe, expect, it } from "bun:test";
import type {
  ForgeHealthSnapshot,
  ForgeHealthSnapshotCheck,
} from "@repo/schemas/cloud";

import { renderMetrics } from "./metrics";

const AT = "2026-12-10T12:00:00.000Z";

function check(
  status: ForgeHealthSnapshotCheck["status"],
  overrides: Partial<ForgeHealthSnapshotCheck> = {},
): ForgeHealthSnapshotCheck {
  return {
    status,
    latencyMs: 12,
    consecutiveFailures: 0,
    lastOkAt: AT,
    message: null,
    sampledAt: AT,
    ...overrides,
  };
}

const WEIRD_NAME = 'we"ird\\name\nwith newline';

function snapshot(
  areas: ForgeHealthSnapshot["areas"],
  pressure: ForgeHealthSnapshot["pressure"] = {
    cpu: { some: 3.25, full: null },
    memory: { some: 1.5, full: 0.75 },
    io: { some: 2.5, full: 1.25 },
  },
): ForgeHealthSnapshot {
  return {
    service: "forge-health",
    status: "ok",
    sampledAt: AT,
    ageMs: 1_000,
    overruns: 0,
    pressure,
    memory: { totalMb: 16384, availableMb: 8192 },
    load: { one: 0.5, five: 0.4, fifteen: 0.3 },
    areas,
  };
}

interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/** Parses the exposition format, unescaping label values per the spec. */
function parse(text: string): { samples: Sample[]; malformed: string[] } {
  const samples: Sample[] = [];
  const malformed: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const head = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{.*\})?\s+(\S+)(\s+\d+)?$/.exec(
      line,
    );
    if (!head?.[1] || !head[3]) {
      malformed.push(line);
      continue;
    }
    const labels: Record<string, string> = {};
    const body = head[2] ? head[2].slice(1, -1) : "";
    const pattern = /\s*([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"\s*,?/y;
    let index = 0;
    let ok = true;
    while (index < body.length) {
      pattern.lastIndex = index;
      const match = pattern.exec(body);
      if (!match?.[1] || match[2] === undefined) {
        ok = false;
        break;
      }
      labels[match[1]] = match[2].replace(/\\(["\\n])/g, (_, char: string) =>
        char === "n" ? "\n" : char,
      );
      index = pattern.lastIndex;
    }
    if (!ok) {
      malformed.push(line);
      continue;
    }
    samples.push({ name: head[1], labels, value: Number(head[3]) });
  }
  return { samples, malformed };
}

function find(
  samples: Sample[],
  name: string,
  area: string,
  checkName: string,
): Sample | undefined {
  return samples.find(
    (sample) =>
      sample.name === name &&
      sample.labels.area === area &&
      sample.labels.check === checkName,
  );
}

const AREAS: ForgeHealthSnapshot["areas"] = {
  postgres: { postgres: check("ok", { latencyMs: 12 }) },
  redis: {
    shared: check("slow", { latencyMs: 750 }),
    shortn: check("degraded", {
      consecutiveFailures: 1,
      message: "PING refused",
    }),
  },
  sites: {
    "denizlg24.com#container": check("down", {
      latencyMs: 4,
      consecutiveFailures: 3,
      message: "GET http://127.0.0.1:4301/api/health answered 502",
    }),
    "denizlg24.com#edge": check("ok", { latencyMs: 250 }),
  },
  storage: { "mount:/mnt/hdd": check("ok", { latencyMs: 1 }) },
};

describe("renderMetrics", () => {
  it("renders only well-formed sample lines", () => {
    const { malformed } = parse(renderMetrics(snapshot(AREAS)));
    expect(malformed).toEqual([]);
  });

  it("reports up as 1 for an ok check", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    expect(
      find(samples, "forge_health_check_up", "postgres", "postgres")?.value,
    ).toBe(1);
  });

  it("reports up as 0 for a down check", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    expect(
      find(samples, "forge_health_check_up", "sites", "denizlg24.com#container")
        ?.value,
    ).toBe(0);
  });

  it("reports up as 1 for slow and degraded checks", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    expect(
      find(samples, "forge_health_check_up", "redis", "shared")?.value,
    ).toBe(1);
    expect(
      find(samples, "forge_health_check_up", "redis", "shortn")?.value,
    ).toBe(1);
  });

  it("emits an up sample for every check in every area", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    const up = samples
      .filter((sample) => sample.name === "forge_health_check_up")
      .map((sample) => `${sample.labels.area}/${sample.labels.check}`)
      .sort();
    expect(up).toEqual(
      [
        "postgres/postgres",
        "redis/shared",
        "redis/shortn",
        "sites/denizlg24.com#container",
        "sites/denizlg24.com#edge",
        "storage/mount:/mnt/hdd",
      ].sort(),
    );
  });

  it("reports latency in seconds", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    expect(
      find(
        samples,
        "forge_health_check_latency_seconds",
        "postgres",
        "postgres",
      )?.value,
    ).toBeCloseTo(0.012, 9);
    expect(
      find(samples, "forge_health_check_latency_seconds", "redis", "shared")
        ?.value,
    ).toBeCloseTo(0.75, 9);
  });

  it("reports consecutive failures", () => {
    const { samples } = parse(renderMetrics(snapshot(AREAS)));
    expect(
      find(
        samples,
        "forge_health_check_consecutive_failures",
        "sites",
        "denizlg24.com#container",
      )?.value,
    ).toBe(3);
    expect(
      find(
        samples,
        "forge_health_check_consecutive_failures",
        "postgres",
        "postgres",
      )?.value,
    ).toBe(0);
  });

  it("declares a TYPE for each check family", () => {
    const text = renderMetrics(snapshot(AREAS));
    for (const family of [
      "forge_health_check_up",
      "forge_health_check_latency_seconds",
      "forge_health_check_consecutive_failures",
    ]) {
      expect(text).toMatch(new RegExp(`^# TYPE ${family} \\w+$`, "m"));
    }
    expect(text).toMatch(/^# TYPE forge_health_check_up gauge$/m);
  });

  it("escapes quotes, backslashes and newlines in labels", () => {
    const { samples, malformed } = parse(
      renderMetrics(snapshot({ postgres: { [WEIRD_NAME]: check("ok") } })),
    );
    expect(malformed).toEqual([]);
    expect(
      find(samples, "forge_health_check_up", "postgres", WEIRD_NAME)?.value,
    ).toBe(1);
  });

  it("puts no URL in any label", () => {
    const text = renderMetrics(snapshot(AREAS));
    const { samples } = parse(text);
    for (const sample of samples) {
      for (const value of Object.values(sample.labels)) {
        expect(value).not.toMatch(/[a-z]+:\/\//i);
      }
    }
    expect(text).not.toContain("http://127.0.0.1:4301");
  });

  it("renders PSI gauges for cpu, memory and io", () => {
    const text = renderMetrics(snapshot(AREAS));
    const { samples } = parse(text);
    const pressure = samples.filter((sample) =>
      sample.name.includes("pressure"),
    );
    expect(pressure.length).toBeGreaterThanOrEqual(3);
    const described = pressure
      .map(
        (sample) => `${sample.name} ${Object.values(sample.labels).join(" ")}`,
      )
      .join("\n");
    expect(described).toContain("cpu");
    expect(described).toContain("memory");
    expect(described).toContain("io");
    expect(text).toMatch(/^# TYPE \S*pressure\S* gauge$/m);
  });

  it("renders check metrics when the host has no pressure reading", () => {
    const { malformed, samples } = parse(renderMetrics(snapshot(AREAS, null)));
    expect(malformed).toEqual([]);
    expect(
      find(samples, "forge_health_check_up", "postgres", "postgres")?.value,
    ).toBe(1);
  });

  it("renders an empty snapshot", () => {
    const { malformed } = parse(renderMetrics(snapshot({})));
    expect(malformed).toEqual([]);
  });
});
