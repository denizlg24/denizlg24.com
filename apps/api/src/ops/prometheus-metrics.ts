import { timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";

/** Seconds; covers fast JSON routes up to long storage transfers. */
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
] as const;

const KNOWN_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

interface SeriesKey {
  method: string;
  route: string;
  statusClass: string;
}

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/"/g, '\\"');
}

function labels(key: SeriesKey): string {
  return `method="${escapeLabel(key.method)}",route="${escapeLabel(key.route)}",status_class="${key.statusClass}"`;
}

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export class HttpMetrics {
  private readonly series = new Map<string, { key: SeriesKey } & Histogram>();

  observe(key: SeriesKey, seconds: number): void {
    const id = labels(key);
    let entry = this.series.get(id);
    if (!entry) {
      entry = {
        key,
        buckets: new Array<number>(HTTP_DURATION_BUCKETS.length).fill(0),
        sum: 0,
        count: 0,
      };
      this.series.set(id, entry);
    }
    HTTP_DURATION_BUCKETS.forEach((bound, index) => {
      if (seconds <= bound)
        entry.buckets[index] = (entry.buckets[index] ?? 0) + 1;
    });
    entry.sum += seconds;
    entry.count += 1;
  }

  render(): string[] {
    const lines = [
      "# HELP http_requests_total HTTP requests served.",
      "# TYPE http_requests_total counter",
    ];
    for (const [id, entry] of this.series) {
      lines.push(`http_requests_total{${id}} ${entry.count}`);
    }
    lines.push(
      "# HELP http_request_duration_seconds HTTP request duration.",
      "# TYPE http_request_duration_seconds histogram",
    );
    for (const [id, entry] of this.series) {
      HTTP_DURATION_BUCKETS.forEach((bound, index) => {
        lines.push(
          `http_request_duration_seconds_bucket{${id},le="${bound}"} ${entry.buckets[index]}`,
        );
      });
      lines.push(
        `http_request_duration_seconds_bucket{${id},le="+Inf"} ${entry.count}`,
        `http_request_duration_seconds_sum{${id}} ${entry.sum}`,
        `http_request_duration_seconds_count{${id}} ${entry.count}`,
      );
    }
    return lines;
  }
}

export const httpMetrics = new HttpMetrics();

/**
 * The matched route that names a method; `use` and `all` register as ALL. With
 * none, the last wildcard. Hono 5's `routePath` answers the calling
 * middleware's own pattern once `next()` has returned.
 */
function respondingPattern(context: Context): string {
  const matched = matchedRoutes(context);
  const route =
    matched.find((entry) => entry.method !== "ALL") ?? matched.at(-1);
  return route?.path ?? "";
}

/**
 * The route pattern, never the raw path: `/api/projects/:id` is one series, and
 * a 404 scan of random paths must not mint unbounded series.
 */
export const httpMetricsMiddleware: MiddlewareHandler = async (
  context,
  next,
) => {
  const started = performance.now();
  try {
    await next();
  } finally {
    const pattern = respondingPattern(context);
    httpMetrics.observe(
      {
        method: KNOWN_METHODS.has(context.req.method)
          ? context.req.method
          : "OTHER",
        route: pattern === "/*" || pattern === "*" ? "unmatched" : pattern,
        statusClass: statusClass(context.res.status),
      },
      (performance.now() - started) / 1_000,
    );
  }
};

let signInFailures = 0;

/**
 * Failed sign-ins as seen from outside better-auth: a 400 or 401 from a
 * sign-in path. Rendered from the first scrape at 0 so `increase()` has a
 * baseline when the first failure arrives.
 */
export const signInFailureMetricsMiddleware: MiddlewareHandler = async (
  context,
  next,
) => {
  await next();
  const status = context.res.status;
  if (status === 400 || status === 401) signInFailures += 1;
};

function authMetrics(): string[] {
  return [
    "# HELP auth_sign_in_failures_total Sign-in attempts answered 400 or 401.",
    "# TYPE auth_sign_in_failures_total counter",
    `auth_sign_in_failures_total ${signInFailures}`,
  ];
}

function openFileDescriptors(): number | null {
  try {
    return readdirSync("/proc/self/fd").length;
  } catch {
    return null;
  }
}

function maxFileDescriptors(): number | null {
  try {
    const line = readFileSync("/proc/self/limits", "utf8")
      .split("\n")
      .find((entry) => entry.startsWith("Max open files"));
    const soft = line?.split(/\s{2,}/)[1];
    if (!soft) return null;
    return soft === "unlimited" ? null : Number(soft);
  } catch {
    return null;
  }
}

const startedAtSeconds = Date.now() / 1_000 - process.uptime();

function processMetrics(): string[] {
  const cpu = process.cpuUsage();
  const memory = process.memoryUsage();
  const lines = [
    "# TYPE process_cpu_seconds_total counter",
    `process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`,
    "# TYPE process_resident_memory_bytes gauge",
    `process_resident_memory_bytes ${memory.rss}`,
    "# TYPE process_heap_used_bytes gauge",
    `process_heap_used_bytes ${memory.heapUsed}`,
    "# TYPE process_start_time_seconds gauge",
    `process_start_time_seconds ${startedAtSeconds}`,
  ];
  const open = openFileDescriptors();
  if (open !== null) {
    lines.push("# TYPE process_open_fds gauge", `process_open_fds ${open}`);
  }
  const max = maxFileDescriptors();
  if (max !== null && Number.isFinite(max)) {
    lines.push("# TYPE process_max_fds gauge", `process_max_fds ${max}`);
  }
  return lines;
}

const metricSources: Array<() => string[]> = [];

/** Lets a subsystem append its own series without this module knowing it. */
export function registerMetricsSource(source: () => string[]): void {
  metricSources.push(source);
}

export function renderMetrics(): string {
  const lines = [
    ...processMetrics(),
    ...authMetrics(),
    ...httpMetrics.render(),
    ...metricSources.flatMap((source) => source()),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Scraped by Prometheus on the host's loopback. A request that came through
 * the Cloudflare tunnel carries `cf-*` headers and is refused even with the
 * right token, so a leaked token alone cannot expose this publicly.
 */
export function metricsHandler(token: string | undefined) {
  return (request: Request): Response => {
    if (!token) {
      return Response.json(
        {
          error: {
            code: "METRICS_DISABLED",
            message: "Metrics are not configured",
          },
        },
        { status: 503 },
      );
    }
    const viaTunnel =
      request.headers.has("cf-connecting-ip") || request.headers.has("cf-ray");
    const header = request.headers.get("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    const a = Buffer.from(presented);
    const b = Buffer.from(token);
    if (viaTunnel || a.length !== b.length || !timingSafeEqual(a, b)) {
      return Response.json(
        {
          error: {
            code: "METRICS_UNAUTHORIZED",
            message: "A valid token is required",
          },
        },
        { status: 401 },
      );
    }
    return new Response(renderMetrics(), {
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  };
}
