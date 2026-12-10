import { describe, expect, it } from "bun:test";
import {
  type ForgeHealthSnapshot,
  type ForgeHealthSnapshotCheck,
  type ForgeHealthStatus,
  type HealthCheck,
  healthCheckSchema,
} from "@repo/schemas/cloud";

import {
  interpretForgeSnapshot,
  mergeChecks,
  SNAPSHOT_CHECK_NAMES,
} from "./forge-health-reader";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const LATENCY = 7;

function check(
  status: ForgeHealthSnapshotCheck["status"],
  message: string | null = status === "ok" || status === "slow"
    ? null
    : "refused",
): ForgeHealthSnapshotCheck {
  const at = new Date(NOW - 3_000).toISOString();
  return {
    status,
    latencyMs: status === "down" ? null : status === "slow" ? 900 : 12,
    consecutiveFailures: status === "down" ? 3 : status === "degraded" ? 1 : 0,
    lastOkAt: at,
    message,
    sampledAt: at,
  };
}

/**
 * Every real snapshot carries the host sampler's checks; they are assumed to
 * sit in the `host` area as `docker` and `agent`.
 */
function snapshot(
  areas: ForgeHealthSnapshot["areas"],
  options: { status?: ForgeHealthStatus; sampledAtMs?: number | null } = {},
): ForgeHealthSnapshot {
  const sampledAtMs =
    options.sampledAtMs === undefined ? NOW - 2_000 : options.sampledAtMs;
  const status = options.status ?? "ok";
  const docker: ForgeHealthSnapshotCheck["status"] =
    status === "down" ? "down" : status === "degraded" ? "degraded" : "ok";
  const hostAt =
    sampledAtMs === null ? null : new Date(sampledAtMs).toISOString();
  const host: Record<string, ForgeHealthSnapshotCheck> = {
    docker: { ...check(docker), sampledAt: hostAt },
    agent: { ...check("ok"), sampledAt: hostAt },
  };
  return {
    service: "forge-health",
    status,
    sampledAt:
      sampledAtMs === null ? null : new Date(sampledAtMs).toISOString(),
    ageMs: sampledAtMs === null ? null : NOW - sampledAtMs,
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    areas: { host, ...areas },
  };
}

function read(body: ForgeHealthSnapshot, httpStatus = 200) {
  return interpretForgeSnapshot(httpStatus, body, LATENCY, NOW);
}

describe("interpretForgeSnapshot shape", () => {
  it("answers every check name the API has always carried", () => {
    const result = read(snapshot({}));
    expect(Object.keys(result).sort()).toEqual(
      [...SNAPSHOT_CHECK_NAMES].sort(),
    );
    expect<string[]>([...SNAPSHOT_CHECK_NAMES].sort()).toEqual(
      [
        "disk",
        "forge",
        "meilisearch",
        "mongodb",
        "mongot",
        "postgres",
        "redis",
        "tunnel",
      ].sort(),
    );
  });

  it("produces checks that validate against the health check schema", () => {
    const result = read(
      snapshot({
        redis: { shared: check("slow") },
        storage: { "mount:/mnt/ssd": check("down") },
      }),
    );
    for (const value of Object.values(result)) {
      expect(healthCheckSchema.safeParse(value).success).toBe(true);
    }
  });
});

describe("interpretForgeSnapshot checks the sentinel does not run", () => {
  it("reads every area-backed check as unknown on an empty snapshot", () => {
    const result = read(snapshot({}));
    for (const name of [
      "postgres",
      "mongodb",
      "mongot",
      "redis",
      "meilisearch",
      "disk",
      "tunnel",
    ] as const) {
      expect(result[name].status).toBe("unknown");
    }
  });

  it("still reports the host verdict as forge on an empty snapshot", () => {
    expect(read(snapshot({})).forge.status).toBe("ok");
  });
});

describe("interpretForgeSnapshot redis", () => {
  it("is ok when the shared instance is ok", () => {
    expect(
      read(snapshot({ redis: { shared: check("ok") } })).redis.status,
    ).toBe("ok");
  });

  it("follows the shared instance down", () => {
    expect(
      read(snapshot({ redis: { shared: check("down"), shortn: check("ok") } }))
        .redis.status,
    ).toBe("down");
  });

  it("reads a degraded shared instance as degraded", () => {
    expect(
      read(snapshot({ redis: { shared: check("degraded") } })).redis.status,
    ).toBe("degraded");
  });

  it("reads a slow shared instance as degraded", () => {
    expect(
      read(snapshot({ redis: { shared: check("slow") } })).redis.status,
    ).toBe("degraded");
  });

  it("ignores every instance but shared", () => {
    expect(
      read(snapshot({ redis: { shared: check("ok"), shortn: check("down") } }))
        .redis.status,
    ).toBe("ok");
  });

  it("is unknown when the shared instance is not run", () => {
    expect(
      read(snapshot({ redis: { shortn: check("ok") } })).redis.status,
    ).toBe("unknown");
  });
});

