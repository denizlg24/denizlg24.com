import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentApplyEnvRequest,
  AgentGcRequest,
  AgentHealth,
  AgentRebootRequest,
  AgentRebootResult,
  AgentRecoveryPublishRequest,
  AgentRecoveryRequest,
} from "@repo/schemas/cloud";

import { BuildLogStore } from "./build-log";
import type { CaddyRouteEntry } from "./caddy";
import { SerialQueueDrainingError } from "./concurrency";
import { ForgeContainerNotFoundError } from "./docker";
import { deploymentRequest } from "./fixtures";
import type { HealthService } from "./health";
import { DeploymentQueue } from "./queue";
import { createAgentApp } from "./routes";
import type { ApplyEnvResult } from "./run";
import type { ForgeTelemetry } from "./telemetry";

const TOKEN = "t".repeat(32);
const AUTH = { authorization: `Bearer ${TOKEN}` };

function healthStub(status: AgentHealth["status"]): HealthService {
  return {
    check: async (): Promise<AgentHealth> => ({
      status,
      version: "test",
      uptimeSeconds: 1,
      docker: {
        reachable: status !== "unavailable",
        version: "27.1.1",
        containersRunning: 0,
        error: null,
      },
      disk: {
        path: "/var/lib/docker",
        totalBytes: 100,
        freeBytes: 50,
        usedPercent: 50,
        error: null,
      },
      queue: { running: 0, capacity: 1, deploymentIds: [] },
    }),
  } as unknown as HealthService;
}

function telemetryStub(status: AgentHealth["status"]): ForgeTelemetry {
  return {
    snapshot: async () => ({
      timestamp: "2026-08-09T12:00:00.000Z",
      health: await healthStub(status).check(),
      containers: [],
      images: [],
    }),
    logs: async () =>
      (async function* () {
        yield "2026-08-09T12:00:00Z ready";
      })(),
  } as unknown as ForgeTelemetry;
}

function app(
  options: {
    status?: AgentHealth["status"];
    logRoot?: string;
    telemetry?: ForgeTelemetry;
    applyEnvResult?: ApplyEnvResult;
    rebootResult?: AgentRebootResult;
    publishRecoveryError?: Error;
  } = {},
) {
  const queue = new DeploymentQueue({
    capacity: 1,
    pollIntervalMs: 1_000,
    heartbeatIntervalMs: 10_000,
    claim: async () => null,
    report: async () => {},
    runner: () => new Promise(() => {}),
  });
  const logs = new BuildLogStore({
    root: options.logRoot ?? join(tmpdir(), "forge-agent-absent"),
  });
  const torndown: string[] = [];
  const restarted: string[] = [];
  const rehosted: {
    deploymentId: string;
    hostnames: string[];
    redirects: { hostname: string; to: string }[];
  }[] = [];
  const collected: AgentGcRequest[] = [];
  const envApplied: AgentApplyEnvRequest[] = [];
  const recovered: AgentRecoveryRequest[] = [];
  const published: AgentRecoveryPublishRequest[] = [];
  const rebootRequests: AgentRebootRequest[] = [];
  const routes: CaddyRouteEntry[] = [
    {
      deploymentId: "dep-1",
      projectSlug: "app",
      hostnames: ["app.denizlg24.com"],
      upstream: "127.0.0.1:24817",
    },
  ];
  return {
    queue,
    logs,
    routes,
    torndown,
    restarted,
    rehosted,
    collected,
    envApplied,
    recovered,
    published,
    rebootRequests,
    instance: createAgentApp({
      token: TOKEN,
      health: healthStub(options.status ?? "ok"),
      telemetry: options.telemetry ?? telemetryStub(options.status ?? "ok"),
      queue,
      logs,
      routes: () => routes,
      teardown: async (deploymentId) => {
        torndown.push(deploymentId);
        return { containerRemoved: true, imageRemoved: null };
      },
      restart: async (deploymentId) => {
        restarted.push(deploymentId);
        return { restarted: true, healthy: true, error: null };
      },
      applyEnv: async (request) => {
        envApplied.push(request);
        return (
          options.applyEnvResult ?? {
            recreated: true,
            containerId: "container-new",
            healthy: true,
            rolledBack: false,
            error: null,
          }
        );
      },
      recover: async (request) => {
        recovered.push(request);
        return {
          restored: true,
          containerId: "container-recovered",
          port: request.port,
          imageReference: request.imageReference,
          environmentHmacSha256: request.expectedEnvironmentHmacSha256,
          error: null,
        };
      },
      publishRecovery: async (request) => {
        if (options.publishRecoveryError) throw options.publishRecoveryError;
        published.push(request);
        return {
          reference: `ghcr.io/denizlg24/forge-recovery/app@sha256:${"a".repeat(64)}`,
          digest: `sha256:${"a".repeat(64)}`,
        };
      },
      rehost: async (deploymentId, hostnames, routeOptions) => {
        if (!routes.some((route) => route.deploymentId === deploymentId)) {
          return false;
        }
        rehosted.push({
          deploymentId,
          hostnames,
          redirects: routeOptions.redirects ?? [],
        });
        return true;
      },
      collectGarbage: async (request) => {
        collected.push(request);
        return {
          dryRun: request.dryRun,
          imagesRemoved: [],
          imagesSkipped: [],
          containersRemoved: [],
          buildsRemoved: [],
          logsRemoved: [],
          cacheDirsRemoved: [],
          builderCacheReclaimedBytes: null,
          builderCachePruneSkipped: false,
          disk: {
            path: "/var/lib/docker",
            totalBytes: 100,
            freeBytes: 50,
            usedPercent: 50,
            error: null,
          },
          failures: [],
        };
      },
      requestReboot: async (request) => {
        rebootRequests.push(request);
        return (
          options.rebootResult ?? {
            requested: true,
            drainedMs: 1_200,
            running: 0,
            error: null,
          }
        );
      },
    }),
  };
}

