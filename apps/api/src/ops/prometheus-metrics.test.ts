import { describe, expect, it } from "bun:test";
import { apiErrorResponseSchema } from "@repo/schemas/cloud";
import { Hono } from "hono";

import {
  HTTP_DURATION_BUCKETS,
  httpMetricsMiddleware,
  metricsHandler,
} from "./prometheus-metrics";

const TOKEN = "metrics-scrape-token-91be";

interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

function parseValue(raw: string): number {
  if (raw === "+Inf") return Number.POSITIVE_INFINITY;
  if (raw === "-Inf") return Number.NEGATIVE_INFINITY;
  return Number(raw);
}

function parseExposition(text: string): Sample[] {
  const samples: Sample[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const match =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)(?:\s+-?\d+)?$/.exec(
        line,
      );
    if (!match) throw new Error(`not an exposition line: ${line}`);
    const [, name = "", labelText = "", raw = ""] = match;
    const labels: Record<string, string> = {};
    for (const pair of labelText.matchAll(
      /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g,
    )) {
      const [, key = "", value = ""] = pair;
      labels[key] = value;
    }
    samples.push({ name, labels, value: parseValue(raw) });
  }
  return samples;
}

function scrapeRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:3000/metrics", {
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
  });
}

async function scrape(): Promise<{ text: string; samples: Sample[] }> {
  const response = metricsHandler(TOKEN)(scrapeRequest());
  expect(response.status).toBe(200);
  const text = await response.text();
  return { text, samples: parseExposition(text) };
}

function select(
  samples: Sample[],
  name: string,
  labels: Record<string, string>,
): Sample[] {
  return samples.filter(
    (sample) =>
      sample.name === name &&
      Object.entries(labels).every(
        ([key, value]) => sample.labels[key] === value,
      ),
  );
}

function single(
  samples: Sample[],
  name: string,
  labels: Record<string, string>,
): number {
  const found = select(samples, name, labels);
  expect(found).toHaveLength(1);
  return found[0]?.value ?? Number.NaN;
}

function requestCount(
  samples: Sample[],
  labels: Record<string, string>,
): number {
  return select(samples, "http_requests_total", labels).reduce(
    (total, sample) => total + sample.value,
    0,
  );
}

function prefix(): string {
  return `/t${crypto.randomUUID().slice(0, 8)}`;
}

function instrumentedApp(): Hono {
  const app = new Hono();
  app.use("*", httpMetricsMiddleware);
  return app;
}

