import { describe, expect, it } from "bun:test";

import type { FetchLike } from "../probes";
import {
  type MongoClientLike,
  mongoPinger,
  type PostgresClientLike,
  pingProbe,
  postgresPinger,
  type RedisClientLike,
  readyProbe,
  redisPinger,
} from "./engines";

function respond(status: number): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: async (input) => {
      urls.push(input);
      return new Response(status === 204 ? null : "body", { status });
    },
  };
}

describe("pingProbe", () => {
  it("reads a ping that resolves as ok", async () => {
    const outcome = await pingProbe({ ping: async () => {} })();
    expect(outcome.kind).toBe("ok");
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("reads a thrown ping as a hard failure carrying the error", async () => {
    const outcome = await pingProbe({
      ping: async () => {
        throw new Error("ECONNREFUSED 127.0.0.1:5433");
      },
    })();
    expect(outcome.kind).toBe("hard");
    if (outcome.kind === "hard") {
      expect(outcome.message).toContain("ECONNREFUSED");
    }
  });

  it("reads a ping that outlives the timeout as a timeout", async () => {
    const outcome = await pingProbe(
      { ping: () => new Promise<void>(() => {}) },
      50,
    )();
    expect(outcome.kind).toBe("timeout");
  });

  it("returns within roughly the timeout when the ping hangs", async () => {
    const started = performance.now();
    await pingProbe({ ping: () => new Promise<void>(() => {}) }, 50)();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("pings once per probe run", async () => {
    let pings = 0;
    const probe = pingProbe({
      ping: async () => {
        pings += 1;
      },
    });
    await probe();
    await probe();
    expect(pings).toBe(2);
  });
});

describe("readyProbe", () => {
  for (const status of [200, 204]) {
    it(`reads ${status} as ok`, async () => {
      const outcome = await readyProbe(
        "http://127.0.0.1:7700/health",
        respond(status).fetch,
      )();
      expect(outcome.kind).toBe("ok");
    });
  }

  for (const status of [404, 500, 503]) {
    it(`reads ${status} as a hard failure`, async () => {
      const outcome = await readyProbe(
        "http://127.0.0.1:7700/health",
        respond(status).fetch,
      )();
      expect(outcome.kind).toBe("hard");
    });
  }

  it("reads a refused connection as a hard failure", async () => {
    const outcome = await readyProbe(
      "http://127.0.0.1:7700/health",
      async () => {
        throw new TypeError("Unable to connect");
      },
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("requests the readiness URL it was given", async () => {
    const fake = respond(200);
    await readyProbe("http://127.0.0.1:8080/ready", fake.fetch)();
    expect(fake.urls).toEqual(["http://127.0.0.1:8080/ready"]);
  });
});

interface FakeClient {
  url: string;
  closed: number;
}

/** Hands out clients in order; each script entry decides how that client behaves. */
function factory<T>(build: (record: FakeClient, index: number) => T): {
  create: (url: string) => T;
  clients: FakeClient[];
} {
  const clients: FakeClient[] = [];
  return {
    clients,
    create: (url) => {
      const record: FakeClient = { url, closed: 0 };
      clients.push(record);
      return build(record, clients.length - 1);
    },
  };
}

const URL_ = async () => "redis://forge-health:secret@127.0.0.1:6380";

function redisClients(behaviour: ("ok" | "ping-fails" | "connect-fails")[]) {
  return factory<RedisClientLike>((record, index) => {
    const mode = behaviour[index] ?? "ok";
    return {
      connect: async () => {
        if (mode === "connect-fails") throw new Error("ECONNREFUSED");
      },
      ping: async () => {
        if (mode === "ping-fails") throw new Error("Connection closed");
        return "PONG";
      },
      close: () => {
        record.closed += 1;
      },
    };
  });
}

function mongoClients(behaviour: ("ok" | "ping-fails" | "connect-fails")[]) {
  return factory<MongoClientLike>((record, index) => {
    const mode = behaviour[index] ?? "ok";
    return {
      connect: async () => {
        if (mode === "connect-fails")
          throw new Error("MongoServerSelectionError");
      },
      db: () => ({
        command: async () => {
          if (mode === "ping-fails") throw new Error("connection reset");
          return { ok: 1 };
        },
      }),
      close: async () => {
        record.closed += 1;
      },
    };
  });
}

function postgresClients(behaviour: ("ok" | "ping-fails")[]) {
  return factory<PostgresClientLike>((record, index) => {
    const mode = behaviour[index] ?? "ok";
    const query = (_strings: TemplateStringsArray): PromiseLike<unknown> =>
      mode === "ping-fails"
        ? Promise.reject(new Error("terminating connection"))
        : Promise.resolve([{ "?column?": 1 }]);
    return Object.assign(query, {
      close: () => {
        record.closed += 1;
      },
    });
  });
}

describe("redisPinger", () => {
  it("builds its client lazily and reuses it while pings succeed", async () => {
    const fake = redisClients(["ok"]);
    const probe = pingProbe(redisPinger(URL_, fake.create));
    expect(fake.clients.length).toBe(0);
    expect((await probe()).kind).toBe("ok");
    expect((await probe()).kind).toBe("ok");
    expect(fake.clients.length).toBe(1);
  });

  it("closes a client whose ping failed", async () => {
    const fake = redisClients(["ping-fails", "ok"]);
    const probe = pingProbe(redisPinger(URL_, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect(fake.clients[0]?.closed).toBeGreaterThanOrEqual(1);
  });

  it("builds a new client on the next ping and reads ok again", async () => {
    const fake = redisClients(["ping-fails", "ok"]);
    const probe = pingProbe(redisPinger(URL_, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect((await probe()).kind).toBe("ok");
    expect(fake.clients.length).toBe(2);
    expect(fake.clients[1]?.closed).toBe(0);
  });

  it("closes a client whose initial connect fails, then recovers", async () => {
    const fake = redisClients(["connect-fails", "ok"]);
    const probe = pingProbe(redisPinger(URL_, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect(fake.clients[0]?.closed).toBeGreaterThanOrEqual(1);
    expect((await probe()).kind).toBe("ok");
  });

  it("builds the client from the credential's URL", async () => {
    const fake = redisClients(["ok"]);
    await pingProbe(redisPinger(URL_, fake.create))();
    expect(fake.clients[0]?.url).toBe(await URL_());
  });
});

describe("mongoPinger", () => {
  const mongoUrl = async () =>
    "mongodb://forge-health:secret@127.0.0.1:27018/admin";

  it("closes a client whose ping failed and recovers with a new one", async () => {
    const fake = mongoClients(["ping-fails", "ok"]);
    const probe = pingProbe(mongoPinger(mongoUrl, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect(fake.clients[0]?.closed).toBeGreaterThanOrEqual(1);
    expect((await probe()).kind).toBe("ok");
    expect(fake.clients.length).toBe(2);
  });

  it("closes a client whose initial connect fails", async () => {
    const fake = mongoClients(["connect-fails", "ok"]);
    const probe = pingProbe(mongoPinger(mongoUrl, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect(fake.clients[0]?.closed).toBeGreaterThanOrEqual(1);
    expect((await probe()).kind).toBe("ok");
  });

  it("reuses a healthy client", async () => {
    const fake = mongoClients(["ok"]);
    const probe = pingProbe(mongoPinger(mongoUrl, fake.create));
    await probe();
    await probe();
    expect(fake.clients.length).toBe(1);
  });
});

describe("postgresPinger", () => {
  const pgUrl = async () =>
    "postgres://forge_health:secret@127.0.0.1:5433/denizcloud";

  it("closes a client whose ping failed and recovers with a new one", async () => {
    const fake = postgresClients(["ping-fails", "ok"]);
    const probe = pingProbe(postgresPinger(pgUrl, fake.create));
    expect((await probe()).kind).toBe("hard");
    expect(fake.clients[0]?.closed).toBeGreaterThanOrEqual(1);
    expect((await probe()).kind).toBe("ok");
    expect(fake.clients.length).toBe(2);
  });

  it("reuses a healthy client", async () => {
    const fake = postgresClients(["ok"]);
    const probe = pingProbe(postgresPinger(pgUrl, fake.create));
    await probe();
    await probe();
    expect(fake.clients.length).toBe(1);
  });
});