describe("GET /healthz", () => {
  it("is reachable without a token", async () => {
    const response = await app().instance.request("/healthz");
    expect(response.status).toBe(200);
    expect((await response.json()).status).toBe("ok");
  });

  it("answers 503 when the agent cannot deploy", async () => {
    const response = await app({ status: "unavailable" }).instance.request(
      "/healthz",
    );
    expect(response.status).toBe(503);
  });

  it("answers 200 while merely degraded", async () => {
    const response = await app({ status: "degraded" }).instance.request(
      "/healthz",
    );
    expect(response.status).toBe(200);
  });
});

describe("authentication", () => {
  it("guards every route except /healthz", async () => {
    const { instance } = app();
    for (const path of [
      "/deployments",
      "/routes",
      "/telemetry",
      "/containers/dep-1/logs",
      `/deployments/${crypto.randomUUID()}`,
      `/deployments/${crypto.randomUUID()}/logs`,
    ]) {
      expect((await instance.request(path)).status).toBe(401);
    }
  });
});

interface ExpositionSample {
  name: string;
  type: string;
  value: number;
}

const METRIC_TYPES = ["counter", "gauge", "histogram", "summary", "untyped"];
const SAMPLE_LINE =
  /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^\n]*\})? ([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?: -?\d+)?$/;
const TYPE_LINE = /^# TYPE ([a-zA-Z_:][a-zA-Z0-9_:]*) ([a-z]+)$/;

function parseExposition(body: string): ExpositionSample[] {
  if (!body.endsWith("\n")) throw new Error("body does not end with a newline");
  const types = new Map<string, string>();
  const samples: ExpositionSample[] = [];
  for (const line of body.slice(0, -1).split("\n")) {
    if (line === "" || line.startsWith("# HELP ")) continue;
    if (line.startsWith("#")) {
      const [, name, type] = TYPE_LINE.exec(line) ?? [];
      if (!name || !type || !METRIC_TYPES.includes(type)) {
        throw new Error(`malformed comment line: ${line}`);
      }
      if (types.has(name)) throw new Error(`repeated TYPE for ${name}`);
      types.set(name, type);
      continue;
    }
    const [, name, , value] = SAMPLE_LINE.exec(line) ?? [];
    if (!name || !value) throw new Error(`malformed sample line: ${line}`);
    const type =
      types.get(name) ?? types.get(name.replace(/_(bucket|sum|count)$/, ""));
    if (!type) throw new Error(`no TYPE line before the sample: ${line}`);
    samples.push({ name, type, value: Number(value) });
  }
  return samples;
}

function sampleOf(samples: ExpositionSample[], name: string): ExpositionSample {
  const matching = samples.filter((sample) => sample.name === name);
  const [sample] = matching;
  if (!sample || matching.length > 1) {
    throw new Error(`expected one ${name} sample, found ${matching.length}`);
  }
  return sample;
}

async function scrape(
  instance: ReturnType<typeof createAgentApp>,
): Promise<ExpositionSample[]> {
  const response = await instance.request("/metrics", { headers: AUTH });
  expect(response.status).toBe(200);
  return parseExposition(await response.text());
}

function cpuSeconds(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1_000_000;
}

function burnCpu(seconds: number): void {
  const target = cpuSeconds() + seconds;
  while (cpuSeconds() < target) Math.sqrt(Math.random());
}

function brokenApp() {
  const touched: string[] = [];
  let armed = false;
  const fail = (name: string): never => {
    touched.push(name);
    throw new Error(`${name} must not be used`);
  };
  const trap = <T extends object>(name: string, target: T): T =>
    new Proxy(target, {
      get: (object, property) =>
        armed
          ? fail(`${name}.${String(property)}`)
          : Reflect.get(object, property, object),
    });
  const { queue, logs } = app();
  const instance = createAgentApp({
    token: TOKEN,
    health: trap("health", healthStub("ok")),
    telemetry: trap("telemetry", telemetryStub("ok")),
    hardware: async () => fail("hardware"),
    network: async () => fail("network"),
    queue: trap("queue", queue),
    logs: trap("logs", logs),
    routes: () => fail("routes"),
    teardown: async () => fail("teardown"),
    restart: async () => fail("restart"),
    applyEnv: async () => fail("applyEnv"),
    recover: async () => fail("recover"),
    publishRecovery: async () => fail("publishRecovery"),
    rehost: async () => fail("rehost"),
    collectGarbage: async () => fail("collectGarbage"),
    requestReboot: async () => fail("requestReboot"),
  });
  armed = true;
  return { instance, touched };
}

describe("GET /metrics", () => {
  const refusedHeaders: [string, Record<string, string>][] = [
    ["no token", {}],
    ["a wrong token", { authorization: "Bearer wrong" }],
    [
      "a wrong token of the right length",
      { authorization: `Bearer ${"x".repeat(TOKEN.length)}` },
    ],
    ["a truncated token", { authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
    ["the token under another scheme", { authorization: `Basic ${TOKEN}` }],
  ];

  for (const [label, headers] of refusedHeaders) {
    it(`refuses ${label} exactly as the other guarded routes do`, async () => {
      const { instance } = app();
      const guarded = await instance.request("/routes", { headers });
      const response = await instance.request("/metrics", { headers });
      const body = await response.text();

      expect(response.status).toBe(401);
      expect(response.status).toBe(guarded.status);
      expect(response.headers.get("content-type")).toBe(
        guarded.headers.get("content-type"),
      );
      expect(body).toBe(await guarded.text());
      expect(body).not.toContain("process_");
      expect(body).not.toContain("# TYPE");
    });
  }

  it("answers as text/plain in exposition format 0.0.4", async () => {
    const response = await app().instance.request("/metrics", {
      headers: AUTH,
    });
    const [mediaType, ...parameters] = (
      response.headers.get("content-type") ?? ""
    )
      .split(";")
      .map((part) => part.trim());

    expect(response.status).toBe(200);
    expect(mediaType).toBe("text/plain");
    expect(parameters).toContain("version=0.0.4");
  });

  it("types every sample, one per line, with finite values", async () => {
    const samples = await scrape(app().instance);

    expect(samples.length).toBeGreaterThanOrEqual(3);
    for (const sample of samples) {
      expect(Number.isFinite(sample.value)).toBe(true);
    }
  });

  it("exposes the process metrics with their types", async () => {
    const samples = await scrape(app().instance);

    expect(sampleOf(samples, "process_cpu_seconds_total").type).toBe("counter");
    expect(sampleOf(samples, "process_resident_memory_bytes").type).toBe(
      "gauge",
    );
    expect(sampleOf(samples, "process_start_time_seconds").type).toBe("gauge");
  });

  it("reports CPU time in seconds, user and system together", async () => {
    const { instance } = app();
    burnCpu(0.05);
    const before = cpuSeconds();
    const { value } = sampleOf(
      await scrape(instance),
      "process_cpu_seconds_total",
    );
    const after = cpuSeconds();

    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeGreaterThanOrEqual(before - 0.02);
    expect(value).toBeLessThanOrEqual(after + 0.02);
  });

  it("never lowers the CPU counter and raises it as CPU is spent", async () => {
    const { instance } = app();
    const read = async () =>
      sampleOf(await scrape(instance), "process_cpu_seconds_total").value;

    const first = await read();
    const second = await read();
    burnCpu(0.1);
    const third = await read();

    expect(second).toBeGreaterThanOrEqual(first);
    expect(third - second).toBeGreaterThanOrEqual(0.08);
  });

  it("reports resident memory in bytes", async () => {
    const { value } = sampleOf(
      await scrape(app().instance),
      "process_resident_memory_bytes",
    );
    const reference = process.memoryUsage().rss;

    expect(value).toBeGreaterThan(0);
    expect(value).toBeGreaterThan(reference / 4);
    expect(value).toBeLessThan(reference * 4);
  });

  it("reports a start time in Unix seconds within this process's life", async () => {
    const { value } = sampleOf(
      await scrape(app().instance),
      "process_start_time_seconds",
    );
    const now = Date.now() / 1_000;

    expect(value).toBeLessThanOrEqual(now);
    expect(value).toBeGreaterThanOrEqual(now - process.uptime() - 2);
  });

  it("keeps the start time fixed between requests", async () => {
    const { instance } = app();
    const read = async () =>
      sampleOf(await scrape(instance), "process_start_time_seconds").value;

    const first = await read();
    await Bun.sleep(2_500);
    const second = await read();

    expect(Math.abs(second - first)).toBeLessThanOrEqual(2);
  });

  it("answers without touching any dependency, even when all of them throw", async () => {
    const { instance, touched } = brokenApp();
    const samples = await scrape(instance);

    expect(
      sampleOf(samples, "process_resident_memory_bytes").value,
    ).toBeGreaterThan(0);
    expect(touched).toEqual([]);
  });

  it("answers while the agent is unavailable and its queue is full", async () => {
    const { instance, queue } = app({ status: "unavailable" });
    queue.submit(deploymentRequest());

    expect((await instance.request("/healthz")).status).toBe(503);
    expect(
      sampleOf(await scrape(instance), "process_cpu_seconds_total").value,
    ).toBeGreaterThanOrEqual(0);
  });

  it("leaves /healthz open to a caller without a valid token", async () => {
    const { instance } = app();
    await scrape(instance);

    const callers: Record<string, string>[] = [
      {},
      { authorization: "Bearer wrong" },
    ];
    for (const headers of callers) {
      const response = await instance.request("/healthz", { headers });
      expect(response.status).toBe(200);
      expect((await response.json()).status).toBe("ok");
    }
  });
});

describe("POST /deployments", () => {
  it("accepts a valid request", async () => {
    const request = deploymentRequest();
    const response = await app().instance.request("/deployments", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify(request),
    });

    expect(response.status).toBe(202);
    expect((await response.json()).deployment.deploymentId).toBe(
      request.deploymentId,
    );
  });

  it("rejects a malformed request with the failing issues", async () => {
    const response = await app().instance.request("/deployments", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ deploymentId: "not-a-uuid" }),
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("INVALID_REQUEST");
    expect(body.error.issues.length).toBeGreaterThan(0);
  });

  it("rejects a non-JSON body without throwing", async () => {
    const response = await app().instance.request("/deployments", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: "not json",
    });
    expect(response.status).toBe(400);
  });

  it("answers 429 at capacity", async () => {
    const { instance } = app();
    const send = (body: unknown) =>
      instance.request("/deployments", {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await send(deploymentRequest())).status).toBe(202);
    const second = await send(deploymentRequest());
    expect(second.status).toBe(429);
    expect((await second.json()).error.code).toBe("AT_CAPACITY");
  });
});

