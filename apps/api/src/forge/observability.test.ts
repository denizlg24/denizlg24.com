import { describe, expect, test } from "bun:test";
import type { AuthVariables } from "@repo/cloud-core";
import type { SafeUserRecord } from "@repo/cloud-core/services";
import {
  observabilityAlertsResultSchema,
  observabilityInstantResultSchema,
  observabilityLogsResultSchema,
  observabilityNamesResultSchema,
  observabilityRangeResultSchema,
  observabilityRulesResultSchema,
  observabilitySeriesListResultSchema,
  observabilitySilenceSchema,
  observabilitySilencesResultSchema,
  observabilityTargetsResultSchema,
} from "@repo/schemas/cloud";
import { Hono } from "hono";
import { z } from "zod";

import {
  type ObservabilityFetch,
  type ObservabilityRoutesOptions,
  observabilityRoutes,
} from "./observability";

const PROMETHEUS = "http://prometheus.test:9090";
const LOKI = "http://loki.test:3100";
const ALERTMANAGER = "http://alertmanager.test:9093";
const MIB = 1024 * 1024;

const owner: SafeUserRecord = {
  id: "6a2150ee-03ea-4b5a-a67b-102788069cb4",
  username: "deniz",
  email: null,
  role: "superuser",
  status: "active",
  totpEnabled: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

interface UpstreamCall {
  url: URL;
  method: string;
  body: string | null;
  /** URL search params merged with a form-encoded body. */
  params: URLSearchParams;
  signal: AbortSignal | undefined;
}

type Upstream = (call: UpstreamCall) => Response | Promise<Response>;

function harness(
  upstream: Upstream,
  overrides: Partial<Omit<ObservabilityRoutesOptions, "fetch">> = {},
) {
  const calls: UpstreamCall[] = [];
  const fakeFetch: ObservabilityFetch = async (input, init) => {
    const url = new URL(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      init?.body === undefined || init.body === null
        ? null
        : await new Response(init.body).text();
    const params = new URLSearchParams(url.search);
    const contentType = new Headers(init?.headers).get("content-type") ?? "";
    if (
      body !== null &&
      (contentType.includes("application/x-www-form-urlencoded") ||
        init?.body instanceof URLSearchParams)
    ) {
      for (const [key, value] of new URLSearchParams(body)) {
        params.append(key, value);
      }
    }
    const signal = init?.signal ?? undefined;
    const call: UpstreamCall = { url, method, body, params, signal };
    calls.push(call);
    return upstream(call);
  };
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use("*", async (context, next) => {
    context.set("user", owner);
    context.set("sessionId", "session-1");
    context.set("machineClientId", undefined);
    context.set("project", undefined);
    context.set("scopes", undefined);
    await next();
  });
  app.route(
    "/observability",
    observabilityRoutes({
      prometheusUrl: PROMETHEUS,
      lokiUrl: LOKI,
      alertmanagerUrl: ALERTMANAGER,
      ...overrides,
      fetch: fakeFetch,
    }),
  );
  return {
    calls,
    request: async (path: string, init?: RequestInit) =>
      app.request(`/observability${path}`, init),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function promSuccess(data: unknown, warnings?: string[]): Response {
  return json(
    warnings
      ? { status: "success", data, warnings }
      : { status: "success", data },
  );
}

function promError(status: number, errorType: string, error: string) {
  return json({ status: "error", errorType, error }, status);
}

/** A Prometheus endpoint honouring `limit` the way Prometheus does. */
function promLimited<T>(items: T[], call: UpstreamCall): Response {
  const limitParam = call.params.get("limit");
  const limit = limitParam === null ? 0 : Number(limitParam);
  if (limit > 0 && items.length > limit) {
    return promSuccess(items.slice(0, limit), [
      "results truncated due to limit",
    ]);
  }
  return promSuccess(items);
}

const errorEnvelope = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

async function dataOf<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json();
  return schema.parse(z.object({ data: z.unknown() }).parse(body).data);
}

async function errorOf(response: Response) {
  const body: unknown = await response.json();
  return errorEnvelope.parse(body).error;
}

/** Epoch ms from an upstream time param: unix ns, unix seconds or RFC 3339. */
function upstreamMs(value: string | null): number {
  if (value === null) throw new Error("time param missing upstream");
  if (/^\d{16,}$/.test(value)) return Number(BigInt(value) / 1_000_000n);
  if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * 1_000);
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error(`unreadable time ${value}`);
  return parsed;
}

const neverCalled: Upstream = () => {
  throw new Error("upstream must not be called");
};

describe("unconfigured upstreams", () => {
  const cases: Array<{
    method: string;
    path: string;
    env: "PROMETHEUS_URL" | "LOKI_URL" | "ALERTMANAGER_URL";
    body?: string;
  }> = [
    { method: "GET", path: "/query", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/query_range", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/labels", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/label/job/values", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/series", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/rules", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/targets", env: "PROMETHEUS_URL" },
    { method: "GET", path: "/logs", env: "LOKI_URL" },
    { method: "GET", path: "/logs/labels", env: "LOKI_URL" },
    { method: "GET", path: "/logs/label/app/values", env: "LOKI_URL" },
    { method: "GET", path: "/alerts", env: "ALERTMANAGER_URL" },
    { method: "GET", path: "/silences", env: "ALERTMANAGER_URL" },
    { method: "POST", path: "/silences", env: "ALERTMANAGER_URL", body: "{}" },
    {
      method: "DELETE",
      path: "/silences/not-a-uuid",
      env: "ALERTMANAGER_URL",
    },
  ];

  for (const { method, path, env, body } of cases) {
    test(`${method} ${path} answers 503 naming ${env} before validating input`, async () => {
      const overrides: Partial<Omit<ObservabilityRoutesOptions, "fetch">> =
        env === "PROMETHEUS_URL"
          ? { prometheusUrl: undefined }
          : env === "LOKI_URL"
            ? { lokiUrl: undefined }
            : { alertmanagerUrl: undefined };
      const { request, calls } = harness(neverCalled, overrides);
      const response = await request(path, {
        method,
        ...(body === undefined
          ? {}
          : { body, headers: { "content-type": "application/json" } }),
      });
      expect(response.status).toBe(503);
      expect(await errorOf(response)).toEqual({
        code: "OBSERVABILITY_NOT_CONFIGURED",
        message: `${env} is not set`,
      });
      expect(calls).toHaveLength(0);
    });
  }
});

describe("GET /query", () => {
  test("returns vector samples with epoch-ms timestamps and numeric values", async () => {
    const { request, calls } = harness(() =>
      promSuccess({
        resultType: "vector",
        result: [
          {
            metric: { __name__: "up", job: "api" },
            value: [1700000000.5, "1.25"],
          },
          {
            metric: { __name__: "up", job: "web" },
            value: [1700000000.5, "0"],
          },
        ],
      }),
    );
    const response = await request("/query?query=up");
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityInstantResultSchema)).toEqual({
      samples: [
        {
          metric: { __name__: "up", job: "api" },
          value: 1.25,
          ts: 1_700_000_000_500,
        },
        {
          metric: { __name__: "up", job: "web" },
          value: 0,
          ts: 1_700_000_000_500,
        },
      ],
      warnings: [],
      truncated: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.origin).toBe(PROMETHEUS);
    expect(calls[0]?.url.pathname).toBe("/api/v1/query");
    expect(calls[0]?.params.get("query")).toBe("up");
  });

  test("drops NaN, +Inf and -Inf samples", async () => {
    const { request } = harness(() =>
      promSuccess({
        resultType: "vector",
        result: [
          { metric: { s: "a" }, value: [1700000000, "NaN"] },
          { metric: { s: "b" }, value: [1700000000, "+Inf"] },
          { metric: { s: "c" }, value: [1700000000, "-Inf"] },
          { metric: { s: "d" }, value: [1700000000, "2"] },
        ],
      }),
    );
    const data = await dataOf(
      await request("/query?query=x"),
      observabilityInstantResultSchema,
    );
    expect(data.samples).toEqual([
      { metric: { s: "d" }, value: 2, ts: 1_700_000_000_000 },
    ]);
  });

  test("answers a matrix result with the last sample of each series", async () => {
    const { request } = harness(() =>
      promSuccess({
        resultType: "matrix",
        result: [
          {
            metric: { s: "a" },
            values: [
              [1700000000, "1"],
              [1700000015, "2"],
              [1700000030, "3"],
            ],
          },
          { metric: { s: "b" }, values: [[1700000010, "7"]] },
        ],
      }),
    );
    const data = await dataOf(
      await request("/query?query=x%5B1m%5D"),
      observabilityInstantResultSchema,
    );
    expect(data.samples).toEqual([
      { metric: { s: "a" }, value: 3, ts: 1_700_000_030_000 },
      { metric: { s: "b" }, value: 7, ts: 1_700_000_010_000 },
    ]);
  });

  test("passes Prometheus warnings through", async () => {
    const { request } = harness(() =>
      promSuccess({ resultType: "vector", result: [] }, [
        "PromQL info: metric might not be a counter",
      ]),
    );
    const data = await dataOf(
      await request("/query?query=rate(x%5B5m%5D)"),
      observabilityInstantResultSchema,
    );
    expect(data.warnings).toEqual([
      "PromQL info: metric might not be a counter",
    ]);
  });

  test("forwards a unix-seconds time upstream", async () => {
    const { request, calls } = harness(() =>
      promSuccess({ resultType: "vector", result: [] }),
    );
    expect((await request("/query?query=up&time=1700000000")).status).toBe(200);
    expect(upstreamMs(calls[0]?.params.get("time") ?? null)).toBe(
      1_700_000_000_000,
    );
  });

  test("accepts an ISO 8601 time and forwards the same instant", async () => {
    const { request, calls } = harness(() =>
      promSuccess({ resultType: "vector", result: [] }),
    );
    const response = await request(
      `/query?query=up&time=${encodeURIComponent("2023-11-14T22:13:20Z")}`,
    );
    expect(response.status).toBe(200);
    expect(upstreamMs(calls[0]?.params.get("time") ?? null)).toBe(
      1_700_000_000_000,
    );
  });

  test("rejects a garbage time without calling Prometheus", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request("/query?query=up&time=yesterday");
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test("requires a query", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request("/query");
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test("rejects a blank query", async () => {
    const { request, calls } = harness(neverCalled);
    expect((await request("/query?query=%20%20")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("accepts a query of exactly 8192 characters", async () => {
    const { request, calls } = harness(() =>
      promSuccess({ resultType: "vector", result: [] }),
    );
    const query = "a".repeat(8_192);
    expect((await request(`/query?query=${query}`)).status).toBe(200);
    expect(calls[0]?.params.get("query")).toBe(query);
  });

  test("rejects a query of 8193 characters", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request(`/query?query=${"a".repeat(8_193)}`);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });
});

describe("GET /query_range", () => {
  function matrix(count: number, values: Array<[number, string]>) {
    return promSuccess({
      resultType: "matrix",
      result: Array.from({ length: count }, (_, index) => ({
        metric: { series: String(index) },
        values,
      })),
    });
  }

  test("returns series with epoch-ms points and forwards the range", async () => {
    const { request, calls } = harness(() =>
      promSuccess({
        resultType: "matrix",
        result: [
          {
            metric: { job: "api" },
            values: [
              [1700000000, "1"],
              [1700000015, "1.5"],
            ],
          },
        ],
      }),
    );
    const response = await request(
      "/query_range?query=up&start=1700000000&end=1700000060&step=15",
    );
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityRangeResultSchema)).toEqual({
      series: [
        {
          metric: { job: "api" },
          points: [
            { ts: 1_700_000_000_000, value: 1 },
            { ts: 1_700_000_015_000, value: 1.5 },
          ],
        },
      ],
      warnings: [],
      truncated: false,
    });
    const call = calls[0];
    expect(call?.url.pathname).toBe("/api/v1/query_range");
    expect(call?.params.get("query")).toBe("up");
    expect(upstreamMs(call?.params.get("start") ?? null)).toBe(
      1_700_000_000_000,
    );
    expect(upstreamMs(call?.params.get("end") ?? null)).toBe(1_700_000_060_000);
  });

  test("forwards a duration step as the same number of seconds", async () => {
    const { request, calls } = harness(() => matrix(0, []));
    const response = await request(
      "/query_range?query=up&start=1700000000&end=1700003600&step=5m",
    );
    expect(response.status).toBe(200);
    const step = calls[0]?.params.get("step") ?? "";
    expect(step === "5m" || step === "300" || step === "300s").toBe(true);
  });

  test("accepts ISO 8601 bounds", async () => {
    const { request, calls } = harness(() => matrix(0, []));
    const response = await request(
      `/query_range?query=up&start=${encodeURIComponent("2023-11-14T22:13:20Z")}&end=${encodeURIComponent("2023-11-14T23:13:20Z")}&step=30s`,
    );
    expect(response.status).toBe(200);
    expect(upstreamMs(calls[0]?.params.get("start") ?? null)).toBe(
      1_700_000_000_000,
    );
    expect(upstreamMs(calls[0]?.params.get("end") ?? null)).toBe(
      1_700_003_600_000,
    );
  });

  test("drops non-finite points", async () => {
    const { request } = harness(() =>
      promSuccess({
        resultType: "matrix",
        result: [
          {
            metric: { s: "a" },
            values: [
              [1700000000, "1"],
              [1700000015, "NaN"],
              [1700000030, "+Inf"],
              [1700000045, "-Inf"],
              [1700000060, "4"],
            ],
          },
        ],
      }),
    );
    const data = await dataOf(
      await request(
        "/query_range?query=x&start=1700000000&end=1700000060&step=15",
      ),
      observabilityRangeResultSchema,
    );
    expect(data.series[0]?.points).toEqual([
      { ts: 1_700_000_000_000, value: 1 },
      { ts: 1_700_000_060_000, value: 4 },
    ]);
  });

  test("caps the result at 200 series and marks it truncated", async () => {
    const { request } = harness(() => matrix(201, [[1700000000, "1"]]));
    const data = await dataOf(
      await request(
        "/query_range?query=x&start=1700000000&end=1700000060&step=15",
      ),
      observabilityRangeResultSchema,
    );
    expect(data.series).toHaveLength(200);
    expect(data.series[0]?.metric).toEqual({ series: "0" });
    expect(data.series[199]?.metric).toEqual({ series: "199" });
    expect(data.truncated).toBe(true);
  });

  test("returns exactly 200 series untruncated", async () => {
    const { request } = harness(() => matrix(200, [[1700000000, "1"]]));
    const data = await dataOf(
      await request(
        "/query_range?query=x&start=1700000000&end=1700000060&step=15",
      ),
      observabilityRangeResultSchema,
    );
    expect(data.series).toHaveLength(200);
    expect(data.truncated).toBe(false);
  });

  test("accepts a step exactly at range/1000", async () => {
    const { request } = harness(() => matrix(0, []));
    const response = await request(
      "/query_range?query=up&start=0&end=100000&step=100",
    );
    expect(response.status).toBe(200);
  });

  test("rejects a step below range/1000 and states the minimum", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request(
      "/query_range?query=up&start=0&end=100000&step=99",
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.message).toContain("100");
    expect(calls).toHaveLength(0);
  });

  test("rejects an end equal to start", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request(
      "/query_range?query=up&start=1700000000&end=1700000000&step=15",
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test("rejects an end before start", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request(
      "/query_range?query=up&start=1700000060&end=1700000000&step=15",
    );
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test.each([
    ["query", "start=1700000000&end=1700000060&step=15"],
    ["start", "query=up&end=1700000060&step=15"],
    ["end", "query=up&start=1700000000&step=15"],
    ["step", "query=up&start=1700000000&end=1700000060"],
  ])("requires %s", async (_missing, search) => {
    const { request, calls } = harness(neverCalled);
    const response = await request(`/query_range?${search}`);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test.each(["0", "abc", "-15"])("rejects step %p", async (step) => {
    const { request, calls } = harness(neverCalled);
    const response = await request(
      `/query_range?query=up&start=1700000000&end=1700000060&step=${step}`,
    );
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /labels", () => {
  test("returns label names and passes limit upstream", async () => {
    const { request, calls } = harness((call) =>
      promLimited(["__name__", "instance", "job"], call),
    );
    const response = await request("/labels");
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityNamesResultSchema)).toEqual({
      names: ["__name__", "instance", "job"],
      truncated: false,
    });
    expect(calls[0]?.url.pathname).toBe("/api/v1/labels");
    const limit = Number(calls[0]?.params.get("limit"));
    expect(Number.isInteger(limit)).toBe(true);
    expect(limit).toBeGreaterThanOrEqual(1_000);
  });

  test("forwards every match[] selector", async () => {
    const { request, calls } = harness((call) => promLimited([], call));
    const response = await request(
      `/labels?${encodeURIComponent("match[]")}=up&${encodeURIComponent("match[]")}=${encodeURIComponent('node_load1{job="node"}')}`,
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.params.getAll("match[]")).toEqual([
      "up",
      'node_load1{job="node"}',
    ]);
  });

  test("accepts match as an alias of match[]", async () => {
    const { request, calls } = harness((call) => promLimited([], call));
    expect((await request("/labels?match=up")).status).toBe(200);
    expect(calls[0]?.params.getAll("match[]")).toEqual(["up"]);
  });

  test("forwards start and end", async () => {
    const { request, calls } = harness((call) => promLimited([], call));
    const response = await request(
      `/labels?start=1700000000&end=${encodeURIComponent("2023-11-14T23:13:20Z")}`,
    );
    expect(response.status).toBe(200);
    expect(upstreamMs(calls[0]?.params.get("start") ?? null)).toBe(
      1_700_000_000_000,
    );
    expect(upstreamMs(calls[0]?.params.get("end") ?? null)).toBe(
      1_700_003_600_000,
    );
  });

  test("caps names at 1000 and marks the result truncated", async () => {
    const all = Array.from({ length: 1_500 }, (_, index) => `label_${index}`);
    const { request } = harness((call) => promLimited(all, call));
    const data = await dataOf(
      await request("/labels"),
      observabilityNamesResultSchema,
    );
    expect(data.names).toEqual(all.slice(0, 1_000));
    expect(data.truncated).toBe(true);
  });

  test("returns exactly 1000 names untruncated", async () => {
    const all = Array.from({ length: 1_000 }, (_, index) => `label_${index}`);
    const { request } = harness((call) => promLimited(all, call));
    const data = await dataOf(
      await request("/labels"),
      observabilityNamesResultSchema,
    );
    expect(data.names).toHaveLength(1_000);
    expect(data.truncated).toBe(false);
  });

  test("rejects more than 20 matchers", async () => {
    const { request, calls } = harness(neverCalled);
    const search = Array.from({ length: 21 }, () => "match[]=up").join("&");
    expect((await request(`/labels?${search}`)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /label/:name/values", () => {
  test("returns the label's values from Prometheus", async () => {
    const { request, calls } = harness((call) =>
      promLimited(["api", "web"], call),
    );
    const response = await request("/label/job/values?match=up");
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityNamesResultSchema)).toEqual({
      names: ["api", "web"],
      truncated: false,
    });
    expect(calls[0]?.url.pathname).toBe("/api/v1/label/job/values");
    expect(calls[0]?.params.getAll("match[]")).toEqual(["up"]);
    expect(Number(calls[0]?.params.get("limit"))).toBeGreaterThanOrEqual(1_000);
  });

  test("caps values at 1000 and marks the result truncated", async () => {
    const all = Array.from({ length: 1_001 }, (_, index) => `v${index}`);
    const { request } = harness((call) => promLimited(all, call));
    const data = await dataOf(
      await request("/label/instance/values"),
      observabilityNamesResultSchema,
    );
    expect(data.names).toHaveLength(1_000);
    expect(data.truncated).toBe(true);
  });

  test("rejects a label name over 256 characters", async () => {
    const { request, calls } = harness(neverCalled);
    expect((await request(`/label/${"a".repeat(257)}/values`)).status).toBe(
      400,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("GET /series", () => {
  test("returns label sets and passes match[] and limit upstream", async () => {
    const series = [
      { __name__: "up", job: "api", instance: "a:9100" },
      { __name__: "up", job: "web", instance: "b:9100" },
    ];
    const { request, calls } = harness((call) => promLimited(series, call));
    const response = await request("/series?match[]=up");
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilitySeriesListResultSchema)).toEqual(
      {
        series,
        truncated: false,
      },
    );
    expect(calls[0]?.url.pathname).toBe("/api/v1/series");
    expect(calls[0]?.params.getAll("match[]")).toEqual(["up"]);
    expect(Number(calls[0]?.params.get("limit"))).toBeGreaterThanOrEqual(200);
  });

  test("requires at least one matcher", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request("/series");
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test("caps series at 200 and marks the result truncated", async () => {
    const all = Array.from({ length: 300 }, (_, index) => ({
      __name__: "up",
      instance: `host-${index}`,
    }));
    const { request } = harness((call) => promLimited(all, call));
    const data = await dataOf(
      await request("/series?match=up"),
      observabilitySeriesListResultSchema,
    );
    expect(data.series).toEqual(all.slice(0, 200));
    expect(data.truncated).toBe(true);
  });
});

describe("upstream failures", () => {
  test("a Prometheus 400 becomes 400 INVALID_QUERY with its message", async () => {
    const { request } = harness(() =>
      promError(
        400,
        "bad_data",
        '1:5: parse error: unexpected identifier "foo"',
      ),
    );
    const response = await request("/query?query=up%20foo");
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("INVALID_QUERY");
    expect(error.message).toContain(
      '1:5: parse error: unexpected identifier "foo"',
    );
  });

  test("a Prometheus 422 becomes 400 INVALID_QUERY with its message", async () => {
    const { request } = harness(() =>
      promError(
        422,
        "execution",
        "query processing would load too many samples",
      ),
    );
    const response = await request(
      "/query_range?query=up&start=1700000000&end=1700000060&step=15",
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("INVALID_QUERY");
    expect(error.message).toContain(
      "query processing would load too many samples",
    );
  });

  test("a Loki 400 becomes 400 INVALID_QUERY with its plain-text message", async () => {
    const { request } = harness(
      () =>
        new Response(
          "parse error at line 1, col 1: syntax error: unexpected IDENTIFIER",
          {
            status: 400,
            headers: { "content-type": "text/plain; charset=utf-8" },
          },
        ),
    );
    const response = await request("/logs?query=nonsense");
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("INVALID_QUERY");
    expect(error.message).toContain("syntax error: unexpected IDENTIFIER");
  });

  test("an Alertmanager 400 becomes 400 INVALID_QUERY with its message", async () => {
    const { request } = harness(() =>
      json(
        "silence invalid: invalid label matcher 0: invalid regular expression",
        400,
      ),
    );
    const response = await request("/silences", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        matchers: [{ name: "job", value: "(", isRegex: true }],
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        comment: "bad regex",
      }),
    });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("INVALID_QUERY");
    expect(error.message).toContain("invalid label matcher");
  });

  test("a Prometheus 503 becomes 502 UPSTREAM_FAILED", async () => {
    const { request } = harness(
      () => new Response("unavailable", { status: 503 }),
    );
    const response = await request("/query?query=up");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_FAILED");
  });

  test("a Loki 500 becomes 502 UPSTREAM_FAILED", async () => {
    const { request } = harness(() => new Response("boom", { status: 500 }));
    const response = await request("/logs/labels");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_FAILED");
  });

  test("an Alertmanager 500 on listing alerts becomes 502 UPSTREAM_FAILED", async () => {
    const { request } = harness(() => json("internal", 500));
    const response = await request("/alerts");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_FAILED");
  });

  test("a connection error becomes 502 UPSTREAM_UNREACHABLE", async () => {
    const { request } = harness(() => {
      throw new TypeError("fetch failed");
    });
    const response = await request("/rules");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_UNREACHABLE");
  });

  test("malformed JSON becomes 502 UPSTREAM_INVALID", async () => {
    const { request } = harness(
      () =>
        new Response("{not json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const response = await request("/query?query=up");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_INVALID");
  });

  test("a well-formed body of the wrong shape becomes 502 UPSTREAM_INVALID", async () => {
    const { request } = harness(() =>
      promSuccess({ resultType: "vector", result: "nope" }),
    );
    const response = await request("/query?query=up");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_INVALID");
  });

  test("an Alertmanager alert list of the wrong shape becomes 502 UPSTREAM_INVALID", async () => {
    const { request } = harness(() => json({ alerts: [] }));
    const response = await request("/alerts");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_INVALID");
  });

  function paddedVector(totalBytes: number): string {
    const prefix =
      '{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pad":"';
    const suffix = '"},"value":[1700000000,"1"]}]}}';
    return `${prefix}${"x".repeat(totalBytes - prefix.length - suffix.length)}${suffix}`;
  }

  function streamed(text: string): Response {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.subarray(offset, offset + MIB));
        offset += MIB;
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  test("a streamed body over 16 MiB becomes 502 UPSTREAM_TOO_LARGE", async () => {
    const body = paddedVector(16 * MIB + 1);
    const { request } = harness(() => streamed(body));
    const response = await request("/query?query=up");
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_TOO_LARGE");
  });

  test("a body of exactly 16 MiB is accepted", async () => {
    const body = paddedVector(16 * MIB);
    expect(new TextEncoder().encode(body).length).toBe(16 * MIB);
    const { request } = harness(() => streamed(body));
    const response = await request("/query?query=up");
    expect(response.status).toBe(200);
    const data = await dataOf(response, observabilityInstantResultSchema);
    expect(data.samples).toHaveLength(1);
    expect(data.samples[0]?.value).toBe(1);
  });

  test(
    "an upstream that never answers becomes 504 UPSTREAM_TIMEOUT",
    async () => {
      const { request } = harness(
        (call) =>
          new Promise<Response>((_resolve, reject) => {
            call.signal?.addEventListener("abort", () =>
              reject(call.signal?.reason),
            );
          }),
      );
      const response = await request("/query?query=up");
      expect(response.status).toBe(504);
      expect((await errorOf(response)).code).toBe("UPSTREAM_TIMEOUT");
    },
    { timeout: 65_000 },
  );
});

describe("GET /logs", () => {
  function streams(
    result: Array<{
      stream: Record<string, string>;
      values: Array<[string, string]>;
    }>,
  ) {
    return promSuccess({ resultType: "streams", result, stats: {} });
  }

  test("returns streams with ms and ns timestamps and a total count", async () => {
    const { request, calls } = harness(() =>
      streams([
        {
          stream: { app: "api", level: "error" },
          values: [
            ["1700000000123000000", "boom"],
            ["1700000000100000000", "first"],
          ],
        },
        { stream: { app: "web" }, values: [["1700000001000000000", "hello"]] },
      ]),
    );
    const response = await request(
      `/logs?query=${encodeURIComponent('{app=~".+"}')}`,
    );
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityLogsResultSchema)).toEqual({
      streams: [
        {
          labels: { app: "api", level: "error" },
          entries: [
            {
              ts: 1_700_000_000_123,
              tsNs: "1700000000123000000",
              line: "boom",
            },
            {
              ts: 1_700_000_000_100,
              tsNs: "1700000000100000000",
              line: "first",
            },
          ],
        },
        {
          labels: { app: "web" },
          entries: [
            {
              ts: 1_700_000_001_000,
              tsNs: "1700000001000000000",
              line: "hello",
            },
          ],
        },
      ],
      count: 3,
    });
    expect(calls[0]?.url.origin).toBe(LOKI);
    expect(calls[0]?.url.pathname).toBe("/loki/api/v1/query_range");
    expect(calls[0]?.params.get("query")).toBe('{app=~".+"}');
  });

  test("defaults to the last hour, 500 lines, backward", async () => {
    const { request, calls } = harness(() => streams([]));
    const before = Date.now();
    expect((await request("/logs?query=%7Bapp%3D%22api%22%7D")).status).toBe(
      200,
    );
    const after = Date.now();
    const params = calls[0]?.params;
    const end = upstreamMs(params?.get("end") ?? null);
    const start = upstreamMs(params?.get("start") ?? null);
    expect(end).toBeGreaterThanOrEqual(before - 1_000);
    expect(end).toBeLessThanOrEqual(after + 1_000);
    expect(Math.abs(end - start - 3_600_000)).toBeLessThanOrEqual(1_000);
    expect(params?.get("limit")).toBe("500");
    expect(params?.get("direction")).toBe("backward");
  });

  test("forwards an explicit window, limit and forward direction", async () => {
    const { request, calls } = harness(() => streams([]));
    const response = await request(
      `/logs?query=%7Bapp%3D%22api%22%7D&start=1700000000&end=${encodeURIComponent("2023-11-14T23:13:20Z")}&limit=2000&direction=forward`,
    );
    expect(response.status).toBe(200);
    const params = calls[0]?.params;
    expect(upstreamMs(params?.get("start") ?? null)).toBe(1_700_000_000_000);
    expect(upstreamMs(params?.get("end") ?? null)).toBe(1_700_003_600_000);
    expect(params?.get("limit")).toBe("2000");
    expect(params?.get("direction")).toBe("forward");
  });

  test.each([
    ["limit=2001"],
    ["limit=0"],
    ["direction=sideways"],
    ["start=yesterday"],
  ])("rejects %s without calling Loki", async (extra) => {
    const { request, calls } = harness(neverCalled);
    const response = await request(
      `/logs?query=%7Bapp%3D%22api%22%7D&${extra}`,
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
  });

  test("requires a query", async () => {
    const { request, calls } = harness(neverCalled);
    expect((await request("/logs")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("a metric LogQL matrix result becomes 400 INVALID_QUERY", async () => {
    const { request } = harness(() =>
      promSuccess({
        resultType: "matrix",
        result: [{ metric: { app: "api" }, values: [[1700000000, "0.5"]] }],
      }),
    );
    const response = await request(
      `/logs?query=${encodeURIComponent('rate({app="api"}[5m])')}`,
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_QUERY");
  });

  test("a metric LogQL vector result becomes 400 INVALID_QUERY", async () => {
    const { request } = harness(() =>
      promSuccess({
        resultType: "vector",
        result: [{ metric: { app: "api" }, value: [1700000000, "3"] }],
      }),
    );
    const response = await request(
      `/logs?query=${encodeURIComponent('sum(count_over_time({app="api"}[5m]))')}`,
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("INVALID_QUERY");
  });
});

describe("Loki label routes", () => {
  test("GET /logs/labels returns Loki's label names", async () => {
    const { request, calls } = harness(() =>
      json({ status: "success", data: ["app", "host", "level"] }),
    );
    const response = await request("/logs/labels");
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityNamesResultSchema)).toEqual({
      names: ["app", "host", "level"],
      truncated: false,
    });
    expect(calls[0]?.url.origin).toBe(LOKI);
    expect(calls[0]?.url.pathname).toBe("/loki/api/v1/labels");
  });

  test("GET /logs/label/:name/values forwards the selector", async () => {
    const { request, calls } = harness(() =>
      json({ status: "success", data: ["api", "web"] }),
    );
    const response = await request(
      `/logs/label/app/values?query=${encodeURIComponent('{host="pi"}')}`,
    );
    expect(response.status).toBe(200);
    expect(await dataOf(response, observabilityNamesResultSchema)).toEqual({
      names: ["api", "web"],
      truncated: false,
    });
    expect(calls[0]?.url.pathname).toBe("/loki/api/v1/label/app/values");
    expect(calls[0]?.params.get("query")).toBe('{host="pi"}');
  });

  test("GET /logs/label/:name/values works without a selector", async () => {
    const { request } = harness(() => json({ status: "success", data: ["x"] }));
    expect((await request("/logs/label/app/values")).status).toBe(200);
  });
});

interface AmAlert {
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  endsAt: string;
  updatedAt: string;
  generatorURL: string;
  receivers: Array<{ name: string }>;
  status: {
    state: "active" | "suppressed" | "unprocessed";
    silencedBy: string[];
    inhibitedBy: string[];
    mutedBy: string[];
  };
}

function amAlert(
  overrides: Partial<AmAlert> & { fingerprint: string },
): AmAlert {
  return {
    labels: { alertname: "HighLoad", severity: "warning", instance: "pi:9100" },
    annotations: { summary: "Load is high", description: "load1 > 4" },
    startsAt: "2026-12-18T09:00:00.000Z",
    endsAt: "2026-12-18T11:00:00.000Z",
    updatedAt: "2026-12-18T10:00:00.000Z",
    generatorURL: "http://prometheus.test:9090/graph",
    receivers: [{ name: "default" }],
    status: { state: "active", silencedBy: [], inhibitedBy: [], mutedBy: [] },
    ...overrides,
  };
}

describe("GET /alerts", () => {
  test("maps name, severity, summary and state from Alertmanager", async () => {
    const silenced = amAlert({
      fingerprint: "b2",
      labels: { alertname: "DiskFull", severity: "critical" },
      annotations: { summary: "Disk is full" },
      status: {
        state: "suppressed",
        silencedBy: ["0b1c2d3e-0000-4000-8000-000000000001"],
        inhibitedBy: ["c3"],
        mutedBy: [],
      },
    });
    const { request, calls } = harness(() =>
      json([amAlert({ fingerprint: "a1" }), silenced]),
    );
    const response = await request("/alerts");
    expect(response.status).toBe(200);
    const data = await dataOf(response, observabilityAlertsResultSchema);
    expect(data.truncated).toBe(false);
    expect(data.alerts).toHaveLength(2);
    expect(data.alerts[0]).toMatchObject({
      fingerprint: "a1",
      name: "HighLoad",
      severity: "warning",
      state: "active",
      summary: "Load is high",
      labels: {
        alertname: "HighLoad",
        severity: "warning",
        instance: "pi:9100",
      },
      annotations: { summary: "Load is high", description: "load1 > 4" },
      silencedBy: [],
      inhibitedBy: [],
    });
    expect(Date.parse(data.alerts[0]?.startsAt ?? "")).toBe(
      Date.parse("2026-12-18T09:00:00.000Z"),
    );
    expect(data.alerts[1]).toMatchObject({
      fingerprint: "b2",
      name: "DiskFull",
      severity: "critical",
      state: "suppressed",
      summary: "Disk is full",
      silencedBy: ["0b1c2d3e-0000-4000-8000-000000000001"],
      inhibitedBy: ["c3"],
    });
    expect(calls[0]?.url.origin).toBe(ALERTMANAGER);
    expect(calls[0]?.url.pathname).toBe("/api/v2/alerts");
  });

  test("reports a null severity when the alert has no severity label", async () => {
    const { request } = harness(() =>
      json([amAlert({ fingerprint: "a1", labels: { alertname: "Watchdog" } })]),
    );
    const data = await dataOf(
      await request("/alerts"),
      observabilityAlertsResultSchema,
    );
    expect(data.alerts[0]?.name).toBe("Watchdog");
    expect(data.alerts[0]?.severity).toBeNull();
  });

  test("caps alerts at 500 and marks the result truncated", async () => {
    const { request } = harness(() =>
      json(
        Array.from({ length: 501 }, (_, index) =>
          amAlert({ fingerprint: `f${index}` }),
        ),
      ),
    );
    const data = await dataOf(
      await request("/alerts"),
      observabilityAlertsResultSchema,
    );
    expect(data.alerts).toHaveLength(500);
    expect(data.truncated).toBe(true);
  });

  test("returns exactly 500 alerts untruncated", async () => {
    const { request } = harness(() =>
      json(
        Array.from({ length: 500 }, (_, index) =>
          amAlert({ fingerprint: `f${index}` }),
        ),
      ),
    );
    const data = await dataOf(
      await request("/alerts"),
      observabilityAlertsResultSchema,
    );
    expect(data.alerts).toHaveLength(500);
    expect(data.truncated).toBe(false);
  });
});

interface AmSilence {
  id: string;
  status: { state: "active" | "pending" | "expired" };
  updatedAt: string;
  matchers: Array<{
    name: string;
    value: string;
    isRegex: boolean;
    isEqual: boolean;
  }>;
  startsAt: string;
  endsAt: string;
  createdBy: string;
  comment: string;
}

function silenceId(index: number): string {
  return `0b1c2d3e-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function amSilence(
  index: number,
  state: AmSilence["status"]["state"],
): AmSilence {
  return {
    id: silenceId(index),
    status: { state },
    updatedAt: "2026-12-18T10:00:00.000Z",
    matchers: [
      { name: "alertname", value: `A${index}`, isRegex: false, isEqual: true },
    ],
    startsAt: "2026-12-18T09:00:00.000Z",
    endsAt: "2026-12-18T12:00:00.000Z",
    createdBy: "deniz",
    comment: `silence ${index}`,
  };
}

/** A stateful Alertmanager silence store. */
function alertmanager(initial: AmSilence[] = []) {
  const store = new Map(initial.map((silence) => [silence.id, silence]));
  let next = 900;
  const upstream: Upstream = (call) => {
    const path = call.url.pathname;
    if (path === "/api/v2/silences" && call.method === "GET") {
      return json([...store.values()]);
    }
    if (path === "/api/v2/silences" && call.method === "POST") {
      const posted = z
        .object({
          matchers: z.array(
            z.object({
              name: z.string(),
              value: z.string(),
              isRegex: z.boolean(),
              isEqual: z.boolean().default(true),
            }),
          ),
          startsAt: z.string(),
          endsAt: z.string(),
          createdBy: z.string(),
          comment: z.string(),
        })
        .parse(JSON.parse(call.body ?? "null"));
      const id = silenceId(next++);
      const now = Date.now();
      const state =
        Date.parse(posted.startsAt) > now
          ? "pending"
          : Date.parse(posted.endsAt) <= now
            ? "expired"
            : "active";
      store.set(id, {
        id,
        status: { state },
        updatedAt: new Date(now).toISOString(),
        ...posted,
      });
      return json({ silenceID: id });
    }
    const single = /^\/api\/v2\/silence\/([^/]+)$/.exec(path);
    if (single?.[1]) {
      const silence = store.get(single[1]);
      if (!silence) return json("silence not found", 404);
      if (call.method === "GET") return json(silence);
      if (call.method === "DELETE") {
        // Alertmanager v0.35.1 (the deployed image) answers 200 here too.
        store.set(silence.id, { ...silence, status: { state: "expired" } });
        return new Response(null, { status: 200 });
      }
    }
    return json("not found", 404);
  };
  return { store, upstream };
}

describe("GET /silences", () => {
  test("orders active, then pending, then expired", async () => {
    const { upstream } = alertmanager([
      amSilence(1, "expired"),
      amSilence(2, "pending"),
      amSilence(3, "active"),
      amSilence(4, "expired"),
      amSilence(5, "active"),
    ]);
    const { request } = harness(upstream);
    const response = await request("/silences");
    expect(response.status).toBe(200);
    const data = await dataOf(response, observabilitySilencesResultSchema);
    expect(data.silences.map((silence) => silence.status)).toEqual([
      "active",
      "active",
      "pending",
      "expired",
      "expired",
    ]);
    expect(
      new Set(data.silences.slice(0, 2).map((silence) => silence.id)),
    ).toEqual(new Set([silenceId(3), silenceId(5)]));
    expect(data.silences[2]?.id).toBe(silenceId(2));
    expect(data.truncated).toBe(false);
  });

  test("maps each silence's fields", async () => {
    const { upstream } = alertmanager([amSilence(7, "active")]);
    const { request } = harness(upstream);
    const data = await dataOf(
      await request("/silences"),
      observabilitySilencesResultSchema,
    );
    const silence = data.silences[0];
    expect(silence).toMatchObject({
      id: silenceId(7),
      matchers: [
        { name: "alertname", value: "A7", isRegex: false, isEqual: true },
      ],
      createdBy: "deniz",
      comment: "silence 7",
      status: "active",
    });
    expect(Date.parse(silence?.startsAt ?? "")).toBe(
      Date.parse("2026-12-18T09:00:00.000Z"),
    );
    expect(Date.parse(silence?.endsAt ?? "")).toBe(
      Date.parse("2026-12-18T12:00:00.000Z"),
    );
  });

  test("caps silences at 500 and marks the result truncated", async () => {
    const { upstream } = alertmanager(
      Array.from({ length: 501 }, (_, index) => amSilence(index, "active")),
    );
    const { request } = harness(upstream);
    const data = await dataOf(
      await request("/silences"),
      observabilitySilencesResultSchema,
    );
    expect(data.silences).toHaveLength(500);
    expect(data.truncated).toBe(true);
  });
});

describe("POST /silences", () => {
  function post(body: unknown): RequestInit {
    return {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    };
  }

  test("creates the silence as the signed-in user and returns 201", async () => {
    const { upstream } = alertmanager();
    const { request, calls } = harness(upstream);
    const endsAt = new Date(Date.now() + 3_600_000).toISOString();
    const before = Date.now();
    const response = await request(
      "/silences",
      post({
        matchers: [{ name: "alertname", value: "HighLoad" }],
        endsAt,
        comment: "deploying",
      }),
    );
    const after = Date.now();
    expect(response.status).toBe(201);
    const { silence } = await dataOf(
      response,
      z.object({ silence: observabilitySilenceSchema }),
    );
    expect(silence).toMatchObject({
      id: silenceId(900),
      matchers: [
        { name: "alertname", value: "HighLoad", isRegex: false, isEqual: true },
      ],
      createdBy: "deniz",
      comment: "deploying",
      status: "active",
    });
    expect(Date.parse(silence.endsAt)).toBe(Date.parse(endsAt));

    const created = calls.find(
      (call) =>
        call.method === "POST" && call.url.pathname === "/api/v2/silences",
    );
    expect(created?.url.origin).toBe(ALERTMANAGER);
    const sent = z
      .object({
        matchers: z.array(
          z.object({
            name: z.string(),
            value: z.string(),
            isRegex: z.boolean(),
            isEqual: z.boolean(),
          }),
        ),
        startsAt: z.string(),
        endsAt: z.string(),
        createdBy: z.string(),
        comment: z.string(),
      })
      .parse(JSON.parse(created?.body ?? "null"));
    expect(sent.createdBy).toBe("deniz");
    expect(sent.comment).toBe("deploying");
    expect(sent.matchers).toEqual([
      { name: "alertname", value: "HighLoad", isRegex: false, isEqual: true },
    ]);
    expect(Date.parse(sent.endsAt)).toBe(Date.parse(endsAt));
    const startsAt = Date.parse(sent.startsAt);
    expect(startsAt).toBeGreaterThanOrEqual(before - 1_000);
    expect(startsAt).toBeLessThanOrEqual(after + 1_000);
  });

  test("ignores a createdBy supplied by the client", async () => {
    const { upstream } = alertmanager();
    const { request, calls } = harness(upstream);
    const response = await request(
      "/silences",
      post({
        matchers: [{ name: "job", value: "api" }],
        endsAt: new Date(Date.now() + 60_000).toISOString(),
        comment: "x",
        createdBy: "mallory",
      }),
    );
    expect(response.status).toBe(201);
    const created = calls.find((call) => call.method === "POST");
    const sent = z
      .object({ createdBy: z.string() })
      .parse(JSON.parse(created?.body ?? "null"));
    expect(sent.createdBy).toBe("deniz");
  });

  test("forwards an explicit startsAt and regex/negative matchers", async () => {
    const { upstream } = alertmanager();
    const { request, calls } = harness(upstream);
    const startsAt = new Date(Date.now() + 86_400_000).toISOString();
    const endsAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const response = await request(
      "/silences",
      post({
        matchers: [
          { name: "instance", value: "pi.*", isRegex: true, isEqual: false },
        ],
        startsAt,
        endsAt,
        comment: "later",
      }),
    );
    expect(response.status).toBe(201);
    const created = calls.find((call) => call.method === "POST");
    const sent = z
      .object({
        startsAt: z.string(),
        matchers: z.array(
          z.object({
            name: z.string(),
            value: z.string(),
            isRegex: z.boolean(),
            isEqual: z.boolean(),
          }),
        ),
      })
      .parse(JSON.parse(created?.body ?? "null"));
    expect(Date.parse(sent.startsAt)).toBe(Date.parse(startsAt));
    expect(sent.matchers).toEqual([
      { name: "instance", value: "pi.*", isRegex: true, isEqual: false },
    ]);
  });

  test("accepts a silence lasting exactly 365 days", async () => {
    const { upstream } = alertmanager();
    const { request } = harness(upstream);
    const start = Date.now() + 60_000;
    const response = await request(
      "/silences",
      post({
        matchers: [{ name: "job", value: "api" }],
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(start + 365 * 86_400_000).toISOString(),
        comment: "a year",
      }),
    );
    expect(response.status).toBe(201);
  });

  const now = Date.now();
  const invalid: Array<[string, Record<string, unknown>]> = [
    [
      "endsAt equal to startsAt",
      {
        matchers: [{ name: "job", value: "api" }],
        startsAt: new Date(now + 60_000).toISOString(),
        endsAt: new Date(now + 60_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "endsAt before startsAt",
      {
        matchers: [{ name: "job", value: "api" }],
        startsAt: new Date(now + 120_000).toISOString(),
        endsAt: new Date(now + 60_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "endsAt in the past with startsAt defaulted to now",
      {
        matchers: [{ name: "job", value: "api" }],
        endsAt: new Date(now - 60_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "a silence longer than 365 days",
      {
        matchers: [{ name: "job", value: "api" }],
        startsAt: new Date(now + 60_000).toISOString(),
        endsAt: new Date(now + 60_000 + 365 * 86_400_000 + 1_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "no matchers",
      {
        matchers: [],
        endsAt: new Date(now + 3_600_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "21 matchers",
      {
        matchers: Array.from({ length: 21 }, (_, index) => ({
          name: `l${index}`,
          value: "v",
        })),
        endsAt: new Date(now + 3_600_000).toISOString(),
        comment: "x",
      },
    ],
    [
      "a missing comment",
      {
        matchers: [{ name: "job", value: "api" }],
        endsAt: new Date(now + 3_600_000).toISOString(),
      },
    ],
  ];

  for (const [label, body] of invalid) {
    test(`rejects ${label} with 400 INVALID_REQUEST`, async () => {
      const { request, calls } = harness(neverCalled);
      const response = await request("/silences", post(body));
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe("INVALID_REQUEST");
      expect(calls).toHaveLength(0);
    });
  }

  test("accepts 20 matchers", async () => {
    const { upstream } = alertmanager();
    const { request } = harness(upstream);
    const response = await request(
      "/silences",
      post({
        matchers: Array.from({ length: 20 }, (_, index) => ({
          name: `l${index}`,
          value: "v",
        })),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        comment: "x",
      }),
    );
    expect(response.status).toBe(201);
  });
});

describe("DELETE /silences/:id", () => {
  test("expires an active silence and returns its id", async () => {
    const { upstream, store } = alertmanager([amSilence(1, "active")]);
    const { request, calls } = harness(upstream);
    const response = await request(`/silences/${silenceId(1)}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(await dataOf(response, z.object({ id: z.string() }))).toEqual({
      id: silenceId(1),
    });
    expect(store.get(silenceId(1))?.status.state).toBe("expired");
    const deleted = calls.find((call) => call.method === "DELETE");
    expect(deleted?.url.origin).toBe(ALERTMANAGER);
    expect(deleted?.url.pathname).toBe(`/api/v2/silence/${silenceId(1)}`);
  });

  test("treats an already-expired silence as expired", async () => {
    const { upstream } = alertmanager([amSilence(2, "expired")]);
    const { request } = harness(upstream);
    const response = await request(`/silences/${silenceId(2)}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(await dataOf(response, z.object({ id: z.string() }))).toEqual({
      id: silenceId(2),
    });
  });

  test("answers 404 SILENCE_NOT_FOUND for an unknown id", async () => {
    const { upstream } = alertmanager();
    const { request } = harness(upstream);
    const response = await request(`/silences/${silenceId(3)}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe("SILENCE_NOT_FOUND");
  });

  test("rejects an id that is not a uuid without calling Alertmanager", async () => {
    const { request, calls } = harness(neverCalled);
    const response = await request("/silences/not-a-uuid", {
      method: "DELETE",
    });
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("an unrelated Alertmanager 500 becomes 502 UPSTREAM_FAILED", async () => {
    const { request } = harness(() => json("raft: storage unavailable", 500));
    const response = await request(`/silences/${silenceId(4)}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_FAILED");
  });
});

describe("GET /rules", () => {
  test("maps alerting and recording rules with their groups", async () => {
    const { request, calls } = harness(() =>
      promSuccess({
        groups: [
          {
            name: "node",
            file: "/etc/prometheus/rules/node.yml",
            interval: 30,
            limit: 0,
            evaluationTime: 0.002,
            lastEvaluation: "2026-12-18T10:00:00.5Z",
            rules: [
              {
                state: "firing",
                name: "HighLoad",
                query: "node_load1 > 4",
                duration: 300,
                keepFiringFor: 0,
                labels: { severity: "warning" },
                annotations: { summary: "Load is high" },
                alerts: [
                  {
                    labels: { alertname: "HighLoad", instance: "a" },
                    annotations: { summary: "Load is high" },
                    state: "firing",
                    activeAt: "2026-12-18T09:50:00Z",
                    value: "5e+00",
                  },
                  {
                    labels: { alertname: "HighLoad", instance: "b" },
                    annotations: { summary: "Load is high" },
                    state: "firing",
                    activeAt: "2026-12-18T09:55:00Z",
                    value: "6e+00",
                  },
                ],
                health: "ok",
                evaluationTime: 0.0005,
                lastEvaluation: "2026-12-18T10:00:00.25Z",
                type: "alerting",
              },
              {
                name: "job:up:sum",
                query: "sum by (job) (up)",
                labels: { team: "infra" },
                health: "err",
                lastError: "many-to-many matching not allowed",
                evaluationTime: 0.0001,
                lastEvaluation: "2026-12-18T10:00:00.75Z",
                type: "recording",
              },
            ],
          },
        ],
      }),
    );
    const response = await request("/rules");
    expect(response.status).toBe(200);
    const data = await dataOf(response, observabilityRulesResultSchema);
    expect(calls[0]?.url.pathname).toBe("/api/v1/rules");
    expect(data.groups).toHaveLength(1);
    const group = data.groups[0];
    expect(group).toMatchObject({
      name: "node",
      file: "/etc/prometheus/rules/node.yml",
      interval: 30,
    });
    expect(Date.parse(group?.lastEvaluation ?? "")).toBe(
      Date.parse("2026-12-18T10:00:00.500Z"),
    );
    expect(group?.rules[0]).toMatchObject({
      type: "alerting",
      name: "HighLoad",
      query: "node_load1 > 4",
      duration: 300,
      state: "firing",
      health: "ok",
      lastError: null,
      evaluationTime: 0.0005,
      labels: { severity: "warning" },
      annotations: { summary: "Load is high" },
      activeAlerts: 2,
    });
    expect(group?.rules[1]).toMatchObject({
      type: "recording",
      name: "job:up:sum",
      query: "sum by (job) (up)",
      duration: 0,
      state: null,
      health: "err",
      lastError: "many-to-many matching not allowed",
      evaluationTime: 0.0001,
      labels: { team: "infra" },
      annotations: {},
      activeAlerts: 0,
    });
  });
});

interface PromTarget {
  discoveredLabels: Record<string, string>;
  labels: Record<string, string>;
  scrapePool: string;
  scrapeUrl: string;
  globalUrl: string;
  lastError: string;
  lastScrape: string;
  lastScrapeDuration: number;
  health: "up" | "down" | "unknown";
  scrapeInterval: string;
  scrapeTimeout: string;
}

function promTarget(
  index: number,
  overrides: Partial<PromTarget> = {},
): PromTarget {
  return {
    discoveredLabels: { __address__: `host-${index}:9100` },
    labels: { job: "node", instance: `host-${index}:9100`, env: "prod" },
    scrapePool: "node",
    scrapeUrl: `http://host-${index}:9100/metrics`,
    globalUrl: `http://host-${index}:9100/metrics`,
    lastError: "",
    lastScrape: "2026-12-18T10:00:00.5Z",
    lastScrapeDuration: 0.012,
    health: "up",
    scrapeInterval: "15s",
    scrapeTimeout: "10s",
    ...overrides,
  };
}

describe("GET /targets", () => {
  test("maps job, instance, health and scrape details", async () => {
    const { request, calls } = harness(() =>
      promSuccess({
        activeTargets: [
          promTarget(1),
          promTarget(2, {
            health: "down",
            lastError: "connection refused",
            lastScrapeDuration: 0.5,
          }),
        ],
        droppedTargets: [],
      }),
    );
    const response = await request("/targets");
    expect(response.status).toBe(200);
    const data = await dataOf(response, observabilityTargetsResultSchema);
    expect(calls[0]?.url.pathname).toBe("/api/v1/targets");
    expect(data.truncated).toBe(false);
    expect(data.targets[0]).toMatchObject({
      job: "node",
      instance: "host-1:9100",
      health: "up",
      scrapeUrl: "http://host-1:9100/metrics",
      scrapeDuration: 0.012,
      labels: { job: "node", instance: "host-1:9100", env: "prod" },
    });
    expect(Date.parse(data.targets[0]?.lastScrape ?? "")).toBe(
      Date.parse("2026-12-18T10:00:00.500Z"),
    );
    expect(data.targets[1]).toMatchObject({
      job: "node",
      instance: "host-2:9100",
      health: "down",
      scrapeDuration: 0.5,
      lastError: "connection refused",
    });
  });

  test("caps targets at 500 and marks the result truncated", async () => {
    const { request } = harness(() =>
      promSuccess({
        activeTargets: Array.from({ length: 501 }, (_, index) =>
          promTarget(index),
        ),
        droppedTargets: [],
      }),
    );
    const data = await dataOf(
      await request("/targets"),
      observabilityTargetsResultSchema,
    );
    expect(data.targets).toHaveLength(500);
    expect(data.truncated).toBe(true);
  });
});
