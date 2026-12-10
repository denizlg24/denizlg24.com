import { afterEach, describe, expect, it } from "bun:test";
import { createDb } from "@repo/cloud-core/db";
import { DockerClient } from "@repo/cloud-core/docker";
import type {
  ForgeHealth,
  ForgeHealthCheck,
  ForgeHealthStatus,
} from "@repo/schemas/cloud";
import { MongoClient } from "mongodb";

import {
  FORGE_HEALTH_STALE_MS,
  interpretForgeHealth,
  interpretForgeSentinel,
  OpsHealthService,
} from "./health";
import { MetricsSampler } from "./sampler";

const healthy = {
  status: "ok",
  version: "1.0.0",
  uptimeSeconds: 120,
  docker: {
    reachable: true,
    version: "27.3.1",
    containersRunning: 3,
    error: null,
  },
  disk: {
    path: "/var/lib/forge",
    totalBytes: 1_000,
    freeBytes: 800,
    usedPercent: 20,
    error: null,
  },
  queue: { running: 1, capacity: 2, deploymentIds: [] },
};

describe("interpretForgeHealth", () => {
  it("reports ok with the queue depth", () => {
    expect(interpretForgeHealth(200, healthy, 4)).toEqual({
      status: "ok",
      latencyMs: 4,
      message: "1/2 building",
    });
  });

  it("treats the agent's own unavailable as down even on a 200", () => {
    // The case a liveness probe gets wrong: the process is up and answering,
    // and every build it accepts will fail.
    const check = interpretForgeHealth(
      200,
      {
        ...healthy,
        status: "unavailable",
        docker: {
          reachable: false,
          version: null,
          containersRunning: 0,
          error: "connect ENOENT /var/run/docker.sock",
        },
      },
      7,
    );
    expect(check.status).toBe("down");
    expect(check.message).toBe("connect ENOENT /var/run/docker.sock");
  });

  it("keeps reading the status when a neighbouring field drifts", () => {
    // The regression this shape exists to prevent: validating the whole body
    // would drop `status` because `docker` changed, and report a box that
    // cannot build as healthy.
    const check = interpretForgeHealth(
      200,
      { ...healthy, status: "unavailable", docker: "unreachable" },
      5,
    );
    expect(check.status).toBe("down");
  });

  it("falls back to the HTTP status when the body says nothing", () => {
    expect(interpretForgeHealth(503, null, 1)).toEqual({
      status: "down",
      latencyMs: 1,
      message: "HTTP 503",
    });
  });

  it("carries the disk pressure into a degraded message", () => {
    const check = interpretForgeHealth(
      200,
      {
        ...healthy,
        status: "degraded",
        disk: { ...healthy.disk, usedPercent: 91.25 },
      },
      2,
    );
    expect(check.status).toBe("degraded");
    expect(check.message).toBe("disk at 91.3%, 1/2 building");
  });

  it("stays reachable when the body cannot be read", () => {
    // An agent one version ahead must not read as an outage.
    expect(interpretForgeHealth(200, { shape: "unknown" }, 3)).toEqual({
      status: "ok",
      latencyMs: 3,
      message: null,
    });
  });
});

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function sentinelCheck(
  status: ForgeHealthCheck["status"],
  sampledAtMs = NOW,
): ForgeHealthCheck {
  const ok = status === "ok" || status === "slow";
  return {
    status,
    latencyMs: status === "down" ? null : 30,
    consecutiveFailures: ok ? 0 : status === "down" ? 3 : 1,
    lastOkAt: new Date(sampledAtMs - (ok ? 0 : 60_000)).toISOString(),
    message: ok ? null : "connection refused",
  };
}