describe("GET /deployments/:id", () => {
  it("404s an unknown deployment", async () => {
    const response = await app().instance.request(
      `/deployments/${crypto.randomUUID()}`,
      { headers: AUTH },
    );
    expect(response.status).toBe(404);
  });

  it("returns a running deployment", async () => {
    const { queue, instance } = app();
    const request = deploymentRequest();
    queue.submit(request);

    const response = await instance.request(
      `/deployments/${request.deploymentId}`,
      { headers: AUTH },
    );

    expect(response.status).toBe(200);
    expect((await response.json()).deployment.status).toBe("building");
  });
});

describe("GET /deployments/:id/logs", () => {
  it("404s a deployment with no log", async () => {
    const response = await app().instance.request(
      `/deployments/${crypto.randomUUID()}/logs`,
      { headers: AUTH },
    );
    expect(response.status).toBe(404);
  });

  it("replays a finished build's log as SSE", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-agent-routes-"));
    try {
      const { logs, instance } = app({ logRoot: root });
      const log = await logs.open("dep-1");
      log.write("step 1\nstep 2\n");
      await logs.close("dep-1");

      const response = await instance.request("/deployments/dep-1/logs", {
        headers: AUTH,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const body = await response.text();
      expect(body).toContain("data: step 1");
      expect(body).toContain("data: step 2");
      expect(body).toContain("event: end");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("GET /routes", () => {
  it("returns the live routing table", async () => {
    const response = await app().instance.request("/routes", { headers: AUTH });
    expect(response.status).toBe(200);
    expect((await response.json()).routes[0].hostnames).toEqual([
      "app.denizlg24.com",
    ]);
  });
});

describe("GET /telemetry", () => {
  it("returns a Forge-scoped snapshot", async () => {
    const response = await app().instance.request("/telemetry", {
      headers: AUTH,
    });
    expect(response.status).toBe(200);
    expect((await response.json()).snapshot.containers).toEqual([]);
  });
});

describe("GET /containers/:id/logs", () => {
  it("streams runtime logs as SSE", async () => {
    const response = await app().instance.request("/containers/dep-1/logs", {
      headers: AUTH,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain("event: log");
    expect(body).toContain("ready");
    expect(body).toContain("event: end");
  });

  it("forwards an integer tail and falls back to 500 for invalid input", async () => {
    const tails: number[] = [];
    const telemetry = {
      snapshot: async () => telemetryStub("ok").snapshot(),
      logs: async (_id: string, options: { tail?: number }) => {
        tails.push(options.tail ?? -1);
        return (async function* () {
          yield "ready";
        })();
      },
    } as unknown as ForgeTelemetry;
    for (const tail of ["42", "invalid"]) {
      const response = await app({ telemetry }).instance.request(
        `/containers/dep-1/logs?tail=${tail}`,
        { headers: AUTH },
      );
      await response.text();
    }
    expect(tails).toEqual([42, 500]);
  });

  it("distinguishes a missing container from a Docker fault", async () => {
    const telemetry = (error: Error) =>
      ({
        snapshot: async () => telemetryStub("ok").snapshot(),
        logs: async () => {
          throw error;
        },
      }) as unknown as ForgeTelemetry;
    const missing = await app({
      telemetry: telemetry(new ForgeContainerNotFoundError()),
    }).instance.request("/containers/missing/logs", { headers: AUTH });
    expect(missing.status).toBe(404);

    const unavailable = await app({
      telemetry: telemetry(new Error("Docker socket closed")),
    }).instance.request("/containers/dep-1/logs", { headers: AUTH });
    expect(unavailable.status).toBe(502);
  });
});

describe("DELETE /deployments/:id", () => {
  it("tears down without caring whether anything was there", async () => {
    const { instance, torndown } = app();
    const id = crypto.randomUUID();
    const response = await instance.request(`/deployments/${id}`, {
      method: "DELETE",
      headers: AUTH,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      containerRemoved: true,
      imageRemoved: null,
    });
    expect(torndown).toEqual([id]);
  });
});

describe("POST /deployments/:id/cancel", () => {
  it("cancels a running deployment", async () => {
    const { queue, instance } = app();
    const request = deploymentRequest();
    queue.submit(request);

    const response = await instance.request(
      `/deployments/${request.deploymentId}/cancel`,
      { method: "POST", headers: AUTH },
    );

    expect(response.status).toBe(202);
  });

  it("409s a deployment that is not running", async () => {
    const response = await app().instance.request(
      `/deployments/${crypto.randomUUID()}/cancel`,
      { method: "POST", headers: AUTH },
    );
    expect(response.status).toBe(409);
  });
});

describe("POST /deployments/:id/restart", () => {
  it("restarts without rebuilding", async () => {
    const { instance, restarted } = app();
    const response = await instance.request("/deployments/dep-1/restart", {
      method: "POST",
      headers: AUTH,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      restarted: true,
      healthy: true,
      error: null,
    });
    expect(restarted).toEqual(["dep-1"]);
  });
});

describe("POST /deployments/:id/apply-env", () => {
  const request = deploymentRequest();
  const body = JSON.stringify({
    request,
    imageTag: "forge/app:abc1234-dep",
    port: 24_817,
  });

  it("recreates the container and reports the new id", async () => {
    const { instance, envApplied } = app();
    const response = await instance.request(
      `/deployments/${request.deploymentId}/apply-env`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body,
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      recreated: true,
      containerId: "container-new",
      healthy: true,
    });
    expect(envApplied).toHaveLength(1);
    expect(envApplied[0]?.request.deploymentId).toBe(request.deploymentId);
  });

  it("refuses a body whose deployment id is not the one in the path", async () => {
    const { instance, envApplied } = app();
    const response = await instance.request(
      `/deployments/${crypto.randomUUID()}/apply-env`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body,
      },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "DEPLOYMENT_ID_MISMATCH" },
    });
    expect(envApplied).toHaveLength(0);
  });

  // The cloud page reads the status to decide whether to report a per-deployment
  // failure, so a regression that always answered 200 has to fail here.
  it("answers 409 when the apply did not recreate the container", async () => {
    const { instance } = app({
      applyEnvResult: {
        recreated: false,
        containerId: null,
        healthy: false,
        rolledBack: true,
        error: "health check failed. The previous container was restored.",
      },
    });
    const response = await instance.request(
      `/deployments/${request.deploymentId}/apply-env`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body,
      },
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      recreated: false,
      rolledBack: true,
    });
  });

  // The id becomes a path segment under the access-log root.
  it("refuses a non-uuid deployment id on the requests route", async () => {
    const { instance } = app();
    const response = await instance.request(
      `/deployments/${encodeURIComponent("../../etc/passwd")}/requests`,
      { headers: AUTH },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_DEPLOYMENT_ID" },
    });
  });

  it("refuses a malformed body", async () => {
    const { instance, envApplied } = app();
    const response = await instance.request(
      `/deployments/${request.deploymentId}/apply-env`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ imageTag: "forge/app:1" }),
      },
    );

    expect(response.status).toBe(400);
    expect(envApplied).toHaveLength(0);
  });
});

