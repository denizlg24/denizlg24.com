import { describe, expect, it } from "bun:test";

import type { ForgeHealthConfig } from "./config";
import {
  classifyAgentResponse,
  createProbes,
  dockerProbe,
  type FetchLike,
  httpProbe,
  type Probe,
  type ProbeSpec,
  runProbe,
} from "./probes";
import {
  DEGRADED_AGENT,
  DISK_ERROR_AGENT,
  DISK_FULL_AGENT,
  DOCKER_UNAVAILABLE_AGENT,
  HEALTHY_AGENT,
  MEMORY_UNAVAILABLE_AGENT,
} from "./testing/agent-health";

const CONFIG: ForgeHealthConfig = {
  host: "127.0.0.1",
  port: 4011,
  agentHealthUrl: "http://127.0.0.1:4010/healthz",
  dockerSocket: "/var/run/docker.sock",
  edgeUrl: "http://127.0.0.1:8080/",
  tunnelReadyUrl: "http://127.0.0.1:2000/ready",
  sampleIntervalMs: 10_000,
};

interface Call {
  input: string;
  unix: string | undefined;
}

function fakeFetch(respond: (input: string) => Promise<Response>): {
  fetch: FetchLike;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (input, init) => {
      calls.push({ input, unix: init?.unix });
      return respond(input);
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function respondWith(status: number, body: unknown = null): FetchLike {
  return fakeFetch(async () =>
    body === null ? new Response(null, { status }) : json(status, body),
  ).fetch;
}

function refuse(): FetchLike {
  return fakeFetch(async () => {
    throw new TypeError(
      "Unable to connect. Is the computer able to access the url?",
    );
  }).fetch;
}

function required(probe: Probe | undefined): Probe {
  if (!probe) throw new Error("probe was not created");
  return probe;
}

describe("runProbe", () => {
  it("measures latency around the request with the injected clock", async () => {
    let clock = 1_000;
    const outcome = await runProbe(
      500,
      async () => {
        clock += 250;
        return { kind: "ok" };
      },
      () => clock,
    );
    expect(outcome).toEqual({ kind: "ok", latencyMs: 250 });
  });

  it("reports a request that outlives its timeout as a timeout", async () => {
    const outcome = await runProbe(
      20,
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    expect(outcome.kind).toBe("timeout");
  });

  it("times out a request that ignores the abort signal", async () => {
    const outcome = await runProbe(20, () => new Promise(() => {}));
    expect(outcome.kind).toBe("timeout");
  });

  it("reports a connection error as a hard failure", async () => {
    const outcome = await runProbe(500, async () => {
      throw new TypeError("connection refused");
    });
    expect(outcome.kind).toBe("hard");
  });

  it("passes a hard classification through with its message", async () => {
    const outcome = await runProbe(500, async () => ({
      kind: "hard",
      message: "HTTP 500",
    }));
    expect(outcome.kind).toBe("hard");
    if (outcome.kind === "hard") expect(outcome.message).toBe("HTTP 500");
  });

  it("passes a degraded classification through", async () => {
    const outcome = await runProbe(500, async () => ({
      kind: "degraded",
      message: "disk at 91%",
    }));
    expect(outcome.kind).toBe("degraded");
  });
});

function messageOf(result: { kind: string; message?: string }): string {
  return (result.message ?? "").toLowerCase();
}

describe("classifyAgentResponse", () => {
  it("reads 200 with status ok as success", () => {
    expect(classifyAgentResponse(200, HEALTHY_AGENT).kind).toBe("ok");
  });

  it("reads status degraded as a success marked degraded", () => {
    expect(classifyAgentResponse(200, DEGRADED_AGENT).kind).toBe("degraded");
  });

  it("reads unavailable from docker being unreachable as a hard failure naming docker", () => {
    const result = classifyAgentResponse(200, DOCKER_UNAVAILABLE_AGENT);
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("docker");
  });

  it("reads unavailable from a full disk as a hard failure naming the disk", () => {
    const result = classifyAgentResponse(200, DISK_FULL_AGENT);
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("disk");
  });

  it("reads unavailable from a disk error as a hard failure naming the disk", () => {
    const result = classifyAgentResponse(200, DISK_ERROR_AGENT);
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("disk");
  });

  it("reads unavailable from low allocatable memory as a starved failure", () => {
    expect(classifyAgentResponse(200, MEMORY_UNAVAILABLE_AGENT).kind).toBe(
      "starved",
    );
  });

  it("names memory as the cause of a memory-only unavailable", () => {
    expect(
      messageOf(classifyAgentResponse(200, MEMORY_UNAVAILABLE_AGENT)),
    ).toContain("memory");
  });

  it("keeps docker as a hard cause when memory is also low", () => {
    const result = classifyAgentResponse(200, {
      ...MEMORY_UNAVAILABLE_AGENT,
      docker: DOCKER_UNAVAILABLE_AGENT.docker,
    });
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("docker");
  });

  it("reads HTTP 503 with no body as a hard failure", () => {
    expect(classifyAgentResponse(503, null).kind).toBe("hard");
  });

  it("reads HTTP 503 with a docker-unavailable body as a hard failure", () => {
    expect(classifyAgentResponse(503, DOCKER_UNAVAILABLE_AGENT).kind).toBe(
      "hard",
    );
  });

  for (const [label, body] of [
    ["null", null],
    ["a string", "<html>Bad Gateway</html>"],
    ["an object without a status", { uptimeSeconds: 1 }],
    ["an unknown status", { ...HEALTHY_AGENT, status: "sideways" }],
    ["a bare status ok with nothing else", { status: "ok" }],
  ] as const) {
    it(`reads an unparseable body (${label}) as a hard failure`, () => {
      expect(classifyAgentResponse(200, body).kind).toBe("hard");
    });
  }
});

describe("agent probe", () => {
  it("calls the configured agent URL", async () => {
    const { fetch, calls } = fakeFetch(async () => json(200, HEALTHY_AGENT));
    await createProbes(CONFIG, fetch).agent();
    expect(calls.map((call) => call.input)).toContain(CONFIG.agentHealthUrl);
  });

  it("succeeds on an ok body", async () => {
    const outcome = await createProbes(
      CONFIG,
      respondWith(200, HEALTHY_AGENT),
    ).agent();
    expect(outcome.kind).toBe("ok");
  });

  it("is degraded on a degraded body", async () => {
    const outcome = await createProbes(
      CONFIG,
      respondWith(200, DEGRADED_AGENT),
    ).agent();
    expect(outcome.kind).toBe("degraded");
  });

  it("fails hard on a 503", async () => {
    const outcome = await createProbes(
      CONFIG,
      respondWith(503, DOCKER_UNAVAILABLE_AGENT),
    ).agent();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard on a 200 body that is not JSON", async () => {
    const fetch = fakeFetch(
      async () => new Response("not json", { status: 200 }),
    ).fetch;
    const outcome = await createProbes(CONFIG, fetch).agent();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard on a 200 body that fails the agent schema", async () => {
    const outcome = await createProbes(
      CONFIG,
      respondWith(200, { status: "ok" }),
    ).agent();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard on a refused connection", async () => {
    const outcome = await createProbes(CONFIG, refuse()).agent();
    expect(outcome.kind).toBe("hard");
  });

  it("times out on a 200 whose body never finishes arriving", async () => {
    const fetch = fakeFetch(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"status":'));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ).fetch;
    const outcome = await createProbes(CONFIG, fetch).agent();
    expect(outcome.kind).toBe("timeout");
  }, 15_000);
});

describe("docker probe", () => {
  it("pings over the configured socket", async () => {
    const { fetch, calls } = fakeFetch(
      async () => new Response("OK", { status: 200 }),
    );
    await createProbes(CONFIG, fetch).docker();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input.endsWith("/_ping")).toBe(true);
    expect(calls[0]?.unix).toBe(CONFIG.dockerSocket);
  });

  it("succeeds on 200", async () => {
    const outcome = await createProbes(
      CONFIG,
      fakeFetch(async () => new Response("OK", { status: 200 })).fetch,
    ).docker();
    expect(outcome.kind).toBe("ok");
  });

  it("fails hard on a 500", async () => {
    const outcome = await createProbes(CONFIG, respondWith(500)).docker();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard when the socket refuses", async () => {
    const outcome = await createProbes(CONFIG, refuse()).docker();
    expect(outcome.kind).toBe("hard");
  });
});

describe("edge probe", () => {
  it("is created only when EDGE_URL is configured", () => {
    expect(
      createProbes({ ...CONFIG, edgeUrl: null }, respondWith(200)).edge,
    ).toBeUndefined();
  });

  it("calls the configured edge URL", async () => {
    const { fetch, calls } = fakeFetch(
      async () => new Response(null, { status: 200 }),
    );
    await required(createProbes(CONFIG, fetch).edge)();
    expect(calls.map((call) => call.input)).toContain(CONFIG.edgeUrl ?? "");
  });

  for (const status of [200, 301, 404, 499]) {
    it(`counts HTTP ${status} as up`, async () => {
      const outcome = await required(
        createProbes(CONFIG, respondWith(status)).edge,
      )();
      expect(outcome.kind).toBe("ok");
    });
  }

  for (const status of [500, 502, 503]) {
    it(`fails hard on HTTP ${status}`, async () => {
      const outcome = await required(
        createProbes(CONFIG, respondWith(status)).edge,
      )();
      expect(outcome.kind).toBe("hard");
    });
  }

  it("fails hard on a refused connection", async () => {
    const outcome = await required(createProbes(CONFIG, refuse()).edge)();
    expect(outcome.kind).toBe("hard");
  });
});

describe("tunnel probe", () => {
  it("is created only when TUNNEL_READY_URL is configured", () => {
    expect(
      createProbes({ ...CONFIG, tunnelReadyUrl: null }, respondWith(200))
        .tunnel,
    ).toBeUndefined();
  });

  it("calls the configured readiness URL", async () => {
    const { fetch, calls } = fakeFetch(
      async () => new Response(null, { status: 200 }),
    );
    await required(createProbes(CONFIG, fetch).tunnel)();
    expect(calls.map((call) => call.input)).toContain(
      CONFIG.tunnelReadyUrl ?? "",
    );
  });

  for (const status of [200, 204]) {
    it(`counts HTTP ${status} as ready`, async () => {
      const outcome = await required(
        createProbes(CONFIG, respondWith(status)).tunnel,
      )();
      expect(outcome.kind).toBe("ok");
    });
  }

  for (const status of [301, 404, 503]) {
    it(`fails hard on HTTP ${status}`, async () => {
      const outcome = await required(
        createProbes(CONFIG, respondWith(status)).tunnel,
      )();
      expect(outcome.kind).toBe("hard");
    });
  }
});

const HTTP_SPEC: ProbeSpec = { timeoutMs: 2_000, budgetMs: 1_000 };

/** A loopback server whose `/moved-*` paths redirect to a `/landing-*` path that records each hit. */
function redirectingServer(): {
  base: string;
  landed: string[];
  stop: () => void;
} {
  const landed: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/moved-301") {
        return new Response(null, {
          status: 301,
          headers: { location: "/landing-500" },
        });
      }
      if (pathname === "/moved-308") {
        return new Response(null, {
          status: 308,
          headers: { location: "/landing-500" },
        });
      }
      if (pathname === "/moved-301-to-ok") {
        return new Response(null, {
          status: 301,
          headers: { location: "/landing-200" },
        });
      }
      if (pathname === "/moved-308-to-ok") {
        return new Response(null, {
          status: 308,
          headers: { location: "/landing-200" },
        });
      }
      landed.push(pathname);
      if (pathname === "/landing-500") {
        return new Response("boom", { status: 500 });
      }
      return new Response("fine", { status: 200 });
    },
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    landed,
    stop: () => server.stop(true),
  };
}