async function errorCode(response: Response): Promise<string> {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

describe("GET /metrics access", () => {
  it("answers 503 METRICS_DISABLED when no token is configured", async () => {
    const response = metricsHandler(undefined)(scrapeRequest());
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("METRICS_DISABLED");
  });

  it("answers 401 METRICS_UNAUTHORIZED without a bearer", async () => {
    const response = metricsHandler(TOKEN)(
      new Request("http://127.0.0.1:3000/metrics"),
    );
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe("METRICS_UNAUTHORIZED");
  });

  for (const [label, header] of [
    ["a wrong token", "Bearer nope"],
    ["the token with a suffix", `Bearer ${TOKEN}0`],
    ["a prefix of the token", `Bearer ${TOKEN.slice(0, -1)}`],
    ["the bare token", TOKEN],
    ["the token under another scheme", `Basic ${TOKEN}`],
  ] as const) {
    it(`answers 401 METRICS_UNAUTHORIZED for ${label}`, async () => {
      const response = metricsHandler(TOKEN)(
        scrapeRequest({ authorization: header }),
      );
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(text).not.toContain("process_");
      expect(text).not.toContain(TOKEN);
      expect(apiErrorResponseSchema.parse(JSON.parse(text)).error.code).toBe(
        "METRICS_UNAUTHORIZED",
      );
    });
  }

  it("refuses a request carrying cf-connecting-ip even with the right token", async () => {
    const response = metricsHandler(TOKEN)(
      scrapeRequest({ "cf-connecting-ip": "203.0.113.9" }),
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("process_");
  });

  it("refuses a request carrying cf-ray even with the right token", async () => {
    const response = metricsHandler(TOKEN)(
      scrapeRequest({ "cf-ray": "8f1e2d3c4b5a6978-LIS" }),
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("process_");
  });

  it("serves metrics to the right bearer from loopback", async () => {
    const response = metricsHandler(TOKEN)(scrapeRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toStartWith(
      "text/plain",
    );
  });
});

describe("GET /metrics process metrics", () => {
  it("exposes CPU, resident memory, heap and start time", async () => {
    const { samples } = await scrape();
    for (const name of [
      "process_cpu_seconds_total",
      "process_resident_memory_bytes",
      "process_heap_used_bytes",
      "process_start_time_seconds",
    ]) {
      expect(select(samples, name, {})).toHaveLength(1);
    }
    expect(
      single(samples, "process_cpu_seconds_total", {}),
    ).toBeGreaterThanOrEqual(0);
    expect(
      single(samples, "process_resident_memory_bytes", {}),
    ).toBeGreaterThan(0);
    expect(single(samples, "process_heap_used_bytes", {})).toBeGreaterThan(0);
  });

  it("reports the start time as Unix seconds near this process's start", async () => {
    const { samples } = await scrape();
    const start = single(samples, "process_start_time_seconds", {});
    const nowSeconds = Date.now() / 1_000;
    const expected = nowSeconds - process.uptime();
    expect(start).toBeLessThanOrEqual(nowSeconds + 1);
    expect(Math.abs(start - expected)).toBeLessThan(60);
  });

  it("declares a TYPE for each family", async () => {
    const { text } = await scrape();
    expect(text).toContain("# TYPE process_cpu_seconds_total counter");
    expect(text).toContain("# TYPE process_resident_memory_bytes gauge");
  });
});

describe("HTTP request metrics", () => {
  it("counts requests by method, matched route and status class", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/items/:id`, (c) => c.json({ id: c.req.param("id") }));
    for (const id of ["1", "42", "abc"]) {
      expect((await app.request(`${base}/items/${id}`)).status).toBe(200);
    }

    const { samples } = await scrape();
    expect(
      single(samples, "http_requests_total", {
        method: "GET",
        route: `${base}/items/:id`,
        status_class: "2xx",
      }),
    ).toBe(3);
  });

  it("never labels a series with the raw path", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/items/:id`, (c) => c.text("ok"));
    await app.request(`${base}/items/42`);

    const { text } = await scrape();
    expect(text).not.toContain(`${base}/items/42`);
    expect(text).toContain(`${base}/items/:id`);
  });

  it("labels a route mounted through a sub-app with its full pattern", async () => {
    const base = prefix();
    const app = instrumentedApp();
    const sub = new Hono();
    sub.get("/:id", (c) => c.text("ok"));
    app.route(`${base}/projects`, sub);
    await app.request(`${base}/projects/p-1`);
    await app.request(`${base}/projects/p-2`);

    const { samples } = await scrape();
    expect(
      single(samples, "http_requests_total", {
        method: "GET",
        route: `${base}/projects/:id`,
        status_class: "2xx",
      }),
    ).toBe(2);
  });

  it("separates status classes on the same route", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/r/:code`, (c) => {
      const code = Number(c.req.param("code"));
      if (code === 404) return c.text("gone", 404);
      if (code === 503) return c.text("down", 503);
      return c.text("ok", 200);
    });
    await app.request(`${base}/r/200`);
    await app.request(`${base}/r/404`);
    await app.request(`${base}/r/404`);
    await app.request(`${base}/r/503`);

    const { samples } = await scrape();
    const route = `${base}/r/:code`;
    expect(
      single(samples, "http_requests_total", { route, status_class: "2xx" }),
    ).toBe(1);
    expect(
      single(samples, "http_requests_total", { route, status_class: "4xx" }),
    ).toBe(2);
    expect(
      single(samples, "http_requests_total", { route, status_class: "5xx" }),
    ).toBe(1);
  });

  it("counts a handler that throws as 5xx", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/boom`, () => {
      throw new Error("kaboom");
    });
    expect((await app.request(`${base}/boom`)).status).toBe(500);

    const { samples } = await scrape();
    expect(
      single(samples, "http_requests_total", {
        route: `${base}/boom`,
        status_class: "5xx",
      }),
    ).toBe(1);
  });

  it("keeps standard method names", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.post(`${base}/things`, (c) => c.text("made", 201));
    app.delete(`${base}/things/:id`, (c) => c.body(null, 204));
    await app.request(`${base}/things`, { method: "POST" });
    await app.request(`${base}/things/1`, { method: "DELETE" });

    const { samples } = await scrape();
    expect(
      single(samples, "http_requests_total", {
        method: "POST",
        route: `${base}/things`,
        status_class: "2xx",
      }),
    ).toBe(1);
    expect(
      single(samples, "http_requests_total", {
        method: "DELETE",
        route: `${base}/things/:id`,
        status_class: "2xx",
      }),
    ).toBe(1);
  });

  it("labels a nonstandard method OTHER", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.on(["PURGE", "PROPFIND"], `${base}/cache`, (c) => c.text("ok"));
    await app.request(`${base}/cache`, { method: "PURGE" });
    await app.request(`${base}/cache`, { method: "PROPFIND" });

    const { samples, text } = await scrape();
    expect(
      single(samples, "http_requests_total", {
        method: "OTHER",
        route: `${base}/cache`,
      }),
    ).toBe(2);
    expect(text).not.toContain('method="PURGE"');
    expect(text).not.toContain('method="PROPFIND"');
  });

  it("folds every unmatched path into one unmatched series", async () => {
    const app = instrumentedApp();
    app.get("/known-only", (c) => c.text("ok"));
    const before = requestCount((await scrape()).samples, {
      method: "GET",
      route: "unmatched",
      status_class: "4xx",
    });

    const randomPaths = Array.from(
      { length: 25 },
      () => `/scan-${crypto.randomUUID()}/wp-login.php`,
    );
    for (const path of randomPaths) {
      expect((await app.request(path)).status).toBe(404);
    }

    const { samples, text } = await scrape();
    const after = select(samples, "http_requests_total", {
      method: "GET",
      route: "unmatched",
      status_class: "4xx",
    });
    expect(after).toHaveLength(1);
    expect((after[0]?.value ?? 0) - before).toBe(25);
    for (const path of randomPaths) expect(text).not.toContain(path);
  });
});