describe("immutable recovery routes", () => {
  const request = deploymentRequest({ build: { builder: "dockerfile" } });
  const digest = `sha256:${"a".repeat(64)}`;
  const imageReference = `ghcr.io/denizlg24/forge-recovery/app@${digest}`;

  it("restores only a digest-pinned image for the matching deployment", async () => {
    const { instance, recovered } = app();
    const response = await instance.request(
      `/deployments/${request.deploymentId}/recover`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({
          request,
          imageReference,
          expectedEnvironmentHmacSha256: "b".repeat(64),
          port: 24_817,
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      restored: true,
      imageReference,
      port: 24_817,
    });
    expect(recovered).toHaveLength(1);
  });

  it("rejects a mutable recovery tag before it reaches Docker", async () => {
    const { instance, recovered } = app();
    const response = await instance.request(
      `/deployments/${request.deploymentId}/recover`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({
          request,
          imageReference: "ghcr.io/denizlg24/forge-recovery/hello-world:latest",
          expectedEnvironmentHmacSha256: "b".repeat(64),
          port: 24_817,
        }),
      },
    );

    expect(response.status).toBe(400);
    expect(recovered).toHaveLength(0);
  });

  it("publishes the matching live image as an immutable reference", async () => {
    const { instance, published } = app();
    const response = await instance.request(
      `/deployments/${request.deploymentId}/publish-recovery`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ request, localImage: "forge/hello-world:live" }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      reference: imageReference,
      digest,
    });
    expect(published).toHaveLength(1);
  });

  it("answers 503 while pushes are drained for a reboot", async () => {
    const { instance } = app({
      publishRecoveryError: new SerialQueueDrainingError(),
    });
    const response = await instance.request(
      `/deployments/${request.deploymentId}/publish-recovery`,
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ request, localImage: "forge/hello-world:live" }),
      },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "DRAINING_FOR_REBOOT" },
    });
  });

  it("rejects a body/path deployment mismatch on both routes", async () => {
    for (const [path, body] of [
      [
        "recover",
        {
          request,
          imageReference,
          expectedEnvironmentHmacSha256: "b".repeat(64),
          port: 24_817,
        },
      ],
      ["publish-recovery", { request, localImage: "forge/hello-world:live" }],
    ] as const) {
      const response = await app().instance.request(
        `/deployments/${crypto.randomUUID()}/${path}`,
        {
          method: "POST",
          headers: { ...AUTH, "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "DEPLOYMENT_ID_MISMATCH" },
      });
    }
  });
});