describe("httpProbe redirects", () => {
  for (const status of [301, 308]) {
    it(`judges a ${status} by its own status, up under a maxStatus of 500`, async () => {
      const server = redirectingServer();
      try {
        const outcome = await httpProbe(
          `${server.base}/moved-${status}`,
          HTTP_SPEC,
          500,
        )();
        expect(outcome.kind).toBe("ok");
        expect(server.landed).toEqual([]);
      } finally {
        server.stop();
      }
    });

    it(`judges a ${status} by its own status, a hard failure under a maxStatus of 300`, async () => {
      const server = redirectingServer();
      try {
        const outcome = await httpProbe(
          `${server.base}/moved-${status}-to-ok`,
          HTTP_SPEC,
          300,
        )();
        expect(outcome.kind).toBe("hard");
        expect(server.landed).toEqual([]);
      } finally {
        server.stop();
      }
    });
  }

  it("hands a redirect response to the caller's fetch untouched", async () => {
    const { fetch } = fakeFetch(
      async () =>
        new Response(null, {
          status: 308,
          headers: { location: "http://127.0.0.1:1/elsewhere" },
        }),
    );
    expect(
      (await httpProbe("http://edge/", HTTP_SPEC, 500, fetch)()).kind,
    ).toBe("ok");
    expect(
      (await httpProbe("http://edge/", HTTP_SPEC, 300, fetch)()).kind,
    ).toBe("hard");
  });
});