describe("HTTP request duration histogram", () => {
  function histogram(
    samples: Sample[],
    labels: Record<string, string>,
  ): { buckets: { le: number; value: number }[]; sum: number; count: number } {
    const buckets = select(
      samples,
      "http_request_duration_seconds_bucket",
      labels,
    )
      .map((sample) => ({
        le: parseValue(sample.labels.le ?? "NaN"),
        value: sample.value,
      }))
      .sort((a, b) => a.le - b.le);
    return {
      buckets,
      sum: single(samples, "http_request_duration_seconds_sum", labels),
      count: single(samples, "http_request_duration_seconds_count", labels),
    };
  }

  it("declares the histogram type and the requests counter type", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/x`, (c) => c.text("ok"));
    await app.request(`${base}/x`);
    const { text } = await scrape();
    expect(text).toContain("# TYPE http_request_duration_seconds histogram");
    expect(text).toContain("# TYPE http_requests_total counter");
  });

  it("emits every configured bucket plus +Inf, cumulative and monotone", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/h/:id`, (c) => c.text("ok"));
    for (let index = 0; index < 5; index += 1) {
      await app.request(`${base}/h/${index}`);
    }

    const { samples } = await scrape();
    const labels = {
      method: "GET",
      route: `${base}/h/:id`,
      status_class: "2xx",
    };
    const { buckets, count } = histogram(samples, labels);

    expect(buckets.map((bucket) => bucket.le)).toEqual([
      ...HTTP_DURATION_BUCKETS,
      Number.POSITIVE_INFINITY,
    ]);
    for (let index = 1; index < buckets.length; index += 1) {
      expect(buckets[index]?.value ?? -1).toBeGreaterThanOrEqual(
        buckets[index - 1]?.value ?? Number.POSITIVE_INFINITY,
      );
    }
    expect(buckets.at(-1)?.value).toBe(5);
    expect(count).toBe(5);
    expect(single(samples, "http_requests_total", labels)).toBe(5);
  });

  it("places a slow request above the buckets it exceeded and adds its duration to _sum", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/slow`, async (c) => {
      await Bun.sleep(60);
      return c.text("ok");
    });
    await app.request(`${base}/slow`);

    const { samples } = await scrape();
    const labels = {
      method: "GET",
      route: `${base}/slow`,
      status_class: "2xx",
    };
    const { buckets, sum, count } = histogram(samples, labels);
    const at = (le: number) =>
      buckets.find((bucket) => bucket.le === le)?.value;

    expect(at(0.005)).toBe(0);
    expect(at(0.01)).toBe(0);
    expect(at(0.025)).toBe(0);
    expect(at(0.05)).toBe(0);
    expect(at(60)).toBe(1);
    expect(at(Number.POSITIVE_INFINITY)).toBe(1);
    expect(count).toBe(1);
    expect(sum).toBeGreaterThanOrEqual(0.059);
    expect(sum).toBeLessThan(60);
  });

  it("sums the durations of several requests", async () => {
    const base = prefix();
    const app = instrumentedApp();
    app.get(`${base}/wait/:ms`, async (c) => {
      await Bun.sleep(Number(c.req.param("ms")));
      return c.text("ok");
    });
    await app.request(`${base}/wait/30`);
    await app.request(`${base}/wait/40`);

    const { samples } = await scrape();
    const labels = {
      method: "GET",
      route: `${base}/wait/:ms`,
      status_class: "2xx",
    };
    const { sum, count } = histogram(samples, labels);
    expect(count).toBe(2);
    expect(sum).toBeGreaterThanOrEqual(0.069);
  });
});
