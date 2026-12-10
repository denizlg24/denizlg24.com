import { describe, expect, it } from "bun:test";
import {
  type ForgeHealth,
  type ForgeHealthArea,
  type ForgeHealthCheck,
  type ForgeHealthSnapshot,
  type ForgeHealthSnapshotCheck,
  forgeHealthSnapshotSchema,
} from "@repo/schemas/cloud";

import { buildSnapshot } from "./monitor";

const HOST_AT = "2026-12-10T12:00:00.000Z";
const POSTGRES_AT = "2026-12-10T11:59:55.000Z";
const SITES_AT = "2026-12-10T11:59:40.000Z";

function hostCheck(status: ForgeHealthCheck["status"]): ForgeHealthCheck {
  return {
    status,
    latencyMs: 20,
    consecutiveFailures: status === "ok" ? 0 : 1,
    lastOkAt: HOST_AT,
    message: status === "ok" ? null : "HTTP 500",
  };
}

function groupCheck(
  status: ForgeHealthSnapshotCheck["status"],
  sampledAt: string | null,
): ForgeHealthSnapshotCheck {
  return {
    status,
    latencyMs: sampledAt === null ? null : 15,
    consecutiveFailures: 0,
    lastOkAt: sampledAt,
    message: null,
    sampledAt,
  };
}

const HOST: ForgeHealth = {
  service: "forge-health",
  status: "degraded",
  sampledAt: HOST_AT,
  ageMs: 1_200,
  overruns: 4,
  pressure: {
    cpu: { some: 3, full: null },
    memory: { some: 1, full: 0 },
    io: { some: 2, full: 1 },
  },
  memory: { totalMb: 16384, availableMb: 4096 },
  load: { one: 1.5, five: 1.2, fifteen: 1 },
  checks: {
    docker: hostCheck("ok"),
    agent: hostCheck("ok"),
    edge: hostCheck("degraded"),
    tunnel: hostCheck("ok"),
  },
};

const STARTING: ForgeHealth = {
  service: "forge-health",
  status: "starting",
  sampledAt: null,
  ageMs: null,
  overruns: 0,
  pressure: null,
  memory: null,
  load: null,
  checks: { docker: hostCheck("ok"), agent: hostCheck("ok") },
};

function group(
  area: ForgeHealthArea,
  checks: Record<string, ForgeHealthSnapshotCheck>,
): {
  area: ForgeHealthArea;
  snapshot: () => Record<string, ForgeHealthSnapshotCheck>;
} {
  return { area, snapshot: () => checks };
}

const GROUPS = [
  group("postgres", { postgres: groupCheck("ok", POSTGRES_AT) }),
  group("sites", {
    "denizlg24.com#container": groupCheck("slow", SITES_AT),
    "denizlg24.com#edge": groupCheck("ok", SITES_AT),
  }),
];

function located(
  snapshot: ForgeHealthSnapshot,
  name: string,
): { area: string; check: ForgeHealthSnapshotCheck }[] {
  const found: { area: string; check: ForgeHealthSnapshotCheck }[] = [];
  for (const [area, checks] of Object.entries(snapshot.areas)) {
    const check = checks?.[name];
    if (check) found.push({ area, check });
  }
  return found;
}

describe("buildSnapshot", () => {
  it("validates against the snapshot schema", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => HOST },
      groups: GROUPS,
    });
    expect(forgeHealthSnapshotSchema.safeParse(result).success).toBe(true);
  });

  it("carries the host summary at the top level", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => HOST },
      groups: GROUPS,
    });
    expect({
      service: result.service,
      status: result.status,
      sampledAt: result.sampledAt,
      ageMs: result.ageMs,
      overruns: result.overruns,
      pressure: result.pressure,
      memory: result.memory,
      load: result.load,
    }).toEqual({
      service: HOST.service,
      status: HOST.status,
      sampledAt: HOST.sampledAt,
      ageMs: HOST.ageMs,
      overruns: HOST.overruns,
      pressure: HOST.pressure,
      memory: HOST.memory,
      load: HOST.load,
    });
  });

  it("files each group's checks under its area with their own sampledAt", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => HOST },
      groups: GROUPS,
    });
    expect(result.areas.postgres?.postgres).toEqual(
      groupCheck("ok", POSTGRES_AT),
    );
    expect(result.areas.sites?.["denizlg24.com#container"]).toEqual(
      groupCheck("slow", SITES_AT),
    );
    expect(result.areas.sites?.["denizlg24.com#edge"]?.sampledAt).toBe(
      SITES_AT,
    );
  });

  it("includes the host sampler's checks stamped with the host sample time", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => HOST },
      groups: [],
    });
    for (const [name, expected] of [
      ["docker", HOST.checks.docker],
      ["agent", HOST.checks.agent],
      ["edge", HOST.checks.edge],
      ["tunnel", HOST.checks.tunnel],
    ] as const) {
      if (expected === undefined) throw new Error(`fixture lacks ${name}`);
      const stamped: ForgeHealthSnapshotCheck = {
        ...expected,
        sampledAt: HOST_AT,
      };
      const found = located(result, name);
      expect(found.length).toBe(1);
      expect(found[0]?.check).toEqual(stamped);
    }
  });

  it("includes no host check the sampler does not run", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => STARTING },
      groups: [],
    });
    expect(located(result, "edge")).toEqual([]);
    expect(located(result, "tunnel")).toEqual([]);
  });

  it("stamps host checks with a null sampledAt before the first sample", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => STARTING },
      groups: [],
    });
    expect(forgeHealthSnapshotSchema.safeParse(result).success).toBe(true);
    expect(located(result, "docker")[0]?.check.sampledAt).toBeNull();
    expect(result.status).toBe("starting");
  });

  it("accepts a group with no checks yet", () => {
    const result = buildSnapshot({
      sampler: { snapshot: () => HOST },
      groups: [group("s3", {}), ...GROUPS],
    });
    expect(forgeHealthSnapshotSchema.safeParse(result).success).toBe(true);
    expect(Object.keys(result.areas.s3 ?? {})).toEqual([]);
  });

  it("reads the groups at call time", () => {
    let checks: Record<string, ForgeHealthSnapshotCheck> = {
      postgres: groupCheck("ok", POSTGRES_AT),
    };
    const live = { area: "postgres" as const, snapshot: () => checks };
    const options = { sampler: { snapshot: () => HOST }, groups: [live] };
    expect(buildSnapshot(options).areas.postgres?.postgres?.status).toBe("ok");
    checks = { postgres: groupCheck("degraded", HOST_AT) };
    expect(buildSnapshot(options).areas.postgres?.postgres?.status).toBe(
      "degraded",
    );
  });
});