/** A response whose body sends one chunk and then never ends; records cancellation. */
function endlessBody(status: number): {
  response: () => Response;
  cancelled: () => boolean;
} {
  let wasCancelled = false;
  return {
    cancelled: () => wasCancelled,
    response: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("O"));
          },
          cancel() {
            wasCancelled = true;
          },
        }),
        { status },
      ),
  };
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("dockerProbe with a body that never finishes", () => {
  it("reads a 200 as ok without waiting for the body", async () => {
    const body = endlessBody(200);
    const { fetch } = fakeFetch(async () => body.response());
    const started = performance.now();
    const outcome = await dockerProbe("/var/run/docker.sock", fetch)();
    expect(outcome.kind).toBe("ok");
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 15_000);

  it("cancels the body of a 200", async () => {
    const body = endlessBody(200);
    const { fetch } = fakeFetch(async () => body.response());
    await dockerProbe("/var/run/docker.sock", fetch)();
    await settled();
    expect(body.cancelled()).toBe(true);
  }, 15_000);

  for (const status of [201, 204, 299]) {
    it(`reads HTTP ${status} as ok without waiting for the body`, async () => {
      const body = endlessBody(status);
      const { fetch } = fakeFetch(async () => body.response());
      const started = performance.now();
      const outcome = await dockerProbe("/var/run/docker.sock", fetch)();
      expect(outcome.kind).toBe("ok");
      expect(performance.now() - started).toBeLessThan(1_000);
    }, 15_000);
  }

  for (const status of [301, 404, 500, 503]) {
    it(`reads HTTP ${status} as a hard failure without waiting for the body`, async () => {
      const body = endlessBody(status);
      const { fetch } = fakeFetch(async () => body.response());
      const started = performance.now();
      const outcome = await dockerProbe("/var/run/docker.sock", fetch)();
      expect(outcome.kind).toBe("hard");
      expect(performance.now() - started).toBeLessThan(1_000);
    }, 15_000);
  }

  it("cancels the body of a non-200", async () => {
    const body = endlessBody(500);
    const { fetch } = fakeFetch(async () => body.response());
    await dockerProbe("/var/run/docker.sock", fetch)();
    await settled();
    expect(body.cancelled()).toBe(true);
  }, 15_000);
});