describe("POST /deployments/:id/promote", () => {
  it("replaces the hostname set of a live route", async () => {
    const { instance, rehosted } = app();
    const response = await instance.request("/deployments/dep-1/promote", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({
        hostnames: ["app.denizlg24.com", "clientsite.com"],
        redirects: [{ hostname: "www.clientsite.com", to: "clientsite.com" }],
      }),
    });

    expect(response.status).toBe(200);
    expect(rehosted).toEqual([
      {
        deploymentId: "dep-1",
        hostnames: ["app.denizlg24.com", "clientsite.com"],
        redirects: [{ hostname: "www.clientsite.com", to: "clientsite.com" }],
      },
    ]);
  });

  it("accepts the previous control plane's canonical redirect payload", async () => {
    const { instance, rehosted } = app();
    const response = await instance.request("/deployments/dep-1/promote", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({
        hostnames: ["app.denizlg24.com", "clientsite.com"],
        redirectHostnames: ["www.clientsite.com"],
        canonical: "clientsite.com",
      }),
    });

    expect(response.status).toBe(200);
    expect(rehosted[0]?.redirects).toEqual([
      { hostname: "www.clientsite.com", to: "clientsite.com" },
    ]);
  });

  it("409s a deployment that is not routed", async () => {
    const response = await app().instance.request(
      "/deployments/dep-missing/promote",
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ hostnames: ["app.denizlg24.com"] }),
      },
    );
    expect(response.status).toBe(409);
  });

  it("rejects an empty hostname set", async () => {
    const response = await app().instance.request(
      "/deployments/dep-1/promote",
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ hostnames: [] }),
      },
    );
    expect(response.status).toBe(400);
  });

  it("rejects a redirect to a domain the deployment does not serve", async () => {
    const response = await app().instance.request(
      "/deployments/dep-1/promote",
      {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({
          hostnames: ["app.denizlg24.com"],
          redirects: [
            { hostname: "www.clientsite.com", to: "unrelated.example" },
          ],
        }),
      },
    );
    expect(response.status).toBe(400);
  });
});

