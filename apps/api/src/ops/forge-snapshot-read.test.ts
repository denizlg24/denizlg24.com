import { afterEach, describe, expect, it } from "bun:test";
import { createDb } from "@repo/cloud-core/db";
import { DockerClient } from "@repo/cloud-core/docker";
import {
  type ForgeHealthSnapshot,
  type ForgeHealthSnapshotRead,
  forgeHealthSnapshotReadSchema,
} from "@repo/schemas/cloud";
import { MongoClient } from "mongodb";

import { OpsHealthService } from "./health";
import { MetricsSampler } from "./sampler";

const SENTINEL_BASE = "http://100.100.1.2:4011";
const SNAPSHOT_URL = `${SENTINEL_BASE}/v1/snapshot`;
const READ_TOKEN = "sentinel-read-token";

const SNAPSHOT: ForgeHealthSnapshot = {
  service: "forge-health",
  status: "degraded",
  sampledAt: "2026-12-18T10:00:00.000Z",
  ageMs: 1_200,
  overruns: 0,
  pressure: {
    cpu: { some: 1.5, full: null },
    memory: { some: 0.2, full: 0.1 },
    io: { some: 4, full: 2 },
  },
  memory: { totalMb: 32_000, availableMb: 20_000 },
  load: { one: 0.8, five: 0.6, fifteen: 0.5 },
  areas: {
    postgres: {
      primary: {
        status: "ok",
        latencyMs: 3,
        consecutiveFailures: 0,
        lastOkAt: "2026-12-18T10:00:00.000Z",
        message: null,
        sampledAt: "2026-12-18T10:00:00.000Z",
      },
    },
    sites: {
      "denizlg24.com#edge": {
        status: "degraded",
        latencyMs: 2_400,
        consecutiveFailures: 2,
        lastOkAt: "2026-12-18T09:58:00.000Z",
        message: "HTTP 502",
        sampledAt: "2026-12-18T09:59:30.000Z",
      },
    },
  },
};

interface Recorded {
  url: string;
  authorization: string | null;
}

function recordingFetch(respond: (url: string) => Promise<Response>): {
  fetch: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const handler = (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(init?.headers ?? request?.headers);
    calls.push({ url, authorization: headers.get("authorization") });
    return respond(url);
  };
  return {
    calls,
    fetch: Object.assign(handler, { preconnect: fetch.preconnect }),
  };
}

const openClients: Array<() => Promise<void>> = [];

afterEach(async () => {
  const closers = openClients.splice(0);
  await Promise.all(closers.map((close) => close().catch(() => {})));
});

function service(
  fetchImplementation: typeof fetch,
  forgeHealthUrl: string | null | undefined,
  forgeHealthToken: string | null | undefined,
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
    forgeUrl: null,
    forgeToken: null,
    forgeHealthUrl,
    forgeHealthToken,
    fetchImplementation,
  });
}

function expectValidRead(read: ForgeHealthSnapshotRead, before: number): void {
  expect(forgeHealthSnapshotReadSchema.safeParse(read).success).toBe(true);
  const readAt = Date.parse(read.readAt);
  expect(readAt).toBeGreaterThanOrEqual(before - 1_000);
  expect(readAt).toBeLessThanOrEqual(Date.now() + 1_000);
}

describe("OpsHealthService.readForgeSnapshot when not configured", () => {
  it.each([
    ["the URL is unset", null, READ_TOKEN],
    ["the token is unset", SENTINEL_BASE, null],
    ["both are unset", null, null],
    ["both are omitted", undefined, undefined],
  ])(
    "reports unconfigured and makes no request when %s",
    async (_case, url, token) => {
      const { fetch: fake, calls } = recordingFetch(async () =>
        Response.json(SNAPSHOT),
      );
      const before = Date.now();
      const read = await service(fake, url, token).readForgeSnapshot();
      expect(read.configured).toBe(false);
      expect(read.snapshot).toBeNull();
      expect(read.error).toBeNull();
      expect(calls).toEqual([]);
      expectValidRead(read, before);
    },
  );
});

describe("OpsHealthService.readForgeSnapshot when configured", () => {
  it("returns the sentinel's snapshot as it answered", async () => {
    const { fetch: fake } = recordingFetch(async () => Response.json(SNAPSHOT));
    const before = Date.now();
    const read = await service(
      fake,
      SENTINEL_BASE,
      READ_TOKEN,
    ).readForgeSnapshot();
    expect(read.configured).toBe(true);
    expect(read.snapshot).toEqual(SNAPSHOT);
    expect(read.error).toBeNull();
    expectValidRead(read, before);
  });

  it("asks the sentinel's /v1/snapshot with the read token as a bearer", async () => {
    const { fetch: fake, calls } = recordingFetch(async () =>
      Response.json(SNAPSHOT),
    );
    await service(fake, SENTINEL_BASE, READ_TOKEN).readForgeSnapshot();
    const snapshotCalls = calls.filter((call) => call.url === SNAPSHOT_URL);
    expect(snapshotCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of snapshotCalls) {
      expect(call.authorization).toBe(`Bearer ${READ_TOKEN}`);
    }
  });

  it.each([401, 403, 404, 500, 503])(
    "reports an error and no snapshot when the sentinel answers %d",
    async (status) => {
      const { fetch: fake } = recordingFetch(async () =>
        Response.json(SNAPSHOT, { status }),
      );
      const before = Date.now();
      const read = await service(
        fake,
        SENTINEL_BASE,
        READ_TOKEN,
      ).readForgeSnapshot();
      expect(read.configured).toBe(true);
      expect(read.snapshot).toBeNull();
      expect(typeof read.error).toBe("string");
      expect(read.error?.length ?? 0).toBeGreaterThan(0);
      expectValidRead(read, before);
    },
  );

  it.each([
    ["a body that is not a snapshot", () => Response.json({ status: "ok" })],
    [
      "a snapshot from another service",
      () => Response.json({ ...SNAPSHOT, service: "something-else" }),
    ],
    [
      "a snapshot with a malformed check",
      () =>
        Response.json({
          ...SNAPSHOT,
          areas: { postgres: { primary: { status: "fine" } } },
        }),
    ],
    ["a body that is not JSON", () => new Response("<html>bad gateway</html>")],
    ["an empty body", () => new Response(null, { status: 200 })],
  ])("reports an error and no snapshot for %s", async (_case, body) => {
    const { fetch: fake } = recordingFetch(async () => body());
    const before = Date.now();
    const read = await service(
      fake,
      SENTINEL_BASE,
      READ_TOKEN,
    ).readForgeSnapshot();
    expect(read.configured).toBe(true);
    expect(read.snapshot).toBeNull();
    expect(read.error?.length ?? 0).toBeGreaterThan(0);
    expectValidRead(read, before);
  });

  it("reports an error and no snapshot when the request fails", async () => {
    const { fetch: fake } = recordingFetch(() =>
      Promise.reject(new TypeError("Unable to connect")),
    );
    const before = Date.now();
    const read = await service(
      fake,
      SENTINEL_BASE,
      READ_TOKEN,
    ).readForgeSnapshot();
    expect(read.configured).toBe(true);
    expect(read.snapshot).toBeNull();
    expect(read.error?.length ?? 0).toBeGreaterThan(0);
    expectValidRead(read, before);
  });
});
