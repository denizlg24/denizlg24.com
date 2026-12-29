import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
} from "@repo/cloud-core";
import {
  type NotificationPayload,
  notificationPayloadSchema,
  type VivadoJob,
  type VivadoMetrics,
  type VivadoTiming,
  vivadoErrorSchema,
  vivadoJobSchema,
} from "@repo/schemas/cloud";
import type { ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import {
  VIVADO_MOUNT_PATH,
  vivadoHookRoutes,
  vivadoJobNotification,
  vivadoRoutes,
} from "./routes";

const API = "https://api.denizlg24.com";
const CONSOLE = "https://forge.example.test";
const TOKEN = "vivado-agent-token-0123456789abcdef";
const JOB_ID = "0123456789abcdef0123456789abcdef";
const START = Date.parse("2026-12-29T10:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function timing(wnsNs: number | null): VivadoTiming {
  return {
    wnsNs,
    tnsNs: 0,
    setupFailing: 0,
    whsNs: 0.05,
    thsNs: 0,
    holdFailing: 0,
    wpwsNs: null,
    clocks: [],
  };
}

function metrics(wnsNs: number | null): VivadoMetrics {
  return {
    from: "route",
    timing: timing(wnsNs),
    utilization: [],
    power: null,
    drc: null,
    methodology: null,
    lint: null,
    unroutedNets: null,
  };
}

function job(overrides: Partial<VivadoJob> = {}): VivadoJob {
  return {
    id: JOB_ID,
    projectId: "blinky-soc",
    flow: "synth",
    label: null,
    origin: "dashboard",
    command: "synth top xc7a100tcsg324-1",
    design: null,
    git: null,
    status: "succeeded",
    position: null,
    createdAt: new Date(START - MINUTE).toISOString(),
    startedAt: new Date(START).toISOString(),
    finishedAt: new Date(START + 30 * MINUTE).toISOString(),
    timeoutMinutes: 360,
    exitCode: 0,
    error: null,
    stages: [],
    messages: { error: 0, critical: 0, warning: 0, info: 0 },
    metrics: null,
    retryOf: null,
    ...overrides,
  };
}

const lasting = (ms: number, overrides: Partial<VivadoJob> = {}) =>
  job({ finishedAt: new Date(START + ms).toISOString(), ...overrides });

function notified(value: VivadoJob): NotificationPayload {
  const payload = vivadoJobNotification(value, CONSOLE);
  if (!payload) throw new Error("expected a notification");
  return payload;
}

test("the job fixture is a job", () => {
  expect(vivadoJobSchema.parse(job())).toEqual(job());
});

describe("vivadoJobNotification", () => {
  test("a job that succeeded is good news", () => {
    expect(notified(job())).toMatchObject({
      type: "synthesis_finished",
      severity: "info",
      subjectKey: JOB_ID,
      url: `${CONSOLE}/vivado/jobs/${JOB_ID}`,
    });
  });

  test("a job that failed is an error", () => {
    const payload = notified(
      job({ status: "failed", exitCode: 1, error: "place_design failed" }),
    );
    expect(payload).toMatchObject({
      type: "synthesis_failed",
      severity: "error",
      subjectKey: JOB_ID,
      url: `${CONSOLE}/vivado/jobs/${JOB_ID}`,
    });
    expect(payload.message).toContain("place_design failed");
  });

  test.each([
    ["no run time at all", 0],
    ["one second", SECOND],
    ["a millisecond under two minutes", 2 * MINUTE - 1],
  ])("nothing after %s", (_name, ms) => {
    expect(vivadoJobNotification(lasting(ms), CONSOLE)).toBeNull();
    expect(
      vivadoJobNotification(lasting(ms, { status: "failed" }), CONSOLE),
    ).toBeNull();
  });

  test("two minutes are enough", () => {
    expect(vivadoJobNotification(lasting(2 * MINUTE), CONSOLE)).not.toBeNull();
  });

  test("time spent in the queue is not run time", () => {
    const queuedForHours = lasting(MINUTE, {
      createdAt: new Date(START - 300 * MINUTE).toISOString(),
    });
    expect(vivadoJobNotification(queuedForHours, CONSOLE)).toBeNull();
  });

  test("nothing for a job that never started", () => {
    expect(
      vivadoJobNotification(
        job({ status: "failed", startedAt: null }),
        CONSOLE,
      ),
    ).toBeNull();
  });

  test.each(["cancelled", "interrupted"] as const)(
    "nothing for a job that was %s",
    (status) => {
      expect(vivadoJobNotification(job({ status }), CONSOLE)).toBeNull();
    },
  );

  test.each([
    ["lint", /lint/i],
    ["sim", /sim/i],
    ["synth", /synth/i],
    ["impl", /impl/i],
    ["bitstream", /bitstream/i],
    ["script", /script/i],
  ] as const)("the title names the project and the %s flow", (flow, name) => {
    const { title } = notified(job({ flow }));
    expect(title).toContain("blinky-soc");
    expect(title).toMatch(name);
  });

  test("a job without a project is Vivado's", () => {
    const { title } = notified(job({ projectId: null }));
    expect(title).toContain("Vivado");
    expect(title).not.toContain("null");
  });

  test.each([
    [0.2144, /WNS 0\.214 ns/],
    [0, /WNS 0\.000 ns/],
    [12.5, /WNS 12\.500 ns/],
    [-1.0326, /WNS [-−]1\.033 ns/],
  ])("a worst slack of %d is in the message", (wnsNs, expected) => {
    expect(notified(job({ metrics: metrics(wnsNs) })).message).toMatch(
      expected,
    );
  });

  test("a failure with timing tells both", () => {
    const { message } = notified(
      job({
        status: "failed",
        error: "Timing constraints are not met",
        metrics: metrics(-0.5),
      }),
    );
    expect(message).toContain("Timing constraints are not met");
    expect(message).toMatch(/WNS [-−]0\.500 ns/);
  });

  test.each([
    ["no metrics", null],
    ["no timing", { ...metrics(1), timing: null }],
    ["no constrained path", metrics(null)],
  ])("%s, no WNS", (_name, value) => {
    const { message } = notified(job({ metrics: value }));
    expect(message).not.toContain("WNS");
    expect(message).not.toMatch(/null|NaN|undefined/);
  });

  test.each([
    ["a success", job()],
    ["a success with timing", job({ metrics: metrics(0.1) })],
    ["a failure without a reason", job({ status: "failed", error: null })],
    ["a failure with an empty reason", job({ status: "failed", error: "" })],
    [
      "a failure with a very long reason",
      job({ status: "failed", error: "x".repeat(50_000) }),
    ],
    [
      "a failure with timing and a reason at the message limit",
      job({
        status: "failed",
        error: "x".repeat(4_000),
        metrics: metrics(-1.5),
      }),
    ],
    [
      "the longest project name and label",
      job({ projectId: "p".repeat(100), label: "l".repeat(120) }),
    ],
  ])("%s fits the notification schema", (_name, value) => {
    const payload = notified(value);
    expect(notificationPayloadSchema.parse(payload)).toEqual(payload);
  });
});

function hooks(target: ServiceTarget | null) {
  const dispatched: NotificationPayload[] = [];
  const routes = vivadoHookRoutes({
    target,
    consoleBaseUrl: CONSOLE,
    notifications: {
      async dispatch(payload) {
        dispatched.push(payload);
        return { suppressed: false, deliveries: [] };
      },
    },
  });
  const post = (body: string, authorization?: string) =>
    routes.request("/finished", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization === undefined ? {} : { authorization }),
      },
      body,
    });
  return { dispatched, post };
}

