import { describe, expect, it } from "bun:test";

import {
  ENGINES,
  type EngineInfo,
  engineById,
  engineHealthRows,
  engineStatus,
} from "./engines";
import type { CheckStatus, HealthRow } from "./health";

function sentinelRow(
  area: string,
  check: string,
  status: CheckStatus = "ok",
): HealthRow {
  return {
    id: `${area}/${check}`,
    area,
    check,
    site: null,
    status,
    latencyMs: 3,
    consecutiveFailures: status === "ok" ? 0 : 2,
    lastOkAt: null,
    sampledAt: "2026-12-18T10:00:00.000Z",
    message: null,
  };
}

function controlRow(
  area: string,
  check: string,
  status: CheckStatus = "ok",
): HealthRow {
  return {
    id: `${area}/${check}`,
    area,
    check,
    site: null,
    status,
    latencyMs: 3,
    consecutiveFailures: null,
    lastOkAt: null,
    sampledAt: "2026-12-18T10:00:00.000Z",
    message: null,
  };
}

const CONTROL_ROWS: HealthRow[] = [
  controlRow("postgres", "postgres"),
  controlRow("mongo", "mongodb"),
  controlRow("mongo", "mongot", "degraded"),
  controlRow("redis", "redis"),
  controlRow("meili", "meilisearch", "down"),
  controlRow("storage", "disk"),
  controlRow("edge", "tunnel"),
  controlRow("host", "forge"),
];

function engine(id: string): EngineInfo {
  const found = engineById(id);
  if (found === null) throw new Error(`no engine ${id}`);
  return found;
}

function checks(rows: readonly HealthRow[]): string[] {
  return rows.map((row) => row.check).sort();
}

describe("ENGINES and engineById", () => {
  it("lists postgres, mongodb, redis, meilisearch and s3", () => {
    expect(ENGINES.map((entry) => entry.id)).toEqual([
      "postgres",
      "mongodb",
      "redis",
      "meilisearch",
      "s3",
    ]);
  });

  it("finds each engine by its id", () => {
    for (const entry of ENGINES) {
      expect(engineById(entry.id)).toEqual(entry);
    }
  });

  it("returns null for an unknown id", () => {
    expect(engineById("mysql")).toBeNull();
    expect(engineById("")).toBeNull();
    expect(engineById("Postgres")).toBeNull();
  });
});

describe("engineHealthRows", () => {
  it("uses the sentinel's rows for the engine's area when there are any", () => {
    const sentinel = [
      sentinelRow("postgres", "primary"),
      sentinelRow("postgres", "connections", "slow"),
    ];
    const rows = engineHealthRows(engine("postgres"), [
      ...CONTROL_ROWS,
      ...sentinel,
      sentinelRow("redis", "shared"),
    ]);
    expect(rows).toEqual(sentinel);
  });

  it.each([
    ["postgres", "postgres"],
    ["mongodb", "mongo"],
    ["redis", "redis"],
    ["meilisearch", "meili"],
    ["s3", "s3"],
  ])("reads %s from the sentinel's %s area", (id, area) => {
    const own = sentinelRow(area, "probe");
    const rows = engineHealthRows(engine(id), [
      ...CONTROL_ROWS,
      own,
      sentinelRow("host", "docker"),
    ]);
    expect(rows).toEqual([own]);
  });

  it("falls back to the postgres check without sentinel rows for its area", () => {
    const rows = engineHealthRows(engine("postgres"), [
      ...CONTROL_ROWS,
      sentinelRow("redis", "shared"),
    ]);
    expect(checks(rows)).toEqual(["postgres"]);
  });

  it("falls back to both the mongodb and mongot checks for mongodb", () => {
    expect(checks(engineHealthRows(engine("mongodb"), CONTROL_ROWS))).toEqual([
      "mongodb",
      "mongot",
    ]);
  });

  it("falls back to the redis check for redis", () => {
    expect(checks(engineHealthRows(engine("redis"), CONTROL_ROWS))).toEqual([
      "redis",
    ]);
  });

  it("falls back to the meilisearch check for meilisearch", () => {
    expect(
      checks(engineHealthRows(engine("meilisearch"), CONTROL_ROWS)),
    ).toEqual(["meilisearch"]);
  });

  it("has no control-plane fallback for s3", () => {
    expect(engineHealthRows(engine("s3"), CONTROL_ROWS)).toEqual([]);
  });

  it("returns nothing when there are no rows at all", () => {
    for (const entry of ENGINES)
      expect(engineHealthRows(entry, [])).toEqual([]);
  });
});

describe("engineStatus", () => {
  it("is the worst status of the sentinel rows for the engine", () => {
    expect(
      engineStatus(engine("postgres"), [
        ...CONTROL_ROWS,
        sentinelRow("postgres", "primary", "ok"),
        sentinelRow("postgres", "replica", "degraded"),
        sentinelRow("redis", "shared", "down"),
      ]),
    ).toBe("degraded");
  });

  it("is the worst status of the fallback checks without sentinel rows", () => {
    expect(engineStatus(engine("mongodb"), CONTROL_ROWS)).toBe("degraded");
    expect(engineStatus(engine("meilisearch"), CONTROL_ROWS)).toBe("down");
    expect(engineStatus(engine("redis"), CONTROL_ROWS)).toBe("ok");
  });

  it("is unknown when nothing speaks for the engine", () => {
    expect(engineStatus(engine("s3"), CONTROL_ROWS)).toBe("unknown");
    expect(engineStatus(engine("postgres"), [])).toBe("unknown");
  });
});