describe("interpretForgeSnapshot disk", () => {
  it("is ok when every mount is present", () => {
    expect(
      read(
        snapshot({
          storage: {
            "mount:/mnt/ssd": check("ok"),
            "mount:/mnt/hdd": check("ok"),
          },
        }),
      ).disk.status,
    ).toBe("ok");
  });

  it("is down when a mount is down", () => {
    expect(
      read(
        snapshot({
          storage: {
            "mount:/mnt/ssd": check("ok"),
            "mount:/mnt/hdd": check("down", "/mnt/hdd is not a mountpoint"),
          },
        }),
      ).disk.status,
    ).toBe("down");
  });

  it("rolls up only mount:* checks", () => {
    expect(
      read(
        snapshot({
          storage: {
            "mount:/mnt/ssd": check("ok"),
            "mount:/mnt/hdd": check("ok"),
            metadata: check("down"),
          },
        }),
      ).disk.status,
    ).toBe("ok");
  });

  it("is unknown when the storage area has no mount checks", () => {
    expect(
      read(snapshot({ storage: { metadata: check("ok") } })).disk.status,
    ).toBe("unknown");
  });

  it("reports no headroom or fill", () => {
    const result = read(
      snapshot({
        storage: {
          "mount:/mnt/ssd": check("ok"),
          "mount:/mnt/hdd": check("degraded", "/mnt/hdd is not a mountpoint"),
        },
      }),
    );
    expect(result.disk.message ?? "").not.toMatch(/%|headroom|free|full/i);
  });
});

describe("interpretForgeSnapshot forge", () => {
  for (const [status, expected] of [
    ["ok", "ok"],
    ["degraded", "degraded"],
    ["down", "down"],
  ] as const) {
    it(`maps a ${status} host to ${expected}`, () => {
      expect(
        read(snapshot({}, { status }), status === "down" ? 503 : 200).forge
          .status,
      ).toBe(expected);
    });
  }
});

describe("interpretForgeSnapshot staleness", () => {
  const AREAS: ForgeHealthSnapshot["areas"] = {
    redis: { shared: check("ok") },
    storage: { "mount:/mnt/ssd": check("ok"), "mount:/mnt/hdd": check("down") },
  };

  it("degrades every would-be-ok check when the host sample is older than 60 s", () => {
    const result = read(snapshot(AREAS, { sampledAtMs: NOW - 60_001 }));
    expect(result.redis.status).toBe("degraded");
    expect(result.forge.status).toBe("degraded");
  });

  it("keeps a down check down when the host sample is stale", () => {
    expect(
      read(snapshot(AREAS, { sampledAtMs: NOW - 60_001 })).disk.status,
    ).toBe("down");
  });

  it("keeps an unknown check unknown when the host sample is stale", () => {
    expect(
      read(snapshot(AREAS, { sampledAtMs: NOW - 60_001 })).postgres.status,
    ).toBe("unknown");
  });

  it("leaves a sample just inside 60 s alone", () => {
    const result = read(snapshot(AREAS, { sampledAtMs: NOW - 59_999 }));
    expect(result.redis.status).toBe("ok");
    expect(result.forge.status).toBe("ok");
  });
});

describe("interpretForgeSnapshot unreadable snapshots", () => {
  const OTHERS = SNAPSHOT_CHECK_NAMES.filter((name) => name !== "forge");

  for (const [label, httpStatus, body] of [
    ["a 401", 401, { error: "unauthorized" }],
    ["a 404", 404, "Not Found"],
    ["a 500", 500, null],
    ["a 502", 502, "<html>Bad Gateway</html>"],
    ["a 503", 503, "<html>Service Unavailable</html>"],
  ] as const) {
    it(`reads ${label} as forge down naming the status, every other check unknown`, () => {
      const result = interpretForgeSnapshot(httpStatus, body, LATENCY, NOW);
      expect(result.forge.status).toBe("down");
      expect(result.forge.message ?? "").toContain(String(httpStatus));
      for (const name of OTHERS) expect(result[name].status).toBe("unknown");
    });
  }

  it("reads a non-200 as unreadable even when its body is a valid snapshot", () => {
    const body = snapshot({ redis: { shared: check("ok") } });
    const result = interpretForgeSnapshot(503, body, LATENCY, NOW);
    expect(result.forge.status).toBe("down");
    expect(result.forge.message ?? "").toContain("503");
    for (const name of OTHERS) expect(result[name].status).toBe("unknown");
  });

  for (const [label, body] of [
    ["a body that does not match the schema", { shape: "unknown" }],
    ["no body", null],
    ["a text body", "<html>Sign in</html>"],
    [
      "a snapshot from another service",
      { ...snapshot({}), service: "forge-agent" },
    ],
  ] as const) {
    it(`reads a 200 with ${label} as forge down and unreadable, every other check unknown`, () => {
      const result = interpretForgeSnapshot(200, body, LATENCY, NOW);
      expect(result.forge.status).toBe("down");
      expect((result.forge.message ?? "").toLowerCase()).toContain(
        "unreadable",
      );
      for (const name of OTHERS) expect(result[name].status).toBe("unknown");
    });
  }
});

