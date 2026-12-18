import type { AuthVariables } from "@repo/cloud-core";
import {
  OBSERVABILITY_MAX_NAMES,
  OBSERVABILITY_MAX_ROWS,
  OBSERVABILITY_MAX_SERIES,
  type ObservabilityAlert,
  type ObservabilityLogStream,
  type ObservabilityRule,
  type ObservabilitySample,
  type ObservabilitySeries,
  type ObservabilitySilence,
  observabilityInstantQuerySchema,
  observabilityLabelNameSchema,
  observabilityLabelsQuerySchema,
  observabilityLogLabelsQuerySchema,
  observabilityLogLabelValuesQuerySchema,
  observabilityLogsQuerySchema,
  observabilityRangeQuerySchema,
  observabilitySeriesQuerySchema,
  observabilitySilenceInputSchema,
  parseObservabilityStep,
  parseObservabilityTime,
} from "@repo/schemas/cloud";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

export type ObservabilityFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface ObservabilityRoutesOptions {
  /** `PROMETHEUS_URL`; unset answers 503 on the routes that need it. */
  prometheusUrl: string | undefined;
  /** `LOKI_URL`. */
  lokiUrl: string | undefined;
  /** `ALERTMANAGER_URL`. */
  alertmanagerUrl: string | undefined;
  fetch?: ObservabilityFetch;
}

type Service = "prometheus" | "loki" | "alertmanager";

const ENV_NAME: Record<Service, string> = {
  prometheus: "PROMETHEUS_URL",
  loki: "LOKI_URL",
  alertmanager: "ALERTMANAGER_URL",
};

/** Autocomplete rides on these, so they fail fast instead of hanging a keystroke. */
const SUGGEST_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS = 15_000;
const LOGS_TIMEOUT_MS = 20_000;
const MANAGE_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_BYTES = 16 * 1_024 * 1_024;
const DEFAULT_LOG_WINDOW_MS = 60 * 60 * 1_000;

type ErrorStatus = 400 | 404 | 502 | 503 | 504;

class UpstreamError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const labelSet = z.record(z.string(), z.string());
const stringList = z.array(z.string());

function promResponse<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    warnings: z.array(z.string()).optional(),
  });
}

const promRangeData = z.object({
  result: z.array(
    z.object({
      metric: labelSet,
      values: z.array(z.tuple([z.number(), z.string()])),
    }),
  ),
});

const promInstantData = z.discriminatedUnion("resultType", [
  z.object({
    resultType: z.literal("vector"),
    result: z.array(
      z.object({ metric: labelSet, value: z.tuple([z.number(), z.string()]) }),
    ),
  }),
  z.object({
    resultType: z.literal("matrix"),
    result: z.array(
      z.object({
        metric: labelSet,
        values: z.array(z.tuple([z.number(), z.string()])),
      }),
    ),
  }),
  z.object({
    resultType: z.literal("scalar"),
    result: z.tuple([z.number(), z.string()]),
  }),
  z.object({ resultType: z.literal("string"), result: z.unknown() }),
]);

const lokiQueryData = z.discriminatedUnion("resultType", [
  z.object({
    resultType: z.literal("streams"),
    result: z.array(
      z.object({
        stream: labelSet,
        values: z.array(
          z.tuple([z.string().regex(/^\d+$/), z.string()]).rest(z.unknown()),
        ),
      }),
    ),
  }),
  z.object({
    resultType: z.enum(["matrix", "vector", "scalar"]),
    result: z.unknown(),
  }),
]);

const alertmanagerAlerts = z.array(
  z.object({
    fingerprint: z.string(),
    labels: labelSet,
    annotations: labelSet,
    startsAt: z.string(),
    endsAt: z.string(),
    status: z.object({
      state: z.enum(["active", "suppressed", "unprocessed"]),
      silencedBy: stringList,
      inhibitedBy: stringList,
    }),
  }),
);

const alertmanagerSilence = z.object({
  id: z.string(),
  status: z.object({ state: z.enum(["active", "pending", "expired"]) }),
  comment: z.string(),
  createdBy: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  matchers: z.array(
    z.object({
      name: z.string(),
      value: z.string(),
      isRegex: z.boolean(),
      isEqual: z.boolean().optional(),
    }),
  ),
});