describe("POST /finished", () => {
  const target = { url: "http://vivado.invalid", token: TOKEN };
  const event = (value: VivadoJob) => JSON.stringify({ job: value });

  test("a finished job is told once", async () => {
    const { dispatched, post } = hooks(target);
    const response = await post(event(job()), `Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(dispatched).toEqual([notified(job())]);
  });

  test.each([
    ["a short job", lasting(MINUTE)],
    ["a cancelled job", job({ status: "cancelled" })],
    ["an interrupted job", job({ status: "interrupted" })],
    ["a job that never started", job({ status: "failed", startedAt: null })],
  ])("%s is accepted and not told", async (_name, value) => {
    const { dispatched, post } = hooks(target);
    const response = await post(event(value), `Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(dispatched).toEqual([]);
  });

  test.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["an empty token", "Bearer "],
    ["another token of the same length", `Bearer ${"x".repeat(TOKEN.length)}`],
    ["the start of the token", `Bearer ${TOKEN.slice(0, -1)}`],
    ["the token and more", `Bearer ${TOKEN}x`],
    ["the token in upper case", `Bearer ${TOKEN.toUpperCase()}`],
    ["another scheme", `Basic ${TOKEN}`],
  ])("%s is 401", async (_name, authorization) => {
    const { dispatched, post } = hooks(target);
    expect((await post(event(job()), authorization)).status).toBe(401);
    expect(dispatched).toEqual([]);
  });

  test("a wrong token is 401 before the body is judged", async () => {
    const { post } = hooks(target);
    expect((await post("not json", "Bearer wrong")).status).toBe(401);
  });

  test.each([undefined, "", "Bearer ", "Bearer null", `Bearer ${TOKEN}`])(
    "without a target %p is 401",
    async (authorization) => {
      const { dispatched, post } = hooks(null);
      expect((await post(event(job()), authorization)).status).toBe(401);
      expect(dispatched).toEqual([]);
    },
  );

  test.each([
    ["nothing", ""],
    ["not JSON", "{"],
    ["null", "null"],
    ["an array", "[]"],
    ["an empty object", "{}"],
    ["a null job", '{"job":null}'],
    ["a bare job", JSON.stringify(job())],
    ["a job without a status", JSON.stringify({ job: { id: JOB_ID } })],
    ["a job with a bad id", JSON.stringify({ job: job({ id: "../x" }) })],
  ])("%s is 400", async (_name, body) => {
    const { dispatched, post } = hooks(target);
    expect((await post(body, `Bearer ${TOKEN}`)).status).toBe(400);
    expect(dispatched).toEqual([]);
  });
});

