import { afterEach, describe, expect, it } from "bun:test";
import { createDb, type Database } from "@repo/cloud-core/db";
import {
  DockerClient,
  type DockerContainer,
  type DockerContainerStats,
} from "@repo/cloud-core/docker";
import type { OpsOverview } from "@repo/schemas/cloud";
import type { Socket } from "bun";

import { MetricsSampler } from "./sampler";

const NEVER_AGAIN_MS = 60_000;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
}

function gate(): { opened: Promise<void>; open: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: () => resolve() };
}

function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5);
  header.write(type, 0, "latin1");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

function int16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeInt16BE(value);
  return buffer;
}

function int32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}

const ZERO_COLUMNS = 12;
const TEXT_OID = 25;
const INT4_OID = 23;

const READY = message("Z", Buffer.from("I"));
const ZERO_ROW_DESCRIPTION = message(
  "T",
  Buffer.concat([
    int16(ZERO_COLUMNS),
    ...Array.from({ length: ZERO_COLUMNS }, (_, index) =>
      Buffer.concat([
        Buffer.from(`c${index}\0`),
        int32(0),
        int16(0),
        int32(INT4_OID),
        int16(4),
        int32(-1),
        int16(0),
      ]),
    ),
  ]),
);
const ZERO_ROW = message(
  "D",
  Buffer.concat([
    int16(ZERO_COLUMNS),
    ...Array.from({ length: ZERO_COLUMNS }, () =>
      Buffer.concat([int32(1), Buffer.from("0")]),
    ),
  ]),
);

interface Connection {
  received: Buffer;
  started: boolean;
  query: string;
  skipping: boolean;
}

/**
 * Speaks just enough of the Postgres wire protocol for the real client: every
 * read answers one row of zeros, every write succeeds, and `rejecting` turns
 * each of the caller's statements into a server error.
 */
class FakePostgres {
  rejecting = false;
  rejections = 0;
  private readonly server = Bun.listen<Connection>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        socket.data = {
          received: Buffer.alloc(0),
          started: false,
          query: "",
          skipping: false,
        };
      },
      data: (socket, chunk) => this.receive(socket, chunk),
    },
  });

  get url(): string {
    return `postgres://test:test@127.0.0.1:${this.server.port}/test`;
  }

  close(): void {
    this.server.stop(true);
  }

  private receive(socket: Socket<Connection>, chunk: Buffer): void {
    const connection = socket.data;
    connection.received = Buffer.concat([connection.received, chunk]);
    const replies: Buffer[] = [];
    while (true) {
      const lengthAt = connection.started ? 1 : 0;
      if (connection.received.length < lengthAt + 4) break;
      const end = lengthAt + connection.received.readInt32BE(lengthAt);
      if (connection.received.length < end) break;
      const type = connection.received.toString("latin1", 0, lengthAt);
      const body = connection.received.subarray(lengthAt + 4, end);
      if (connection.started) {
        replies.push(...this.reply(connection, type, body));
      } else {
        connection.started = true;
        replies.push(message("R", int32(0)), READY);
      }
      connection.received = connection.received.subarray(end);
    }
    if (replies.length > 0) socket.write(Buffer.concat(replies));
  }

  private reply(connection: Connection, type: string, body: Buffer): Buffer[] {
    if (type === "S") {
      connection.skipping = false;
      return [READY];
    }
    if (connection.skipping) return [];
    if (type === "Q") {
      connection.query = body.toString("utf8", 0, body.indexOf(0));
      if (this.refuses(connection)) return [this.refusal(), READY];
      return [
        ...(this.returnsRow(connection) ? [ZERO_ROW_DESCRIPTION] : []),
        ...this.execute(connection),
        READY,
      ];
    }
    if (type === "P") {
      const queryAt = body.indexOf(0) + 1;
      connection.query = body.toString(
        "utf8",
        queryAt,
        body.indexOf(0, queryAt),
      );
      if (this.refuses(connection)) {
        connection.skipping = true;
        return [this.refusal()];
      }
      return [message("1")];
    }
    if (type === "D") {
      const columns = this.returnsRow(connection)
        ? ZERO_ROW_DESCRIPTION
        : message("n");
      return body.toString("latin1", 0, 1) === "S"
        ? [this.parameters(connection), columns]
        : [columns];
    }
    if (type === "B") return [message("2")];
    if (type === "E") return this.execute(connection);
    if (type === "C") return [message("3")];
    return [];
  }

  /**
   * The client looks up array types in pg_type on connect and leaves a refusal
   * of that lookup unhandled, whoever is using it, so it is never refused.
   */
  private refuses({ query }: Connection): boolean {
    return this.rejecting && !query.includes("pg_type");
  }

  private returnsRow({ query }: Connection): boolean {
    return (
      /^\s*\(?\s*(select|with)\b/i.test(query) && !query.includes("pg_type")
    );
  }

  private execute(connection: Connection): Buffer[] {
    return this.returnsRow(connection)
      ? [ZERO_ROW, message("C", Buffer.from("SELECT 1\0"))]
      : [message("C", Buffer.from("INSERT 0 0\0"))];
  }

  private parameters({ query }: Connection): Buffer {
    const count = Math.max(
      0,
      ...Array.from(query.matchAll(/\$(\d+)/g), (match) => Number(match[1])),
    );
    return message(
      "t",
      Buffer.concat([
        int16(count),
        ...Array.from({ length: count }, () => int32(TEXT_OID)),
      ]),
    );
  }

  private refusal(): Buffer {
    this.rejections += 1;
    return message(
      "E",
      Buffer.from("SERROR\0VERROR\0C53300\0Mthe database said no\0\0"),
    );
  }
}