describe("mergeChecks", () => {
  const ok: HealthCheck = { status: "ok", latencyMs: 3, message: null };
  const degraded: HealthCheck = {
    status: "degraded",
    latencyMs: 4,
    message: "slow",
  };
  const down: HealthCheck = {
    status: "down",
    latencyMs: null,
    message: "refused",
  };
  const unknown: HealthCheck = {
    status: "unknown",
    latencyMs: null,
    message: "not run",
  };

  for (const [a, b, expected] of [
    [ok, ok, "ok"],
    [ok, degraded, "degraded"],
    [degraded, ok, "degraded"],
    [ok, down, "down"],
    [down, ok, "down"],
    [degraded, down, "down"],
    [down, degraded, "down"],
    [ok, unknown, "ok"],
    [unknown, ok, "ok"],
    [unknown, degraded, "degraded"],
    [down, unknown, "down"],
    [unknown, unknown, "unknown"],
  ] as const) {
    it(`merges ${a.status} with ${b.status} to ${expected}`, () => {
      expect(mergeChecks(a, b).status).toBe(expected);
    });
  }

  it("keeps the worse check's message", () => {
    expect(mergeChecks(ok, down).message).toBe("refused");
    expect(mergeChecks(down, ok).message).toBe("refused");
  });

  it("never lets unknown override a reported check", () => {
    expect(mergeChecks(degraded, unknown)).toEqual(degraded);
    expect(mergeChecks(unknown, degraded)).toEqual(degraded);
  });
});

describe("interpretForgeSnapshot unknown areas and checks", () => {
  it("ignores an area it does not know", () => {
    const known = snapshot({ redis: { shared: check("down") } });
    const body: unknown = {
      ...known,
      areas: { ...known.areas, quantum: { flux: check("down") } },
    };
    const result = interpretForgeSnapshot(200, body, LATENCY, NOW);
    expect(result.redis.status).toBe("down");
    expect(result.forge.status).toBe("ok");
  });

  it("ignores an unknown check in a known area", () => {
    const result = read(
      snapshot({
        redis: { shared: check("ok"), experimental: check("down") },
        storage: {
          "mount:/mnt/ssd": check("ok"),
          "future-check": check("down"),
        },
      }),
    );
    expect(result.redis.status).toBe("ok");
    expect(result.disk.status).toBe("ok");
    expect(result.forge.status).toBe("ok");
  });
});

/**
 * Area and check names as the sentinel emits them (observed from its
 * buildGroups + buildSnapshot): postgres/postgres, mongo/mongo, mongo/mongot,
 * meili/meili, edge/tunnel and edge/tunnel-platform.
 */
describe("interpretForgeSnapshot direct mappings", () => {
  for (const [api, area, name] of [
    ["postgres", "postgres", "postgres"],
    ["mongodb", "mongo", "mongo"],
    ["mongot", "mongo", "mongot"],
    ["meilisearch", "meili", "meili"],
  ] as const) {
    for (const [status, expected] of [
      ["ok", "ok"],
      ["slow", "degraded"],
      ["degraded", "degraded"],
      ["down", "down"],
    ] as const) {
      it(`maps ${area}/${name} ${status} to ${api} ${expected}`, () => {
        const result = read(snapshot({ [area]: { [name]: check(status) } }));
        expect(result[api].status).toBe(expected);
      });
    }
  }

  it("keeps mongodb and mongot apart", () => {
    const result = read(
      snapshot({ mongo: { mongo: check("ok"), mongot: check("down") } }),
    );
    expect(result.mongodb.status).toBe("ok");
    expect(result.mongot.status).toBe("down");
  });

  it("reads mongot unknown when only mongo is run", () => {
    const result = read(snapshot({ mongo: { mongo: check("ok") } }));
    expect(result.mongot.status).toBe("unknown");
  });
});

describe("interpretForgeSnapshot tunnel", () => {
  for (const [first, second, expected] of [
    ["ok", "ok", "ok"],
    ["down", "ok", "down"],
    ["ok", "down", "down"],
    ["slow", "ok", "degraded"],
    ["ok", "degraded", "degraded"],
    ["degraded", "down", "down"],
  ] as const) {
    it(`rolls tunnel ${first} and tunnel-platform ${second} up to ${expected}`, () => {
      const result = read(
        snapshot({
          edge: {
            edge: check("ok"),
            tunnel: check(first),
            "tunnel-platform": check(second),
          },
        }),
      );
      expect(result.tunnel.status).toBe(expected);
    });
  }

  it("does not count the Caddy edge check as a tunnel", () => {
    const result = read(
      snapshot({
        edge: {
          edge: check("down"),
          tunnel: check("ok"),
          "tunnel-platform": check("ok"),
        },
      }),
    );
    expect(result.tunnel.status).toBe("ok");
  });

  it("reads the tunnel from one tunnel when only one is run", () => {
    expect(
      read(snapshot({ edge: { tunnel: check("down") } })).tunnel.status,
    ).toBe("down");
  });
});
