import { afterEach, describe, expect, it } from "bun:test";
import { createDb } from "@repo/cloud-core/db";
import { DockerClient } from "@repo/cloud-core/docker";
import type {
  ForgeHealth,
  ForgeHealthSnapshot,
  ForgeHealthSnapshotCheck,
  OpsOverview,
} from "@repo/schemas/cloud";
import { MongoClient } from "mongodb";

import { OpsHealthService } from "./health";
import { MetricsSampler } from "./sampler";

const SENTINEL = "http://100.100.1.2:4011";
const HEALTHZ_URL = `${SENTINEL}/healthz`;
const SNAPSHOT_URL = `${SENTINEL}/v1/snapshot`;
const READ_TOKEN = "r".repeat(40);
const MEILI_URL = "http://127.0.0.1:7700";
const MONGOT_URL = "http://127.0.0.1:27028";

const openClients: Array<() => Promise<void>> = [];

afterEach(async () => {
  const closers = openClients.splice(0);
  await Promise.all(closers.map((close) => close().catch(() => {})));
});

function check(
  status: ForgeHealthSnapshotCheck["status"],
): ForgeHealthSnapshotCheck {
  const at = new Date(Date.now() - 1_000).toISOString();
  return {
    status,
    latencyMs: status === "down" ? null : 10,
    consecutiveFailures: status === "down" ? 3 : 0,
    lastOkAt: at,
    message: status === "down" ? "refused" : null,
    sampledAt: at,
  };
}

function fullSnapshot(
  areas: ForgeHealthSnapshot["areas"],
): ForgeHealthSnapshot {
  return {
    service: "forge-health",
    status: "ok",
    sampledAt: new Date(Date.now() - 1_000).toISOString(),
    ageMs: 1_000,
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    areas,
  };
}

function hostSummary(): ForgeHealth {
  const at = new Date(Date.now() - 1_000).toISOString();
  const ok = {
    status: "ok" as const,
    latencyMs: 5,
    consecutiveFailures: 0,
    lastOkAt: at,
    message: null,
  };
  return {
    service: "forge-health",
    status: "ok",
    sampledAt: at,
    ageMs: 1_000,
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    checks: { docker: ok, agent: ok },
  };
}

interface Call {
  url: string;
  authorization: string | null;
}

function routedFetch(sentinel: (url: string) => Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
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
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    if (url.startsWith(SENTINEL)) return sentinel(url);
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  return {
    calls,
    fetch: Object.assign(handler, { preconnect: fetch.preconnect }),
  };
}

function overview(usagePercent: number): OpsOverview {
  const total = 1_000_000_000_000;
  const used = Math.round((total * usagePercent) / 100);
  return {
    timestamp: new Date().toISOString(),
    cpu: {
      usagePercent: 5,
      cores: 4,
      load1: 0.2,
      load5: 0.2,
      load15: 0.2,
      temperatureCelsius: null,
    },
    memory: {
      totalBytes: 8e9,
      usedBytes: 2e9,
      availableBytes: 6e9,
      usagePercent: 25,
    },
    swap: {
      totalBytes: 0,
      usedBytes: 0,
      freeBytes: 0,
      cachedBytes: 0,
      usagePercent: 0,
    },
    fileDescriptors: {
      allocated: 1_000,
      max: 100_000,
      usagePercent: 1,
      processOpen: null,
      processLimit: null,
      processUsagePercent: null,
    },
    connections: {
      established: 0,
      inbound: 0,
      outbound: 0,
      listening: 0,
      timeWait: 0,
      orphan: 0,
      tcpMemoryBytes: 0,
      topInboundPorts: [],
    },
    databases: { postgres: null, mongodb: null, redis: null },
    disks: [
      {
        device: "/dev/sda1",
        uuid: "0b5c6d1e-1111-2222-3333-444455556666",
        kind: "hdd",
        totalBytes: total,
        usedBytes: used,
        availableBytes: total - used,
        usagePercent,
        online: true,
      },
    ],
    network: [],
    containers: [],
    storage: { fileCount: 0, folderCount: 0, totalSizeBytes: 0 },
  };
}

class FixedSampler extends MetricsSampler {
  constructor(
    options: ConstructorParameters<typeof MetricsSampler>[0],
    private readonly fixed: OpsOverview,
  ) {
    super(options);
  }

  override async overview(): Promise<OpsOverview> {
    return this.fixed;
  }
}

function service(
  fetchImplementation: typeof fetch,
  forgeHealthUrl: string | null,
  forgeHealthToken: string | null,
  diskUsagePercent: number | null = null,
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
    sampler:
      diskUsagePercent === null
        ? new MetricsSampler({ db, docker, devices: [] })
        : new FixedSampler(
            { db, docker, devices: [] },
            overview(diskUsagePercent),
          ),
    diskHeadroomPercent: 10,
    meilisearchUrl: MEILI_URL,
    mongotUrl: MONGOT_URL,
    forgeUrl: null,
    forgeHealthUrl,
    forgeHealthToken,
    fetchImplementation,
  });
}

function isLiveProbe(call: Call): boolean {
  return call.url.startsWith(MEILI_URL) || call.url.startsWith(MONGOT_URL);
}