function database(): { db: Database; postgres: FakePostgres } {
  const postgres = new FakePostgres();
  const db = createDb(postgres.url, { max: 2, connectTimeoutSeconds: 2 });
  cleanups.push(
    () => postgres.close(),
    () => db.$client.end({ timeout: 0 }),
  );
  return { db, postgres };
}

class FakeDocker extends DockerClient {
  listCalls = 0;
  readonly statsRequested: string[] = [];

  constructor(
    public list: () => Promise<DockerContainer[]>,
    private readonly stats: (id: string) => Promise<DockerContainerStats>,
  ) {
    super(
      "http://127.0.0.1:1",
      Object.assign(() => Promise.reject(new TypeError("no real docker")), {
        preconnect: fetch.preconnect,
      }),
    );
  }

  override listContainers(): Promise<DockerContainer[]> {
    this.listCalls += 1;
    return this.list();
  }

  override containerStats(reference: string): Promise<DockerContainerStats> {
    this.statsRequested.push(reference);
    return this.stats(reference);
  }
}

function container(id: string, state = "running"): DockerContainer {
  return {
    id,
    name: `name-${id}`,
    image: `image-${id}:latest`,
    state,
    status: state === "running" ? "Up 3 hours" : "Exited (0) 2 hours ago",
    health: null,
    labels: {},
  };
}

function statsOf(seed: number): DockerContainerStats {
  return {
    cpuPercent: seed + 0.5,
    memoryBytes: seed * 1_000_000,
    memoryPercent: seed + 0.25,
    networkRxBytes: seed * 1_000 + 1,
    networkTxBytes: seed * 1_000 + 2,
  };
}

const NO_STATS = {
  cpuPercent: null,
  memoryBytes: null,
  memoryPercent: null,
  networkRxBytes: null,
  networkTxBytes: null,
};

type OverviewContainer = OpsOverview["containers"][number];

function statsIn(row: OverviewContainer | undefined) {
  if (!row) return undefined;
  return {
    cpuPercent: row.cpuPercent,
    memoryBytes: row.memoryBytes,
    memoryPercent: row.memoryPercent,
    networkRxBytes: row.networkRxBytes,
    networkTxBytes: row.networkTxBytes,
  };
}

