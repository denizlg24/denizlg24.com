import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import {
  renderMetrics,
  signInFailureMetricsMiddleware,
} from "./prometheus-metrics";

const METRIC = "auth_sign_in_failures_total";

function failureSamples(text: string): number[] {
  const values: number[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("#")) continue;
    const match = /^auth_sign_in_failures_total(?:\{[^}]*\})?\s+(\S+)/.exec(
      line,
    );
    if (match) values.push(Number(match[1]));
  }
  return values;
}

function failures(): number {
  return failureSamples(renderMetrics()).reduce((sum, value) => sum + value, 0);
}

/** One sign-in path that answers whatever status the query string asks for. */
function signInApp(path = "/api/auth/sign-in/email"): {
  app: Hono;
  attempt: (status: number) => Promise<Response>;
} {
  const app = new Hono();
  app.use(path, signInFailureMetricsMiddleware);
  app.post(path, (c) => {
    const status = Number(c.req.query("status"));
    if (status === 204) return new Response(null, { status });
    return Response.json({ status }, { status });
  });
  return {
    app,
    attempt: async (status) =>
      app.request(`${path}?status=${status}`, { method: "POST" }),
  };
}

describe("auth_sign_in_failures_total", () => {
  it("renders as 0 in a fresh process before any failure", async () => {
    const modulePath = new URL("./prometheus-metrics.ts", import.meta.url)
      .pathname;
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { renderMetrics } = await import(${JSON.stringify(modulePath)}); process.stdout.write(renderMetrics());`,
      ],
      { cwd: new URL("../..", import.meta.url).pathname, stdout: "pipe" },
    );
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);

    const values = failureSamples(text);
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((value) => value === 0)).toBe(true);
  });

  it("is declared as a Prometheus counter", () => {
    expect(renderMetrics()).toContain(`# TYPE ${METRIC} counter`);
  });

  it("counts a 401 answer from a sign-in path", async () => {
    const { attempt } = signInApp();
    const before = failures();
    expect((await attempt(401)).status).toBe(401);
    expect(failures() - before).toBe(1);
  });

  it("counts a 400 answer from a sign-in path", async () => {
    const { attempt } = signInApp();
    const before = failures();
    expect((await attempt(400)).status).toBe(400);
    expect(failures() - before).toBe(1);
  });

  it("counts every failure, one per response", async () => {
    const { attempt } = signInApp();
    const before = failures();
    for (const status of [401, 400, 401, 401, 400]) await attempt(status);
    expect(failures() - before).toBe(5);
  });

  it("does not count a rate-limited 429", async () => {
    const { attempt } = signInApp();
    const before = failures();
    expect((await attempt(429)).status).toBe(429);
    expect(failures() - before).toBe(0);
  });

  for (const status of [200, 204]) {
    it(`does not count a successful ${status}`, async () => {
      const { attempt } = signInApp();
      const before = failures();
      expect((await attempt(status)).status).toBe(status);
      expect(failures() - before).toBe(0);
    });
  }

  for (const status of [500, 502, 503]) {
    it(`does not count a server error ${status}`, async () => {
      const { attempt } = signInApp();
      const before = failures();
      expect((await attempt(status)).status).toBe(status);
      expect(failures() - before).toBe(0);
    });
  }

  for (const status of [402, 403, 404, 422]) {
    it(`does not count a ${status}, which is neither 400 nor 401`, async () => {
      const { attempt } = signInApp();
      const before = failures();
      expect((await attempt(status)).status).toBe(status);
      expect(failures() - before).toBe(0);
    });
  }

  it("does not count a handler that throws into a 500", async () => {
    const app = new Hono();
    app.use("/api/auth/sign-in/boom", signInFailureMetricsMiddleware);
    app.post("/api/auth/sign-in/boom", () => {
      throw new Error("kaboom");
    });
    const before = failures();
    const response = await app.request("/api/auth/sign-in/boom", {
      method: "POST",
    });
    expect(response.status).toBe(500);
    expect(failures() - before).toBe(0);
  });

  it("counts a 401 raised as an HTTPException", async () => {
    const app = new Hono();
    app.use("/api/auth/sign-in/thrown", signInFailureMetricsMiddleware);
    app.post("/api/auth/sign-in/thrown", () => {
      throw new HTTPException(401, { message: "bad credentials" });
    });
    const before = failures();
    const response = await app.request("/api/auth/sign-in/thrown", {
      method: "POST",
    });
    expect(response.status).toBe(401);
    expect(failures() - before).toBe(1);
  });

  it("adds failures from every path it is mounted on into the total", async () => {
    const email = signInApp("/api/auth/sign-in/email");
    const username = signInApp("/api/auth/sign-in/username");
    const before = failures();
    await email.attempt(401);
    await username.attempt(400);
    await username.attempt(401);
    expect(failures() - before).toBe(3);
  });

  it("does not count failures on a path it is not mounted on", async () => {
    const app = new Hono();
    app.use("/api/auth/sign-in/email", signInFailureMetricsMiddleware);
    app.post("/api/auth/sign-in/email", (c) => c.text("ok"));
    app.post("/api/auth/get-session", (c) => c.text("nope", 401));
    const before = failures();
    expect(
      (await app.request("/api/auth/get-session", { method: "POST" })).status,
    ).toBe(401);
    expect(failures() - before).toBe(0);
  });

  it("passes the response through unchanged", async () => {
    const app = new Hono();
    app.use("/api/auth/sign-in/email", signInFailureMetricsMiddleware);
    app.post("/api/auth/sign-in/email", (c) =>
      c.json({ code: "INVALID_EMAIL_OR_PASSWORD" }, 401, {
        "x-trace": "abc",
      }),
    );
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("x-trace")).toBe("abc");
    expect(await response.json()).toEqual({
      code: "INVALID_EMAIL_OR_PASSWORD",
    });
  });

  it("never goes down", async () => {
    const { attempt } = signInApp();
    const readings = [failures()];
    for (const status of [401, 200, 429, 400, 500]) {
      await attempt(status);
      readings.push(failures());
    }
    for (let index = 1; index < readings.length; index += 1) {
      expect(readings[index] ?? -1).toBeGreaterThanOrEqual(
        readings[index - 1] ?? Number.POSITIVE_INFINITY,
      );
    }
  });
});