const promRules = z.object({
  groups: z.array(
    z.object({
      name: z.string(),
      file: z.string(),
      interval: z.number(),
      lastEvaluation: z.string().optional(),
      rules: z.array(
        z.object({
          type: z.enum(["alerting", "recording"]),
          name: z.string(),
          query: z.string(),
          duration: z.number().optional(),
          state: z.enum(["inactive", "pending", "firing"]).optional(),
          health: z.enum(["ok", "err", "unknown"]),
          lastError: z.string().optional(),
          lastEvaluation: z.string().optional(),
          evaluationTime: z.number().optional(),
          labels: labelSet.optional(),
          annotations: labelSet.optional(),
          alerts: z.array(z.unknown()).optional(),
        }),
      ),
    }),
  ),
});

const promTargets = z.object({
  activeTargets: z.array(
    z.object({
      labels: labelSet,
      scrapePool: z.string(),
      scrapeUrl: z.string(),
      lastError: z.string(),
      lastScrape: z.string(),
      lastScrapeDuration: z.number(),
      health: z.enum(["up", "down", "unknown"]),
    }),
  ),
});

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function messageOf(text: string): string {
  try {
    const parsed = z.object({ error: z.string() }).safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data.error;
    const bare = z.string().safeParse(JSON.parse(text));
    if (bare.success) return bare.data;
  } catch {
    // Loki and Alertmanager answer some errors as plain text.
  }
  return text.trim().slice(0, 500);
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_UPSTREAM_BYTES) {
      await reader.cancel();
      throw new UpstreamError(
        502,
        "UPSTREAM_TOO_LARGE",
        "The answer is too large; narrow the query",
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function toIso(value: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new UpstreamError(502, "UPSTREAM_INVALID", `Bad timestamp: ${value}`);
  }
  return new Date(parsed).toISOString();
}

/** Prometheus reports "never" as the zero time. */
function toIsoOrNull(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed) || parsed < Date.UTC(2000, 0, 1)) return null;
  return new Date(parsed).toISOString();
}

function seconds(ms: number): string {
  return String(ms / 1_000);
}

function nanoseconds(ms: number): string {
  return (BigInt(ms) * 1_000_000n).toString();
}

function cap<T>(items: T[], limit: number): { items: T[]; truncated: boolean } {
  return { items: items.slice(0, limit), truncated: items.length > limit };
}