function sentinel(
  status: ForgeHealthStatus,
  checks: Partial<
    Record<"docker" | "agent" | "edge" | "tunnel", ForgeHealthCheck["status"]>
  > = {},
  sampledAtMs: number | null = NOW - 2_000,
): ForgeHealth {
  const at = sampledAtMs ?? NOW;
  return {
    service: "forge-health",
    status,
    sampledAt:
      sampledAtMs === null ? null : new Date(sampledAtMs).toISOString(),
    ageMs: sampledAtMs === null ? null : Math.max(0, NOW - sampledAtMs),
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    checks: {
      docker: sentinelCheck(checks.docker ?? "ok", at),
      agent: sentinelCheck(checks.agent ?? "ok", at),
      edge: sentinelCheck(checks.edge ?? "ok", at),
      tunnel: sentinelCheck(checks.tunnel ?? "ok", at),
    },
  };
}

describe("interpretForgeSentinel", () => {
  it("reads a fresh ok sample as ok", () => {
    const check = interpretForgeSentinel(200, sentinel("ok"), 9, NOW);
    expect(check.status).toBe("ok");
    expect(check.latencyMs).toBe(9);
  });

  it("reads down as down and names the down check", () => {
    const check = interpretForgeSentinel(
      503,
      sentinel("down", { agent: "down" }),
      9,
      NOW,
    );
    expect(check.status).toBe("down");
    expect(check.latencyMs).toBe(9);
    expect(check.message ?? "").toContain("agent");
    expect(check.message ?? "").not.toContain("docker");
  });

  it("names every down check", () => {
    const check = interpretForgeSentinel(
      503,
      sentinel("down", { docker: "down", agent: "down" }),
      9,
      NOW,
    );
    expect(check.status).toBe("down");
    expect(check.message ?? "").toContain("docker");
    expect(check.message ?? "").toContain("agent");
  });

  it("reads degraded as degraded and names the checks that are not ok", () => {
    const check = interpretForgeSentinel(
      200,
      sentinel("degraded", { edge: "slow", tunnel: "down" }),
      9,
      NOW,
    );
    expect(check.status).toBe("degraded");
    expect(check.message ?? "").toContain("edge");
    expect(check.message ?? "").toContain("tunnel");
    expect(check.message ?? "").not.toContain("docker");
    expect(check.message ?? "").not.toContain("agent");
  });

  it("reads starting as degraded", () => {
    const check = interpretForgeSentinel(
      200,
      sentinel("starting", {}, null),
      9,
      NOW,
    );
    expect(check.status).toBe("degraded");
  });

  it("reads an ok sample older than the stale window as degraded and stale", () => {
    const check = interpretForgeSentinel(
      200,
      sentinel("ok", {}, NOW - FORGE_HEALTH_STALE_MS - 1),
      9,
      NOW,
    );
    expect(check.status).toBe("degraded");
    expect((check.message ?? "").toLowerCase()).toContain("stale");
  });

  it("keeps an ok sample just inside the stale window ok", () => {
    const check = interpretForgeSentinel(
      200,
      sentinel("ok", {}, NOW - FORGE_HEALTH_STALE_MS + 1),
      9,
      NOW,
    );
    expect(check.status).toBe("ok");
  });

  it("uses a sixty second stale window", () => {
    expect(FORGE_HEALTH_STALE_MS).toBe(60_000);
  });

  it("reads an unreadable body with a 200 as degraded", () => {
    const check = interpretForgeSentinel(200, { shape: "unknown" }, 9, NOW);
    expect(check.status).toBe("degraded");
    expect((check.message ?? "").toLowerCase()).toContain("unreadable");
    expect(check.latencyMs).toBe(9);
  });

  it("reads an unreadable body with a 404 as degraded", () => {
    expect(interpretForgeSentinel(404, null, 9, NOW).status).toBe("degraded");
  });

  it("reads a 500 with an unreadable body as down", () => {
    expect(interpretForgeSentinel(500, null, 9, NOW).status).toBe("down");
  });

  it("reads a 503 with an unreadable body as down", () => {
    expect(
      interpretForgeSentinel(503, "<html>Service Unavailable</html>", 9, NOW)
        .status,
    ).toBe("down");
  });
});

const SENTINEL_URL = "http://100.100.1.2:4011/healthz";
const AGENT_URL = "http://100.100.1.2:4010";

const openClients: Array<() => Promise<void>> = [];

