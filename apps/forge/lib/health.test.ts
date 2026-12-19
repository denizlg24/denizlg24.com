import { describe, expect, it } from "bun:test";
import type {
  ForgeHealthSnapshot,
  ForgeHealthSnapshotCheck,
  OpsHealth,
} from "@repo/schemas/cloud";

import {
  areaLabel,
  type CheckStatus,
  type HealthRow,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
  worstStatus,
} from "./health";

function snapshotCheck(
  overrides: Partial<ForgeHealthSnapshotCheck> = {},
): ForgeHealthSnapshotCheck {
  return {
    status: "ok",
    latencyMs: 4,
    consecutiveFailures: 0,
    lastOkAt: "2026-12-18T09:59:00.000Z",
    message: null,
    sampledAt: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

function snapshot(areas: ForgeHealthSnapshot["areas"]): ForgeHealthSnapshot {
  return {
    service: "forge-health",
    status: "ok",
    sampledAt: "2026-12-18T10:00:00.000Z",
    ageMs: 1_000,
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    areas,
  };
}

function row(status: CheckStatus, id: string = status): HealthRow {
  return {
    id,
    area: "host",
    check: id,
    site: null,
    status,
    latencyMs: null,
    consecutiveFailures: null,
    lastOkAt: null,
    sampledAt: null,
    message: null,
  };
}

const OPS_TIMESTAMP = "2026-12-18T11:30:00.000Z";

function opsHealth(): OpsHealth {
  const check = (
    status: OpsHealth["status"],
    latencyMs: number | null,
    message: string | null,
  ) => ({ status, latencyMs, message });
  return {
    status: "degraded",
    timestamp: OPS_TIMESTAMP,
    checks: {
      postgres: check("ok", 3, null),
      mongodb: check("ok", 5, null),
      mongot: check("degraded", 900, "slow search"),
      redis: check("ok", 1, null),
      meilisearch: check("down", null, "connection refused"),
      disk: check("ok", null, "42% used"),
      tunnel: check("unknown", null, null),
      forge: check("ok", 12, "0/2 building"),
    },
  };
}

describe("healthRowsFromSnapshot", () => {
  it("makes one row per check across every area", () => {
    const rows = healthRowsFromSnapshot(
      snapshot({
        postgres: { primary: snapshotCheck(), replica: snapshotCheck() },
        redis: { shared: snapshotCheck() },
        sites: {
          "denizlg24.com#container": snapshotCheck(),
          "denizlg24.com#edge": snapshotCheck(),
        },
      }),
    );
    expect(rows.map((entry) => entry.id).sort()).toEqual(
      [
        "postgres/primary",
        "postgres/replica",
        "redis/shared",
        "sites/denizlg24.com#container",
        "sites/denizlg24.com#edge",
      ].sort(),
    );
  });

  it("copies the check's fields onto the row", () => {
    const [entry] = healthRowsFromSnapshot(
      snapshot({
        mongo: {
          primary: snapshotCheck({
            status: "degraded",
            latencyMs: 812,
            consecutiveFailures: 3,
            lastOkAt: "2026-12-18T09:00:00.000Z",
            message: "replication lag 40s",
            sampledAt: "2026-12-18T09:05:00.000Z",
          }),
        },
      }),
    );
    expect(entry).toEqual({
      id: "mongo/primary",
      area: "mongo",
      check: "primary",
      site: null,
      status: "degraded",
      latencyMs: 812,
      consecutiveFailures: 3,
      lastOkAt: "2026-12-18T09:00:00.000Z",
      sampledAt: "2026-12-18T09:05:00.000Z",
      message: "replication lag 40s",
    });
  });

  it("keeps nulls from the check", () => {
    const [entry] = healthRowsFromSnapshot(
      snapshot({
        s3: {
          bucket: snapshotCheck({
            status: "down",
            latencyMs: null,
            lastOkAt: null,
            sampledAt: null,
            message: null,
            consecutiveFailures: 7,
          }),
        },
      }),
    );
    expect(entry?.latencyMs).toBeNull();
    expect(entry?.lastOkAt).toBeNull();
    expect(entry?.sampledAt).toBeNull();
    expect(entry?.message).toBeNull();
    expect(entry?.consecutiveFailures).toBe(7);
    expect(entry?.status).toBe("down");
  });

  it("splits a site check name into hostname and probe", () => {
    const rows = healthRowsFromSnapshot(
      snapshot({
        sites: {
          "blog.denizlg24.com#container": snapshotCheck(),
          "blog.denizlg24.com#edge": snapshotCheck(),
        },
      }),
    );
    const byCheck = new Map(rows.map((entry) => [entry.check, entry]));
    expect(byCheck.get("blog.denizlg24.com#container")?.site).toEqual({
      hostname: "blog.denizlg24.com",
      probe: "container",
    });
    expect(byCheck.get("blog.denizlg24.com#edge")?.site).toEqual({
      hostname: "blog.denizlg24.com",
      probe: "edge",
    });
  });

  it("splits a site check name on its last separator", () => {
    const [entry] = healthRowsFromSnapshot(
      snapshot({ sites: { "odd#host#edge": snapshotCheck() } }),
    );
    expect(entry?.site).toEqual({ hostname: "odd#host", probe: "edge" });
  });

  it("gives a check name without a separator no site", () => {
    const [entry] = healthRowsFromSnapshot(
      snapshot({ host: { docker: snapshotCheck() } }),
    );
    expect(entry?.site).toBeNull();
  });

  it("yields no rows from a snapshot with no areas", () => {
    expect(healthRowsFromSnapshot(snapshot({}))).toEqual([]);
  });

  it("keeps an area it does not know", () => {
    const [entry] = healthRowsFromSnapshot(
      snapshot({ quantum: { flux: snapshotCheck() } }),
    );
    expect(entry?.id).toBe("quantum/flux");
    expect(entry?.area).toBe("quantum");
  });
});

describe("healthRowsFromChecks", () => {
  const expectedArea: Record<keyof OpsHealth["checks"], string> = {
    postgres: "postgres",
    mongodb: "mongo",
    mongot: "mongo",
    redis: "redis",
    meilisearch: "meili",
    disk: "storage",
    tunnel: "edge",
    forge: "host",
  };

  it("makes one row per control-plane check", () => {
    const rows = healthRowsFromChecks(opsHealth());
    expect(rows.map((entry) => entry.check).sort()).toEqual(
      Object.keys(expectedArea).sort(),
    );
  });

  it("maps each check to its sentinel area", () => {
    const rows = healthRowsFromChecks(opsHealth());
    const areas = Object.fromEntries(
      rows.map((entry) => [entry.check, entry.area]),
    );
    expect(areas).toEqual(expectedArea);
  });

  it("copies status, latency and message from each check", () => {
    const health = opsHealth();
    const rows = healthRowsFromChecks(health);
    for (const [name, check] of Object.entries(health.checks)) {
      const entry = rows.find((candidate) => candidate.check === name);
      expect(entry?.status).toBe(check.status);
      expect(entry?.latencyMs).toBe(check.latencyMs);
      expect(entry?.message).toBe(check.message);
    }
  });

  it("has no failure count or last-ok time, and is sampled at the health timestamp", () => {
    for (const entry of healthRowsFromChecks(opsHealth())) {
      expect(entry.consecutiveFailures).toBeNull();
      expect(entry.lastOkAt).toBeNull();
      expect(entry.sampledAt).toBe(OPS_TIMESTAMP);
    }
  });

  it("gives every row a distinct id", () => {
    const ids = healthRowsFromChecks(opsHealth()).map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("worstStatus", () => {
  it("is unknown for no rows", () => {
    expect(worstStatus([])).toBe("unknown");
  });

  it("is ok when every row is ok", () => {
    expect(worstStatus([row("ok", "a"), row("ok", "b")])).toBe("ok");
  });

  it("ranks down above every other status", () => {
    expect(
      worstStatus([
        row("ok"),
        row("slow"),
        row("unknown"),
        row("degraded"),
        row("down"),
      ]),
    ).toBe("down");
  });

  it("ranks degraded above slow, unknown and ok", () => {
    expect(
      worstStatus([row("ok"), row("slow"), row("degraded"), row("unknown")]),
    ).toBe("degraded");
  });

  it("ranks slow above unknown and ok", () => {
    expect(worstStatus([row("unknown"), row("slow"), row("ok")])).toBe("slow");
  });

  it("ranks unknown above ok", () => {
    expect(worstStatus([row("ok"), row("unknown")])).toBe("unknown");
  });

  it("does not depend on row order", () => {
    const rows = [row("slow"), row("down"), row("ok")];
    expect(worstStatus(rows)).toBe(worstStatus([...rows].reverse()));
  });
});

describe("areaLabel", () => {
  it.each([
    ["postgres", "Postgres"],
    ["mongo", "MongoDB"],
    ["meili", "Meilisearch"],
    ["s3", "S3"],
    ["control", "Control plane"],
    ["sites", "Sites"],
  ])("labels %s as %s", (area, label) => {
    expect(areaLabel(area)).toBe(label);
  });

  it("capitalises an area it does not know", () => {
    expect(areaLabel("foo")).toBe("Foo");
    expect(areaLabel("quantum")).toBe("Quantum");
  });
});