function samplerFor(docker: FakeDocker, intervalMs = NEVER_AGAIN_MS) {
  const { db, postgres } = database();
  const sampler = new MetricsSampler({ db, docker, devices: [], intervalMs });
  cleanups.push(() => sampler.stop());
  return { sampler, postgres };
}

function idleDocker(): FakeDocker {
  return new FakeDocker(
    async () => [container("a")],
    async () => statsOf(1),
  );
}

function startOutcome(sampler: MetricsSampler): Promise<string> {
  return Promise.race([
    Promise.resolve(sampler.start()).then(() => "returned"),
    sleep(500).then(() => "blocked"),
  ]);
}

describe("MetricsSampler.start", () => {
  it("returns while Docker's stats never answer", async () => {
    const docker = new FakeDocker(
      async () => [container("a")],
      () => new Promise(() => {}),
    );
    const { sampler } = samplerFor(docker);

    expect(await startOutcome(sampler)).toBe("returned");
    await waitFor("the hanging stats request", () =>
      docker.statsRequested.includes("a"),
    );
  });

  it("returns while Docker never answers the container list", async () => {
    const docker = new FakeDocker(
      () => new Promise(() => {}),
      async () => statsOf(1),
    );
    const { sampler } = samplerFor(docker);

    expect(await startOutcome(sampler)).toBe("returned");
  });

  it("takes the first sample without waiting for the interval", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker, NEVER_AGAIN_MS);

    sampler.start();

    await waitFor("the first sample", () => docker.listCalls === 1);
  });

  it("samples again once per interval", async () => {
    const docker = idleDocker();
    const intervalMs = 100;
    const { sampler } = samplerFor(docker, intervalMs);

    const startedAt = performance.now();
    sampler.start();
    await waitFor("four samples", () => docker.listCalls >= 4);
    const elapsed = performance.now() - startedAt;

    // The first is immediate, so the fourth is due at the third interval.
    expect(elapsed).toBeGreaterThanOrEqual(3 * intervalMs - 20);
  });

  it("does not double the sampling when called twice", async () => {
    const docker = idleDocker();
    const intervalMs = 200;
    const { sampler } = samplerFor(docker, intervalMs);

    const startedAt = performance.now();
    sampler.start();
    // Half an interval apart, so a second timer could not hide behind a shared
    // run: it would sample at 100, 300, 500... beside 200, 400, 600...
    await sleep(intervalMs / 2);
    sampler.start();
    await sleep(900);
    const calls = docker.listCalls;
    const elapsed = performance.now() - startedAt;

    expect(calls).toBeGreaterThanOrEqual(2);
    // One immediate sample, one per elapsed interval, one of slack.
    expect(calls).toBeLessThanOrEqual(Math.floor(elapsed / intervalMs) + 2);
  });
});

describe("MetricsSampler.stop", () => {
  it("starts no further samples", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker, 30);
    sampler.start();
    await waitFor("interval sampling", () => docker.listCalls >= 2);

    sampler.stop();
    const calls = docker.listCalls;
    await sleep(200);

    expect(docker.listCalls).toBe(calls);
  });

  it("stops everything after a double start", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker, 30);
    sampler.start();
    await sleep(15);
    sampler.start();
    await waitFor("interval sampling", () => docker.listCalls >= 2);

    sampler.stop();
    const calls = docker.listCalls;
    await sleep(200);

    expect(docker.listCalls).toBe(calls);
  });

  it("starts no further samples when the first is still in progress", async () => {
    const stats = gate();
    const docker = new FakeDocker(
      async () => [container("a")],
      async () => {
        await stats.opened;
        return statsOf(1);
      },
    );
    const { sampler } = samplerFor(docker, 30);
    sampler.start();
    await waitFor("the first sample", () => docker.statsRequested.length === 1);

    sampler.stop();
    stats.open();
    await sleep(200);

    expect(docker.listCalls).toBe(1);
  });
});