describe("POST /gc", () => {
  it("passes the keep set through and reports", async () => {
    const { instance, collected } = app();
    const keep = crypto.randomUUID();
    const response = await instance.request("/gc", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({
        keepDeploymentIds: [keep],
        keepImageTags: ["forge/app:abc1234-0000"],
      }),
    });

    expect(response.status).toBe(200);
    expect(collected[0]?.keepDeploymentIds).toEqual([keep]);
    expect(collected[0]?.logRetentionDays).toBe(30);
    expect((await response.json()).report.failures).toEqual([]);
  });
});

describe("POST /host/reboot", () => {
  it("passes the drain budget through and reports the request", async () => {
    const { instance, rebootRequests } = app();
    const response = await instance.request("/host/reboot", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ drainTimeoutMs: 60_000 }),
    });

    expect(response.status).toBe(200);
    expect(rebootRequests).toEqual([{ drainTimeoutMs: 60_000 }]);
    expect((await response.json()).requested).toBe(true);
  });

  it("answers 409 when the queue did not drain", async () => {
    const { instance } = app({
      rebootResult: {
        requested: false,
        drainedMs: 60_000,
        running: 2,
        error: "The deployment queue did not drain in time",
      },
    });
    const response = await instance.request("/host/reboot", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ drainTimeoutMs: 60_000 }),
    });

    expect(response.status).toBe(409);
    expect((await response.json()).running).toBe(2);
  });

  it("refuses a request without a drain budget", async () => {
    const { instance, rebootRequests } = app();
    const response = await instance.request("/host/reboot", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
    expect(rebootRequests).toEqual([]);
  });

  it("requires the agent token", async () => {
    const { instance, rebootRequests } = app();
    const response = await instance.request("/host/reboot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ drainTimeoutMs: 60_000 }),
    });

    expect(response.status).toBe(401);
    expect(rebootRequests).toEqual([]);
  });
});
