import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
} from "@repo/cloud-core";
import {
  type HostJob,
  hostJobSchema,
  hostJobsErrorSchema,
  type NotificationPayload,
  notificationPayloadSchema,
} from "@repo/schemas/cloud";
import type { ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import {
  HOST_JOBS_MOUNT_PATH,
  hostJobNotification,
  hostJobsHookRoutes,
  hostJobsRoutes,
} from "./routes";

const API = "https://api.denizlg24.com";
const CONSOLE = "https://forge.example.test";
const TOKEN = "host-jobs-daemon-token-0123456789abcdef";
const JOB_ID = "0123456789abcdef0123456789abcdef";
const START = Date.parse("2027-01-02T10:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function job(overrides: Partial<HostJob> = {}): HostJob {
  return {
    id: JOB_ID,
    workspaceId: "aznik-rtl",
    command: "make regression",
    label: null,
    status: "succeeded",
    position: null,
    waitingFor: null,
    cpus: 4,
    memoryGb: 8,
    weight: 100,
    timeoutMinutes: 1440,
    interactive: false,
    resume: false,
    attempts: 1,
    paused: false,
    progressRule: null,
    progress: null,
    usage: null,
    createdAt: new Date(START - MINUTE).toISOString(),
    startedAt: new Date(START).toISOString(),
    finishedAt: new Date(START + 30 * MINUTE).toISOString(),
    exitCode: 0,
    error: null,
    retryOf: null,
    ...overrides,
  };
}

const lasting = (ms: number, overrides: Partial<HostJob> = {}) =>
  job({ finishedAt: new Date(START + ms).toISOString(), ...overrides });

function notified(value: HostJob): NotificationPayload {
  const payload = hostJobNotification(value, CONSOLE);
  if (!payload) throw new Error("expected a notification");
  return payload;
}

test("the job fixture is a job", () => {
  expect(hostJobSchema.parse(job())).toEqual(job());
});

describe("hostJobNotification", () => {
  test("a job that succeeded is good news", () => {
    expect(notified(job())).toMatchObject({
      type: "host_job_finished",
      severity: "info",
      subjectKey: JOB_ID,
      url: `${CONSOLE}/jobs/${JOB_ID}`,
    });
  });

  test.each([
    ["failed", 2, "Exited with 2"],
    ["interrupted", null, "Forge restarted under it"],
  ] as const)("a job that %s is an error", (status, exitCode, error) => {
    const payload = notified(job({ status, exitCode, error }));
    expect(payload).toMatchObject({
      type: "host_job_failed",
      severity: "error",
      subjectKey: JOB_ID,
      url: `${CONSOLE}/jobs/${JOB_ID}`,
    });
    expect(payload.message).toContain(error);
  });

  test.each(["succeeded", "failed", "interrupted"] as const)(
    "a job that %s in under two minutes is not told",
    (status) => {
      for (const ms of [0, SECOND, 2 * MINUTE - 1])
        expect(
          hostJobNotification(lasting(ms, { status }), CONSOLE),
        ).toBeNull();
    },
  );

  test("two minutes are enough", () => {
    expect(hostJobNotification(lasting(2 * MINUTE), CONSOLE)).not.toBeNull();
  });

  test("time spent in the queue is not run time", () => {
    const queuedForHours = lasting(MINUTE, {
      createdAt: new Date(START - 300 * MINUTE).toISOString(),
    });
    expect(hostJobNotification(queuedForHours, CONSOLE)).toBeNull();
  });

  test.each(["failed", "interrupted"] as const)(
    "nothing for a job that %s before it started",
    (status) => {
      expect(
        hostJobNotification(job({ status, startedAt: null }), CONSOLE),
      ).toBeNull();
    },
  );

  test("nothing for a job that was cancelled", () => {
    expect(
      hostJobNotification(job({ status: "cancelled" }), CONSOLE),
    ).toBeNull();
  });

  test("the title uses the label", () => {
    const { title } = notified(job({ label: "Nightly regression" }));
    expect(title).toContain("Nightly regression");
    expect(title).not.toContain("make regression");
  });

  test("without a label the title uses the command's first line", () => {
    const { title } = notified(
      job({ command: "python train.py --layers 36\necho second-line" }),
    );
    expect(title).toContain("python train.py --layers 36");
    expect(title).not.toContain("second-line");
    expect(title).not.toMatch(/\n|null|undefined/);
  });

  test("a 20,000 character command keeps the start of its first line", () => {
    const command = `python sweep.py ${"x".repeat(20_000)}`.slice(0, 20_000);
    const { title } = notified(job({ command }));
    expect(title).toContain("python sweep.py");
  });

  const extremes: [string, Partial<HostJob>][] = [
    ["a success", {}],
    ["a command of 20,000 characters", { command: "x".repeat(20_000) }],
    [
      "a command of 20,000 characters in lines",
      { command: "make all\n".repeat(2_222) },
    ],
    ["a command of astral characters", { command: "\u{1F600}".repeat(10_000) }],
    ["the longest label", { label: "l".repeat(120) }],
    ["the longest workspace name", { workspaceId: "w".repeat(100) }],
    [
      "the longest workspace name, label and command",
      {
        workspaceId: "w".repeat(100),
        label: "l".repeat(120),
        command: "x".repeat(20_000),
      },
    ],
  ];
  const outcomes: [string, Partial<HostJob>][] = [
    ["succeeded", {}],
    ["failed without a reason", { status: "failed", error: null }],
    ["failed with an empty reason", { status: "failed", error: "" }],
    [
      "failed with a very long reason",
      { status: "failed", error: "e".repeat(50_000) },
    ],
    ["interrupted without a reason", { status: "interrupted", error: null }],
  ];
  test.each(
    extremes.flatMap(([what, a]) =>
      outcomes.map(([how, b]): [string, string, HostJob] => [
        what,
        how,
        job({ ...a, ...b }),
      ]),
    ),
  )("%s that %s fits the notification schema", (_what, _how, value) => {
    const payload = notified(value);
    expect(notificationPayloadSchema.parse(payload)).toEqual(payload);
    expect(`${payload.title} ${payload.message}`).not.toMatch(
      /\b(null|undefined|NaN)\b/,
    );
  });
});

function hooks(target: ServiceTarget | null) {
  const dispatched: NotificationPayload[] = [];
  const routes = hostJobsHookRoutes({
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
  const target = { url: "http://host-jobs.invalid", token: TOKEN };
  const event = (value: HostJob) => JSON.stringify({ job: value });

  test.each([
    ["succeeded", job()],
    ["failed", job({ status: "failed", exitCode: 1, error: "Exited with 1" })],
    ["was interrupted", job({ status: "interrupted", exitCode: null })],
  ])("a job that %s is told once", async (_name, value) => {
    const { dispatched, post } = hooks(target);
    const response = await post(event(value), `Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(dispatched).toEqual([notified(value)]);
  });

  test.each([
    ["a short job", lasting(MINUTE)],
    ["a cancelled job", job({ status: "cancelled" })],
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
    ["a job with a bad id", event(job({ id: "../x" }))],
  ])("%s is 400", async (_name, body) => {
    const { dispatched, post } = hooks(target);
    expect((await post(body, `Bearer ${TOKEN}`)).status).toBe(400);
    expect(dispatched).toEqual([]);
  });

  test.each([
    [
      "a queued job",
      job({
        status: "queued",
        position: 1,
        attempts: 0,
        startedAt: null,
        finishedAt: null,
        exitCode: null,
      }),
    ],
    [
      "a running job",
      job({ status: "running", finishedAt: null, exitCode: null }),
    ],
  ])("%s has not finished and is not told", async (_name, value) => {
    const { dispatched, post } = hooks(target);
    const response = await post(event(value), `Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ notified: false });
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
const daemon = Bun.serve({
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
      : Response.json({ from: "daemon" });
  },
});
afterAll(() => daemon.stop(true));
beforeEach(() => {
  seen.length = 0;
});
const daemonTarget: ServiceTarget = {
  url: `http://127.0.0.1:${daemon.port}`,
  token: TOKEN,
};

describe("hostJobsRoutes", () => {
  const mounted = (target: ServiceTarget | null) =>
    new Hono().route(HOST_JOBS_MOUNT_PATH, hostJobsRoutes({ target }));

  test("is mounted at /api/host-jobs", () => {
    expect(HOST_JOBS_MOUNT_PATH).toBe("/api/host-jobs");
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/jobs?status=failed&limit=5"],
    ["GET", `/jobs/${JOB_ID}/log?after=1024&wait=1`],
    ["GET", "/workspaces/aznik/text?path=rtl%2Ftop.v"],
    ["GET", "/workspaces/a%2Fb/files"],
    ["DELETE", `/jobs/${JOB_ID}`],
  ])("%s %s reaches the daemon under its own root", async (method, path) => {
    const response = await mounted(daemonTarget).request(
      `/api/host-jobs${path}`,
      { method },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: "daemon" });
    expect(seen.map((call) => [call.method, call.path])).toEqual([
      [method, path],
    ]);
  });

  test.each(["POST", "PUT", "PATCH"])("%s carries its body", async (method) => {
    await mounted(daemonTarget).request("/api/host-jobs/queue", {
      method,
      headers: { "content-type": "application/json" },
      body: '{"paused":true}',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe(method);
    expect(seen[0]?.body).toBe('{"paused":true}');
    expect(seen[0]?.headers.get("content-type")).toContain("application/json");
  });

  test("the daemon sees its own token and no cookie", async () => {
    await mounted(daemonTarget).request("/api/host-jobs/overview", {
      headers: { authorization: "Bearer user", cookie: "session=user" },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get("cookie")).toBeNull();
  });

  test("the daemon's refusal passes through", async () => {
    const response = await mounted(daemonTarget).request(
      "/api/host-jobs/jobs/missing",
    );
    expect(response.status).toBe(404);
    expect(hostJobsErrorSchema.parse(await response.json()).error.code).toBe(
      "NOT_FOUND",
    );
  });

  test("without a target it is 503", async () => {
    const response = await mounted(null).request("/api/host-jobs/overview");
    expect(response.status).toBe(503);
    expect(hostJobsErrorSchema.parse(await response.json()).error.code).toBe(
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
// no request below gets as far as a query.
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
      secret: "host-jobs-routes-better-auth-secret-of-32-characters",
      trustedOrigins: [],
    }),
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    hostJobs: {
      hooks: hostJobsHookRoutes({
        target: daemonTarget,
        consoleBaseUrl: CONSOLE,
        notifications: {
          async dispatch(payload) {
            dispatched.push(payload);
            return { suppressed: false, deliveries: [] };
          },
        },
      }),
      relay: hostJobsRoutes({ target: daemonTarget }),
    },
  });
  afterAll(async () => {
    await db.$client.end({ timeout: 1 });
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/jobs"],
    ["POST", "/jobs"],
    ["POST", `/jobs/${JOB_ID}/input`],
    ["PUT", "/workspaces/aznik/file?path=run.sh"],
    ["DELETE", `/jobs/${JOB_ID}`],
    ["GET", "/hooks/finished"],
    ["POST", "/hooks/other"],
  ])("%s %s is refused before the daemon hears of it", async (method, path) => {
    const response = await app.request(`${API}/api/host-jobs${path}`, {
      method,
    });
    expect([401, 403, 404]).toContain(response.status);
    if (!path.startsWith("/hooks")) expect(response.status).toBe(401);
    expect(seen).toEqual([]);
  });

  test("the finished hook asks for the daemon's token and no session", async () => {
    const post = (headers: Record<string, string>) =>
      app.request(`${API}/api/host-jobs/hooks/finished`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ job: job() }),
      });
    expect((await post({ authorization: `Bearer ${TOKEN}` })).status).toBe(200);
    expect(dispatched.map((payload) => payload.subjectKey)).toEqual([JOB_ID]);
    expect(seen).toEqual([]);

    expect((await post({})).status).toBe(401);
    expect(dispatched).toHaveLength(1);
  });
});