describe("MetricsSampler when the first sample fails", () => {
  it("leaves no unhandled rejection and keeps sampling on the interval", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    cleanups.push(() => {
      process.off("unhandledRejection", onUnhandled);
    });
    const docker = idleDocker();
    const { sampler, postgres } = samplerFor(docker, 50);
    postgres.rejecting = true;

    expect(() => sampler.start()).not.toThrow();
    await waitFor("the database to refuse", () => postgres.rejections >= 1);
    await waitFor("later samples", () => docker.listCalls >= 3);

    postgres.rejecting = false;
    const callsWhenHealthy = docker.listCalls;
    await waitFor(
      "samples after the database recovers",
      () => docker.listCalls >= callsWhenHealthy + 2,
    );
    const overview = await sampler.overview();

    expect(overview.containers.map((row) => row.id)).toEqual(["a"]);
    expect(unhandled).toEqual([]);
  });
});

describe("MetricsSampler container stats", () => {
  it("samples sixty slow containers in far less than their summed latency", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => `c${index}`);
    const docker = new FakeDocker(
      async () => ids.map((id) => container(id)),
      async (id) => {
        await sleep(50);
        return statsOf(ids.indexOf(id));
      },
    );
    const { sampler } = samplerFor(docker);

    const startedAt = performance.now();
    const overview = await sampler.sample();
    const elapsed = performance.now() - startedAt;

    expect(overview.containers.map((row) => row.id)).toEqual(ids);
    expect(elapsed).toBeLessThan(1_000);
  });

  it("keeps Docker's order and each container's own stats when answers arrive reversed", async () => {
    const ids = ["zeta", "alpha", "mid", "beta"];
    const answered: string[] = [];
    const gates = new Map(ids.map((id) => [id, gate()]));
    const docker = new FakeDocker(
      async () => ids.map((id) => container(id)),
      async (id) => {
        await gates.get(id)?.opened;
        answered.push(id);
        return statsOf(ids.indexOf(id) + 1);
      },
    );
    const { sampler } = samplerFor(docker);

    const sampling = sampler.sample();
    await waitFor(
      "every stats request",
      () => docker.statsRequested.length === ids.length,
    );
    for (const id of [...ids].reverse()) {
      gates.get(id)?.open();
      await sleep(5);
    }
    const { containers } = await sampling;

    expect(answered).toEqual(["beta", "mid", "alpha", "zeta"]);
    expect(containers).toEqual(
      ids.map((id, index) => ({
        id,
        name: `name-${id}`,
        image: `image-${id}:latest`,
        state: "running",
        status: "Up 3 hours",
        health: null,
        ...statsOf(index + 1),
      })),
    );
  });

  it.each(["exited", "created", "paused", "dead"])(
    "lists a container that is %s with null stats and never asks for them",
    async (state) => {
      const docker = new FakeDocker(
        async () => [container("idle", state)],
        async () => statsOf(9),
      );
      const { sampler } = samplerFor(docker);

      const { containers } = await sampler.sample();

      expect(containers).toHaveLength(1);
      expect(containers[0]).toMatchObject({ id: "idle", state });
      expect(statsIn(containers[0])).toEqual(NO_STATS);
      expect(docker.statsRequested).toEqual([]);
    },
  );

  it("nulls only the container whose stats request fails", async () => {
    const docker = new FakeDocker(
      async () => [container("a"), container("broken"), container("c")],
      async (id) => {
        if (id === "broken") throw new Error("no such container");
        return statsOf(id === "a" ? 1 : 3);
      },
    );
    const { sampler } = samplerFor(docker);

    const { containers } = await sampler.sample();

    expect(containers.map((row) => row.id)).toEqual(["a", "broken", "c"]);
    expect(containers.map(statsIn)).toEqual([statsOf(1), NO_STATS, statsOf(3)]);
  });

  it("reports a mixed host in order: running, stopped, failing and slow", async () => {
    const docker = new FakeDocker(
      async () => [
        container("slow"),
        container("stopped", "exited"),
        container("failing"),
        container("fast"),
        container("zero"),
      ],
      async (id) => {
        if (id === "failing") throw new Error("stats timed out");
        if (id === "slow") await sleep(40);
        if (id === "zero") {
          return {
            cpuPercent: 0,
            memoryBytes: 0,
            memoryPercent: 0,
            networkRxBytes: 0,
            networkTxBytes: 0,
          };
        }
        return statsOf(id === "slow" ? 1 : 4);
      },
    );
    const { sampler } = samplerFor(docker);

    const { containers } = await sampler.sample();

    expect(containers.map((row) => [row.id, statsIn(row)])).toEqual([
      ["slow", statsOf(1)],
      ["stopped", NO_STATS],
      ["failing", NO_STATS],
      ["fast", statsOf(4)],
      [
        "zero",
        {
          cpuPercent: 0,
          memoryBytes: 0,
          memoryPercent: 0,
          networkRxBytes: 0,
          networkTxBytes: 0,
        },
      ],
    ]);
    expect([...docker.statsRequested].sort()).toEqual([
      "failing",
      "fast",
      "slow",
      "zero",
    ]);
  });

  it("lists nothing when Docker reports no containers", async () => {
    const docker = new FakeDocker(
      async () => [],
      async () => statsOf(1),
    );
    const { sampler } = samplerFor(docker);

    expect((await sampler.sample()).containers).toEqual([]);
  });

  it("resolves with no containers when Docker cannot list them", async () => {
    const docker = new FakeDocker(
      () => Promise.reject(new Error("docker is down")),
      async () => statsOf(1),
    );
    const { sampler } = samplerFor(docker);

    expect((await sampler.overview()).containers).toEqual([]);
    expect(docker.statsRequested).toEqual([]);
  });
});