describe("OpsHealthService reader mode", () => {
  it("reads the sentinel's snapshot with the read token when URL and token are set", async () => {
    const fake = routedFetch(async (url) =>
      url === SNAPSHOT_URL
        ? Response.json(fullSnapshot({ redis: { shared: check("ok") } }))
        : Response.json(hostSummary()),
    );
    await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(fake.calls).toContainEqual({
      url: SNAPSHOT_URL,
      authorization: `Bearer ${READ_TOKEN}`,
    });
  }, 20_000);

  it("probes nothing live in reader mode", async () => {
    const fake = routedFetch(async () =>
      Response.json(fullSnapshot({ redis: { shared: check("ok") } })),
    );
    await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(fake.calls.filter(isLiveProbe)).toEqual([]);
  }, 20_000);

  it("takes redis from the snapshot rather than its own client", async () => {
    const fake = routedFetch(async () =>
      Response.json(
        fullSnapshot({ redis: { shared: check("down"), shortn: check("ok") } }),
      ),
    );
    const health = await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(health.checks.redis.status).toBe("down");
  }, 20_000);

  it("reads checks the sentinel does not run as unknown", async () => {
    const fake = routedFetch(async () => Response.json(fullSnapshot({})));
    const health = await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(health.checks.postgres.status).toBe("unknown");
    expect(health.checks.redis.status).toBe("unknown");
  }, 20_000);

  it("reports forge down and the engines unknown when the sentinel is unreachable", async () => {
    const fake = routedFetch(() =>
      Promise.reject(new TypeError("Unable to connect")),
    );
    const health = await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(health.checks.forge.status).toBe("down");
    for (const name of [
      "postgres",
      "mongodb",
      "mongot",
      "redis",
      "meilisearch",
    ] as const) {
      expect(health.checks[name].status).toBe("unknown");
    }
  }, 20_000);

  it("reports the tunnel unknown when the sentinel is unreachable", async () => {
    const fake = routedFetch(() =>
      Promise.reject(new TypeError("Unable to connect")),
    );
    const health = await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
    expect(health.checks.tunnel.status).toBe("unknown");
  }, 20_000);

  for (const [label, respond] of [
    ["a 401", () => new Response("unauthorized", { status: 401 })],
    ["a 404", () => new Response("Not Found", { status: 404 })],
    ["a 502", () => new Response("Bad Gateway", { status: 502 })],
    ["a body that does not parse", () => Response.json({ shape: "unknown" })],
  ] as const) {
    it(`reports forge down and the engines unknown on ${label}`, async () => {
      const fake = routedFetch(async () => respond());
      const health = await service(fake.fetch, HEALTHZ_URL, READ_TOKEN).check();
      expect(health.checks.forge.status).toBe("down");
      for (const name of [
        "postgres",
        "mongodb",
        "mongot",
        "redis",
        "meilisearch",
      ] as const) {
        expect(health.checks[name].status).toBe("unknown");
      }
    }, 20_000);
  }
});

describe("OpsHealthService without the read token", () => {
  it("reads only the sentinel's /healthz for forge and probes the rest live", async () => {
    const fake = routedFetch(async () => Response.json(hostSummary()));
    const health = await service(fake.fetch, HEALTHZ_URL, null).check();
    expect(fake.calls.map((call) => call.url)).toContain(HEALTHZ_URL);
    expect(fake.calls.map((call) => call.url)).not.toContain(SNAPSHOT_URL);
    expect(fake.calls.some(isLiveProbe)).toBe(true);
    expect(health.checks.forge.status).toBe("ok");
    expect(health.checks.redis.status).toBe("ok");
  }, 20_000);

  it("does not read the sentinel at all with a token but no URL", async () => {
    const fake = routedFetch(async () => Response.json(hostSummary()));
    await service(fake.fetch, null, READ_TOKEN).check();
    expect(fake.calls.some((call) => call.url.startsWith(SENTINEL))).toBe(
      false,
    );
    expect(fake.calls.some(isLiveProbe)).toBe(true);
  }, 20_000);
});

describe("OpsHealthService reader-mode disk", () => {
  const MOUNTS_OK: ForgeHealthSnapshot["areas"] = {
    storage: { "mount:/mnt/ssd": check("ok"), "mount:/mnt/hdd": check("ok") },
  };
  const MOUNT_DOWN: ForgeHealthSnapshot["areas"] = {
    storage: { "mount:/mnt/ssd": check("ok"), "mount:/mnt/hdd": check("down") },
  };

  it("is ok with every mount present and ample headroom", async () => {
    const fake = routedFetch(async () =>
      Response.json(fullSnapshot(MOUNTS_OK)),
    );
    const health = await service(
      fake.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      20,
    ).check();
    expect(health.checks.disk.status).toBe("ok");
  }, 20_000);

  it("degrades on low headroom even when every mount is present", async () => {
    const fake = routedFetch(async () =>
      Response.json(fullSnapshot(MOUNTS_OK)),
    );
    const health = await service(
      fake.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      99,
    ).check();
    expect(["degraded", "down"]).toContain(health.checks.disk.status);
  }, 20_000);

  it("is down when a mount is down despite ample headroom", async () => {
    const fake = routedFetch(async () =>
      Response.json(fullSnapshot(MOUNT_DOWN)),
    );
    const health = await service(
      fake.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      20,
    ).check();
    expect(health.checks.disk.status).toBe("down");
  }, 20_000);

  it("is down when a mount is down and headroom is low", async () => {
    const fake = routedFetch(async () =>
      Response.json(fullSnapshot(MOUNT_DOWN)),
    );
    const health = await service(
      fake.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      99,
    ).check();
    expect(health.checks.disk.status).toBe("down");
  }, 20_000);

  it("lets headroom alone decide when the snapshot is unreadable", async () => {
    const unreachable = routedFetch(() =>
      Promise.reject(new TypeError("Unable to connect")),
    );
    const ample = await service(
      unreachable.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      20,
    ).check();
    expect(ample.checks.disk.status).toBe("ok");
    const low = await service(
      unreachable.fetch,
      HEALTHZ_URL,
      READ_TOKEN,
      99,
    ).check();
    expect(["degraded", "down"]).toContain(low.checks.disk.status);
  }, 20_000);
});