export function observabilityRoutes(options: ObservabilityRoutesOptions) {
  const app = new Hono<{ Variables: AuthVariables }>();
  const doFetch: ObservabilityFetch = options.fetch ?? fetch;
  const urls: Record<Service, string | undefined> = {
    prometheus: options.prometheusUrl,
    loki: options.lokiUrl,
    alertmanager: options.alertmanagerUrl,
  };

  function notConfigured(service: Service): UpstreamError {
    return new UpstreamError(
      503,
      "OBSERVABILITY_NOT_CONFIGURED",
      `${ENV_NAME[service]} is not set`,
    );
  }

  async function send(
    service: Service,
    request: {
      method?: "GET" | "POST" | "DELETE";
      path: string;
      params?: Array<[string, string]>;
      body?: object;
      timeoutMs: number;
    },
  ): Promise<string> {
    const base = urls[service];
    if (!base) throw notConfigured(service);
    const url = new URL(base.replace(/\/+$/, "") + request.path);
    for (const [key, value] of request.params ?? []) {
      url.searchParams.append(key, value);
    }
    let response: Response;
    let text: string;
    try {
      response = await doFetch(url.toString(), {
        method: request.method ?? "GET",
        headers: request.body ? { "Content-Type": "application/json" } : {},
        body: request.body ? JSON.stringify(request.body) : undefined,
        signal: AbortSignal.timeout(request.timeoutMs),
      });
      text = await readCapped(response);
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new UpstreamError(
          504,
          "UPSTREAM_TIMEOUT",
          `${service} timed out`,
        );
      }
      throw new UpstreamError(
        502,
        "UPSTREAM_UNREACHABLE",
        `${service} is unreachable`,
      );
    }
    if (response.ok) return text;
    const message = messageOf(text);
    if (response.status === 400 || response.status === 422) {
      throw new UpstreamError(400, "INVALID_QUERY", message);
    }
    if (response.status === 404) {
      throw new UpstreamError(404, "NOT_FOUND", message);
    }
    throw new UpstreamError(
      502,
      "UPSTREAM_FAILED",
      `${service} answered ${response.status}: ${message}`,
    );
  }

  async function fetchJson<T extends z.ZodType>(
    service: Service,
    request: Parameters<typeof send>[1],
    schema: T,
  ): Promise<z.infer<T>> {
    const text = await send(service, request);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new UpstreamError(
        502,
        "UPSTREAM_INVALID",
        `${service} returned an unexpected answer`,
      );
    }
    return parsed.data;
  }

  function invalid(error: z.ZodError): UpstreamError {
    return new UpstreamError(
      400,
      "INVALID_REQUEST",
      error.issues[0]?.message ?? "Invalid request",
    );
  }

  function validate<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error);
    return parsed.data;
  }

  async function respond(
    context: Context,
    service: Service,
    work: () => Promise<unknown>,
    status: 200 | 201 = 200,
  ) {
    try {
      if (!urls[service]) throw notConfigured(service);
      return context.json({ data: await work() }, status);
    } catch (error) {
      if (error instanceof UpstreamError) {
        return context.json(errorBody(error.code, error.message), error.status);
      }
      throw error;
    }
  }

  function timeParams(
    window: { start?: string; end?: string },
    format: (ms: number) => string,
  ): Array<[string, string]> {
    const params: Array<[string, string]> = [];
    for (const key of ["start", "end"] as const) {
      const value = window[key];
      const ms = value === undefined ? null : parseObservabilityTime(value);
      if (ms !== null) params.push([key, format(ms)]);
    }
    return params;
  }

  function matchParams(match: string[]): Array<[string, string]> {
    return match.map((selector): [string, string] => ["match[]", selector]);
  }

  function matchOf(context: Context): string[] {
    return [
      ...(context.req.queries("match[]") ?? []),
      ...(context.req.queries("match") ?? []),
    ];
  }

  const point = (pair: readonly [number, string]) => ({
    ts: Math.round(pair[0] * 1_000),
    value: Number(pair[1]),
  });

  app.get("/query", (context) =>
    respond(context, "prometheus", async () => {
      const input = validate(observabilityInstantQuerySchema, {
        query: context.req.query("query"),
        time: context.req.query("time"),
      });
      const time =
        input.time === undefined ? null : parseObservabilityTime(input.time);
      const body = await fetchJson(
        "prometheus",
        {
          path: "/api/v1/query",
          params: [
            ["query", input.query],
            ...(time === null
              ? []
              : [["time", seconds(time)] as [string, string]]),
          ],
          timeoutMs: QUERY_TIMEOUT_MS,
        },
        promResponse(promInstantData),
      );
      const samples: ObservabilitySample[] = [];
      const data = body.data;
      if (data.resultType === "vector") {
        for (const entry of data.result) {
          samples.push({ metric: entry.metric, ...point(entry.value) });
        }
      } else if (data.resultType === "matrix") {
        for (const entry of data.result) {
          const last = entry.values.at(-1);
          if (last) samples.push({ metric: entry.metric, ...point(last) });
        }
      } else if (data.resultType === "scalar") {
        samples.push({ metric: {}, ...point(data.result) });
      }
      const finite = samples.filter((sample) => Number.isFinite(sample.value));
      const bounded = cap(finite, OBSERVABILITY_MAX_SERIES);
      return {
        samples: bounded.items,
        warnings: body.warnings ?? [],
        truncated: bounded.truncated,
      };
    }),
  );

  app.get("/query_range", (context) =>
    respond(context, "prometheus", async () => {
      const input = validate(observabilityRangeQuerySchema, {
        query: context.req.query("query"),
        start: context.req.query("start"),
        end: context.req.query("end"),
        step: context.req.query("step"),
      });
      const start = parseObservabilityTime(input.start) ?? 0;
      const end = parseObservabilityTime(input.end) ?? 0;
      const step = parseObservabilityStep(input.step) ?? 1;
      const body = await fetchJson(
        "prometheus",
        {
          path: "/api/v1/query_range",
          params: [
            ["query", input.query],
            ["start", seconds(start)],
            ["end", seconds(end)],
            ["step", String(step)],
          ],
          timeoutMs: QUERY_TIMEOUT_MS,
        },
        promResponse(promRangeData),
      );
      const bounded = cap(body.data.result, OBSERVABILITY_MAX_SERIES);
      const series: ObservabilitySeries[] = bounded.items.map((entry) => ({
        metric: entry.metric,
        points: entry.values
          .map(point)
          .filter((candidate) => Number.isFinite(candidate.value)),
      }));
      return {
        series,
        warnings: body.warnings ?? [],
        truncated: bounded.truncated,
      };
    }),
  );

  app.get("/labels", (context) =>
    respond(context, "prometheus", async () => {
      const input = validate(observabilityLabelsQuerySchema, {
        match: matchOf(context),
        start: context.req.query("start"),
        end: context.req.query("end"),
      });
      const body = await fetchJson(
        "prometheus",
        {
          path: "/api/v1/labels",
          params: [
            ...matchParams(input.match),
            ...timeParams(input, seconds),
            ["limit", String(OBSERVABILITY_MAX_NAMES + 1)],
          ],
          timeoutMs: SUGGEST_TIMEOUT_MS,
        },
        promResponse(stringList),
      );
      const bounded = cap(body.data, OBSERVABILITY_MAX_NAMES);
      return { names: bounded.items, truncated: bounded.truncated };
    }),
  );

  app.get("/label/:name/values", (context) =>
    respond(context, "prometheus", async () => {
      const name = validate(
        observabilityLabelNameSchema,
        context.req.param("name"),
      );
      const input = validate(observabilityLabelsQuerySchema, {
        match: matchOf(context),
        start: context.req.query("start"),
        end: context.req.query("end"),
      });
      const body = await fetchJson(
        "prometheus",
        {
          path: `/api/v1/label/${encodeURIComponent(name)}/values`,
          params: [
            ...matchParams(input.match),
            ...timeParams(input, seconds),
            ["limit", String(OBSERVABILITY_MAX_NAMES + 1)],
          ],
          timeoutMs: SUGGEST_TIMEOUT_MS,
        },
        promResponse(stringList),
      );
      const bounded = cap(body.data, OBSERVABILITY_MAX_NAMES);
      return { names: bounded.items, truncated: bounded.truncated };
    }),
  );

  app.get("/series", (context) =>
    respond(context, "prometheus", async () => {
      const input = validate(observabilitySeriesQuerySchema, {
        match: matchOf(context),
        start: context.req.query("start"),
        end: context.req.query("end"),
      });
      const body = await fetchJson(
        "prometheus",
        {
          path: "/api/v1/series",
          params: [
            ...matchParams(input.match),
            ...timeParams(input, seconds),
            ["limit", String(OBSERVABILITY_MAX_SERIES + 1)],
          ],
          timeoutMs: SUGGEST_TIMEOUT_MS,
        },
        promResponse(z.array(labelSet)),
      );
      const bounded = cap(body.data, OBSERVABILITY_MAX_SERIES);
      return { series: bounded.items, truncated: bounded.truncated };
    }),
  );

  app.get("/logs", (context) =>
    respond(context, "loki", async () => {
      const input = validate(observabilityLogsQuerySchema, {
        query: context.req.query("query"),
        start: context.req.query("start"),
        end: context.req.query("end"),
        limit: context.req.query("limit"),
        direction: context.req.query("direction"),
      });
      const end =
        (input.end ? parseObservabilityTime(input.end) : null) ?? Date.now();
      const start =
        (input.start ? parseObservabilityTime(input.start) : null) ??
        end - DEFAULT_LOG_WINDOW_MS;
      if (end <= start) {
        throw new UpstreamError(
          400,
          "INVALID_REQUEST",
          "end must be after start",
        );
      }
      const body = await fetchJson(
        "loki",
        {
          path: "/loki/api/v1/query_range",
          params: [
            ["query", input.query],
            ["start", nanoseconds(start)],
            ["end", nanoseconds(end)],
            ["limit", String(input.limit)],
            ["direction", input.direction],
          ],
          timeoutMs: LOGS_TIMEOUT_MS,
        },
        z.object({ data: lokiQueryData }),
      );
      const { data } = body;
      if (data.resultType !== "streams") {
        throw new UpstreamError(
          400,
          "INVALID_QUERY",
          "Expected a log query that returns lines, not a metric query",
        );
      }
      let count = 0;
      const streams: ObservabilityLogStream[] = data.result.map((stream) => ({
        labels: stream.stream,
        entries: stream.values.map(([tsNs, line]) => {
          count += 1;
          return { ts: Number(BigInt(tsNs) / 1_000_000n), tsNs, line };
        }),
      }));
      return { streams, count };
    }),
  );

  app.get("/logs/labels", (context) =>
    respond(context, "loki", async () => {
      const input = validate(observabilityLogLabelsQuerySchema, {
        start: context.req.query("start"),
        end: context.req.query("end"),
      });
      const body = await fetchJson(
        "loki",
        {
          path: "/loki/api/v1/labels",
          params: timeParams(input, nanoseconds),
          timeoutMs: SUGGEST_TIMEOUT_MS,
        },
        z.object({ data: stringList }),
      );
      const bounded = cap(body.data, OBSERVABILITY_MAX_NAMES);
      return { names: bounded.items, truncated: bounded.truncated };
    }),
  );

  app.get("/logs/label/:name/values", (context) =>
    respond(context, "loki", async () => {
      const name = validate(
        observabilityLabelNameSchema,
        context.req.param("name"),
      );
      const input = validate(observabilityLogLabelValuesQuerySchema, {
        query: context.req.query("query"),
        start: context.req.query("start"),
        end: context.req.query("end"),
      });
      const body = await fetchJson(
        "loki",
        {
          path: `/loki/api/v1/label/${encodeURIComponent(name)}/values`,
          params: [
            ...timeParams(input, nanoseconds),
            ...(input.query
              ? [["query", input.query] as [string, string]]
              : []),
          ],
          timeoutMs: SUGGEST_TIMEOUT_MS,
        },
        z.object({ data: stringList }),
      );
      const bounded = cap(body.data, OBSERVABILITY_MAX_NAMES);
      return { names: bounded.items, truncated: bounded.truncated };
    }),
  );

  const toAlert = (
    raw: z.infer<typeof alertmanagerAlerts>[number],
  ): ObservabilityAlert => {
    const name = raw.labels.alertname ?? "Alert";
    return {
      fingerprint: raw.fingerprint,
      name,
      severity: raw.labels.severity ?? null,
      state: raw.status.state,
      startsAt: toIso(raw.startsAt),
      endsAt: toIso(raw.endsAt),
      summary: raw.annotations.summary ?? name,
      labels: raw.labels,
      annotations: raw.annotations,
      silencedBy: raw.status.silencedBy,
      inhibitedBy: raw.status.inhibitedBy,
    };
  };

  const toSilence = (
    raw: z.infer<typeof alertmanagerSilence>,
  ): ObservabilitySilence => ({
    id: raw.id,
    matchers: raw.matchers.map((matcher) => ({
      name: matcher.name,
      value: matcher.value,
      isRegex: matcher.isRegex,
      isEqual: matcher.isEqual ?? true,
    })),
    createdBy: raw.createdBy,
    comment: raw.comment,
    startsAt: toIso(raw.startsAt),
    endsAt: toIso(raw.endsAt),
    status: raw.status.state,
  });

  app.get("/alerts", (context) =>
    respond(context, "alertmanager", async () => {
      const raw = await fetchJson(
        "alertmanager",
        { path: "/api/v2/alerts", timeoutMs: MANAGE_TIMEOUT_MS },
        alertmanagerAlerts,
      );
      const alerts = raw
        .map(toAlert)
        .sort(
          (a, b) =>
            Number(b.state === "active") - Number(a.state === "active") ||
            b.startsAt.localeCompare(a.startsAt),
        );
      const bounded = cap(alerts, OBSERVABILITY_MAX_ROWS);
      return { alerts: bounded.items, truncated: bounded.truncated };
    }),
  );

  const SILENCE_ORDER = { active: 0, pending: 1, expired: 2 } as const;

  app.get("/silences", (context) =>
    respond(context, "alertmanager", async () => {
      const raw = await fetchJson(
        "alertmanager",
        { path: "/api/v2/silences", timeoutMs: MANAGE_TIMEOUT_MS },
        z.array(alertmanagerSilence),
      );
      const silences = raw
        .map(toSilence)
        .sort(
          (a, b) =>
            SILENCE_ORDER[a.status] - SILENCE_ORDER[b.status] ||
            b.endsAt.localeCompare(a.endsAt),
        );
      const bounded = cap(silences, OBSERVABILITY_MAX_ROWS);
      return { silences: bounded.items, truncated: bounded.truncated };
    }),
  );

  app.post("/silences", (context) =>
    respond(
      context,
      "alertmanager",
      async () => {
        const body = await context.req.json().catch(() => null);
        const input = validate(observabilitySilenceInputSchema, body);
        const created = await fetchJson(
          "alertmanager",
          {
            method: "POST",
            path: "/api/v2/silences",
            body: {
              matchers: input.matchers,
              startsAt: input.startsAt ?? new Date().toISOString(),
              endsAt: input.endsAt,
              createdBy: context.get("user").username,
              comment: input.comment,
            },
            timeoutMs: MANAGE_TIMEOUT_MS,
          },
          z.object({ silenceID: z.string() }),
        );
        const silence = await fetchJson(
          "alertmanager",
          {
            path: `/api/v2/silence/${encodeURIComponent(created.silenceID)}`,
            timeoutMs: MANAGE_TIMEOUT_MS,
          },
          alertmanagerSilence,
        );
        return { silence: toSilence(silence) };
      },
      201,
    ),
  );

  app.delete("/silences/:id", (context) =>
    respond(context, "alertmanager", async () => {
      const id = validate(z.uuid(), context.req.param("id"));
      try {
        await send("alertmanager", {
          method: "DELETE",
          path: `/api/v2/silence/${id}`,
          timeoutMs: MANAGE_TIMEOUT_MS,
        });
      } catch (error) {
        if (error instanceof UpstreamError && error.status === 404) {
          throw new UpstreamError(404, "SILENCE_NOT_FOUND", "No such silence");
        }
        throw error;
      }
      return { id };
    }),
  );

  app.get("/rules", (context) =>
    respond(context, "prometheus", async () => {
      const body = await fetchJson(
        "prometheus",
        { path: "/api/v1/rules", timeoutMs: MANAGE_TIMEOUT_MS },
        promResponse(promRules),
      );
      return {
        groups: body.data.groups.map((group) => ({
          name: group.name,
          file: group.file,
          interval: group.interval,
          lastEvaluation: toIsoOrNull(group.lastEvaluation),
          rules: group.rules.map(
            (rule): ObservabilityRule => ({
              type: rule.type,
              name: rule.name,
              query: rule.query,
              duration: rule.duration ?? 0,
              state:
                rule.type === "alerting" ? (rule.state ?? "inactive") : null,
              health: rule.health,
              lastError: rule.lastError || null,
              lastEvaluation: toIsoOrNull(rule.lastEvaluation),
              evaluationTime: rule.evaluationTime ?? 0,
              labels: rule.labels ?? {},
              annotations: rule.annotations ?? {},
              activeAlerts: rule.alerts?.length ?? 0,
            }),
          ),
        })),
      };
    }),
  );

  app.get("/targets", (context) =>
    respond(context, "prometheus", async () => {
      const body = await fetchJson(
        "prometheus",
        {
          path: "/api/v1/targets",
          params: [["state", "active"]],
          timeoutMs: MANAGE_TIMEOUT_MS,
        },
        promResponse(promTargets),
      );
      const targets = body.data.activeTargets
        .map((target) => ({
          job: target.labels.job ?? target.scrapePool,
          instance: target.labels.instance ?? target.scrapeUrl,
          health: target.health,
          scrapeUrl: target.scrapeUrl,
          lastScrape: toIsoOrNull(target.lastScrape),
          scrapeDuration: target.lastScrapeDuration,
          lastError: target.lastError || null,
          labels: target.labels,
        }))
        .sort(
          (a, b) =>
            a.job.localeCompare(b.job) || a.instance.localeCompare(b.instance),
        );
      const bounded = cap(targets, OBSERVABILITY_MAX_ROWS);
      return { targets: bounded.items, truncated: bounded.truncated };
    }),
  );

  return app;
}