interface Seen {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

const seen: Seen[] = [];
const agent = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    seen.push({
      method: request.method,
      path: pathname + search,
      headers: request.headers,
      body: await request.text(),
    });
    return pathname.endsWith("/missing")
      ? Response.json(
          { error: { code: "NOT_FOUND", message: "no such job" } },
          { status: 404 },
        )
      : Response.json({ from: "agent" });
  },
});
afterAll(() => agent.stop(true));
beforeEach(() => {
  seen.length = 0;
});
const agentTarget: ServiceTarget = {
  url: `http://127.0.0.1:${agent.port}`,
  token: TOKEN,
};

describe("vivadoRoutes", () => {
  const mounted = (target: ServiceTarget | null) =>
    new Hono().route(VIVADO_MOUNT_PATH, vivadoRoutes({ target }));

  test("is mounted at /api/vivado", () => {
    expect(VIVADO_MOUNT_PATH).toBe("/api/vivado");
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/jobs?project=blinky&limit=5"],
    ["GET", `/jobs/${JOB_ID}/log?after=1024`],
    ["GET", "/projects/blinky/file?path=rtl%2Ftop.v"],
    ["GET", "/projects/a%2Fb"],
    ["DELETE", `/jobs/${JOB_ID}`],
  ])("%s %s reaches the agent under its own root", async (method, path) => {
    const response = await mounted(agentTarget).request(`/api/vivado${path}`, {
      method,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: "agent" });
    expect(seen.map((call) => [call.method, call.path])).toEqual([
      [method, path],
    ]);
  });

  test.each(["POST", "PUT", "PATCH"])("%s carries its body", async (method) => {
    await mounted(agentTarget).request("/api/vivado/queue", {
      method,
      headers: { "content-type": "application/json" },
      body: '{"paused":true}',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe(method);
    expect(seen[0]?.body).toBe('{"paused":true}');
    expect(seen[0]?.headers.get("content-type")).toContain("application/json");
  });

  test("the agent sees its own token and no cookie", async () => {
    await mounted(agentTarget).request("/api/vivado/overview", {
      headers: { authorization: "Bearer user", cookie: "session=user" },
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get("cookie")).toBeNull();
  });

  test("the agent's refusal passes through", async () => {
    const response = await mounted(agentTarget).request(
      "/api/vivado/jobs/missing",
    );
    expect(response.status).toBe(404);
    expect(vivadoErrorSchema.parse(await response.json()).error.code).toBe(
      "NOT_FOUND",
    );
  });

  test("without a target it is 503", async () => {
    const response = await mounted(null).request("/api/vivado/overview");
    expect(response.status).toBe(503);
    expect(vivadoErrorSchema.parse(await response.json()).error.code).toBe(
      "NOT_CONFIGURED",
    );
  });
});

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

// No database answers here: Better Auth logs that it could not seed itself, and
// no request below gets as far as a query. Who may pass is in
// routes.integration.test.ts.
describe("in the app, without a session", () => {
  const db = createDb("postgresql://unset:unset@127.0.0.1:1/unset_test", {
    max: 1,
  });
  const dispatched: NotificationPayload[] = [];
  const app = createCloudApiApp({
    auth: createCloudAuth({
      baseURL: API,
      cookieDomain: ".denizlg24.com",
      db,
      secret: "vivado-routes-better-auth-secret-at-least-32-characters",
      trustedOrigins: [],
    }),
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    vivado: {
      hooks: vivadoHookRoutes({
        target: agentTarget,
        consoleBaseUrl: CONSOLE,
        notifications: {
          async dispatch(payload) {
            dispatched.push(payload);
            return { suppressed: false, deliveries: [] };
          },
        },
      }),
      relay: vivadoRoutes({ target: agentTarget }),
    },
  });
  afterAll(async () => {
    await db.$client.end({ timeout: 1 });
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/jobs"],
    ["POST", "/jobs"],
    ["PUT", "/projects/blinky/file?path=top.v"],
    ["DELETE", `/jobs/${JOB_ID}`],
    ["GET", "/hooks/finished"],
    ["POST", "/hooks/other"],
  ])("%s %s is refused before the agent hears of it", async (method, path) => {
    const response = await app.request(`${API}/api/vivado${path}`, { method });
    expect([401, 403, 404]).toContain(response.status);
    if (!path.startsWith("/hooks")) expect(response.status).toBe(401);
    expect(seen).toEqual([]);
  });

  test("the finished hook asks for the agent's token and no session", async () => {
    const authorization = `Bearer ${TOKEN}`;
    const hook = await app.request(`${API}/api/vivado/hooks/finished`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ job: job() }),
    });
    expect(hook.status).toBe(200);
    expect(dispatched.map((payload) => payload.subjectKey)).toEqual([JOB_ID]);
    expect(seen).toEqual([]);

    const wrong = await app.request(`${API}/api/vivado/hooks/finished`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: job() }),
    });
    expect(wrong.status).toBe(401);
    expect(dispatched).toHaveLength(1);
  });
});