describe("MetricsSampler.overview", () => {
  it("waits for the first sample in progress instead of starting another", async () => {
    const stats = gate();
    const docker = new FakeDocker(
      async () => [container("a")],
      async () => {
        await stats.opened;
        return statsOf(7);
      },
    );
    const { sampler } = samplerFor(docker);
    sampler.start();
    await waitFor("the first sample", () => docker.statsRequested.length === 1);

    let settled = false;
    const pending = sampler.overview().finally(() => {
      settled = true;
    });
    await sleep(50);
    expect(settled).toBe(false);

    stats.open();
    const overview = await pending;

    expect(overview.containers.map(statsIn)).toEqual([statsOf(7)]);
    expect(docker.listCalls).toBe(1);
  });

  it("returns the finished sample without sampling again", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker);

    const sampled = await sampler.sample();
    const first = await sampler.overview();
    const second = await sampler.overview();

    expect(first).toEqual(sampled);
    expect(second).toEqual(sampled);
    expect(docker.listCalls).toBe(1);
  });

  it("returns the most recent of several samples", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker);
    await sampler.sample();
    docker.list = async () => [container("a"), container("b")];

    await sampler.sample();
    const overview = await sampler.overview();

    expect(overview.containers.map((row) => row.id)).toEqual(["a", "b"]);
    expect(docker.listCalls).toBe(2);
  });
});

describe("MetricsSampler.sample", () => {
  it("shares one run between concurrent callers", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker);

    const [first, second, third] = await Promise.all([
      sampler.sample(),
      sampler.sample(),
      sampler.sample(),
    ]);

    expect(docker.listCalls).toBe(1);
    expect(docker.statsRequested).toEqual(["a"]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("runs again once the shared run has finished", async () => {
    const docker = idleDocker();
    const { sampler } = samplerFor(docker);

    await Promise.all([sampler.sample(), sampler.sample()]);
    await sampler.sample();

    expect(docker.listCalls).toBe(2);
  });
});