afterEach(async () => {
  const closers = openClients.splice(0);
  await Promise.all(closers.map((close) => close().catch(() => {})));
});

const healthyAgentBody = {
  status: "ok",
  version: "1.0.0",
  uptimeSeconds: 120,
  docker: {
    reachable: true,
    version: "27.3.1",
    containersRunning: 3,
    error: null,
  },
  disk: {
    path: "/var/lib/forge",
    totalBytes: 1_000,
    freeBytes: 800,
    usedPercent: 20,
    error: null,
  },
  queue: { running: 0, capacity: 2, deploymentIds: [] },
};

function routedFetch(
  forge: (url: string, init: RequestInit | undefined) => Promise<Response>,
): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const handler = (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    urls.push(url);
    if (url.startsWith("http://100.100.1.2")) return forge(url, init);
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  return {
    urls,
    fetch: Object.assign(handler, { preconnect: fetch.preconnect }),
  };
}

function service(
  fetchImplementation: typeof fetch,
  forgeHealthUrl: string | null,
): OpsHealthService {
  const db = createDb("postgres://nobody:nothing@127.0.0.1:1/none", {
    max: 1,
    connectTimeoutSeconds: 1,
  });
  const mongo = new MongoClient(
    "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=200&connectTimeoutMS=200",
  );
  openClients.push(
    () => mongo.close(),
    () => db.$client.end({ timeout: 0 }),
  );
  const docker = new DockerClient(
    "http://127.0.0.1:1",
    Object.assign(() => Promise.reject(new TypeError("docker is not here")), {
      preconnect: fetch.preconnect,
    }),
  );
  return new OpsHealthService({
    db,
    mongo,
    redis: { ping: async () => "PONG" },
    sampler: new MetricsSampler({ db, docker, devices: [] }),
    meilisearchUrl: "http://127.0.0.1:7700",
    mongotUrl: "http://127.0.0.1:27028",
    forgeUrl: AGENT_URL,
    forgeToken: "agent-token",
    forgeHealthUrl,
    fetchImplementation,
  });
}

describe("OpsHealthService forge check", () => {
  it("reads the sentinel instead of the agent when forgeHealthUrl is set", async () => {
    const { fetch: fake, urls } = routedFetch(async (url) => {
      if (url === SENTINEL_URL) {
        return Response.json(sentinel("ok", {}, Date.now() - 1_000));
      }
      return Response.json(healthyAgentBody);
    });
    const health = await service(fake, SENTINEL_URL).check();
    expect(urls).toContain(SENTINEL_URL);
    expect(urls.some((url) => url.startsWith(`${AGENT_URL}/`))).toBe(false);
    expect(health.checks.forge?.status).toBe("ok");
  }, 20_000);

  it("carries the sentinel's down into the forge check", async () => {
    const { fetch: fake } = routedFetch(async () =>
      Response.json(sentinel("down", { docker: "down" }, Date.now() - 1_000), {
        status: 503,
      }),
    );
    const health = await service(fake, SENTINEL_URL).check();
    expect(health.checks.forge?.status).toBe("down");
  }, 20_000);

  it("reads a rejected sentinel fetch as down", async () => {
    const { fetch: fake } = routedFetch(() =>
      Promise.reject(new TypeError("Unable to connect")),
    );
    const health = await service(fake, SENTINEL_URL).check();
    expect(health.checks.forge?.status).toBe("down");
  }, 20_000);

  it("reads a sentinel that never answers as down", async () => {
    const { fetch: fake } = routedFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const health = await service(fake, SENTINEL_URL).check();
    expect(health.checks.forge?.status).toBe("down");
  }, 20_000);

  it("keeps calling the agent when forgeHealthUrl is unset", async () => {
    const { fetch: fake, urls } = routedFetch(async () =>
      Response.json(healthyAgentBody),
    );
    const health = await service(fake, null).check();
    expect(urls.some((url) => url.startsWith(AGENT_URL))).toBe(true);
    expect(urls).not.toContain(SENTINEL_URL);
    expect(health.checks.forge?.status).toBe("ok");
  }, 20_000);
});
