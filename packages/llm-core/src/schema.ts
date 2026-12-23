import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  CAPTURE_MODES,
  type ChatMessage,
  ENDPOINTS,
  type ModelInput,
  type ModelParams,
  RUN_STATUSES,
  SCORE_SOURCES,
  type Scorer,
  TRACE_SOURCES,
  TRACE_STATUSES,
} from "./contract";

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();
const textArray = (name: string) =>
  text(name).array().notNull().default(sql`'{}'::text[]`);

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  hash: text("hash").notNull().unique(),
  enabled: boolean("enabled").notNull().default(true),
  revokedAt: at("revoked_at"),
  expiresAt: at("expires_at"),
  models: textArray("models"),
  capture: text("capture", { enum: CAPTURE_MODES }).notNull().default("full"),
  priority: integer("priority").notNull().default(50),
  requestsPerMinute: integer("requests_per_minute"),
  tokensPerMinute: integer("tokens_per_minute"),
  requestsPerDay: integer("requests_per_day"),
  tokensPerDay: bigint("tokens_per_day", { mode: "number" }),
  tokensPerMonth: bigint("tokens_per_month", { mode: "number" }),
  maxConcurrent: integer("max_concurrent"),
  maxInputTokens: integer("max_input_tokens"),
  maxOutputTokens: integer("max_output_tokens"),
  tags: textArray("tags"),
  notes: text("notes").notNull().default(""),
  lastUsedAt: at("last_used_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Fixed UTC windows, bumped atomically by the gateway. */
export const usageCounters = pgTable(
  "usage_counters",
  {
    keyId: uuid("key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    window: text("window", { enum: ["minute", "day", "month"] }).notNull(),
    windowStart: at("window_start").notNull(),
    requests: integer("requests").notNull().default(0),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.keyId, t.window, t.windowStart] }),
    index("usage_counters_window_idx").on(t.window, t.windowStart),
  ],
);

export const models = pgTable("models", {
  id: text("id").primaryKey(),
  description: text("description").notNull().default(""),
  aliases: textArray("aliases"),
  enabled: boolean("enabled").notNull().default(true),
  revision: integer("revision").notNull().default(1),
  upstreamUrl: text("upstream_url").notNull(),
  upstreamModel: text("upstream_model").notNull(),
  upstreamKeyEnv: text("upstream_key_env"),
  contextWindow: integer("context_window").notNull(),
  maxOutputTokens: integer("max_output_tokens"),
  concurrency: integer("concurrency").notNull().default(1),
  maxQueue: integer("max_queue").notNull().default(20),
  queueTimeoutMs: integer("queue_timeout_ms").notNull().default(600_000),
  inputPrice: doublePrecision("input_price").notNull().default(0),
  cachedInputPrice: doublePrecision("cached_input_price").notNull().default(0),
  outputPrice: doublePrecision("output_price").notNull().default(0),
  defaultParams: jsonb("default_params")
    .$type<ModelParams>()
    .notNull()
    .default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Every saved configuration of a model; `models` holds the live one. */
export const modelRevisions = pgTable(
  "model_revisions",
  {
    modelId: text("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    config: jsonb("config").$type<ModelInput>().notNull(),
    note: text("note").notNull().default(""),
    actor: text("actor").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.modelId, t.revision] })],
);

export const traces = pgTable(
  "traces",
  {
    /** `tr_` + 24 characters; returned as `x-trace-id`. */
    id: text("id").primaryKey(),
    /** Null after the key is deleted; the name stays. */
    keyId: uuid("key_id").references(() => apiKeys.id, {
      onDelete: "set null",
    }),
    keyName: text("key_name").notNull(),
    modelId: text("model_id").notNull(),
    modelRevision: integer("model_revision"),
    endpoint: text("endpoint", { enum: ENDPOINTS }).notNull(),
    source: text("source", { enum: TRACE_SOURCES }).notNull().default("api"),
    status: text("status", { enum: TRACE_STATUSES }).notNull(),
    httpStatus: integer("http_status"),
    errorType: text("error_type"),
    errorMessage: text("error_message"),
    stream: boolean("stream").notNull().default(false),
    startedAt: at("started_at").notNull(),
    finishedAt: at("finished_at"),
    queueMs: integer("queue_ms"),
    /** From arrival, queueing included. */
    ttftMs: integer("ttft_ms"),
    durationMs: integer("duration_ms"),
    /** Total input, cached tokens included. */
    promptTokens: integer("prompt_tokens"),
    cachedTokens: integer("cached_tokens"),
    completionTokens: integer("completion_tokens"),
    promptMs: doublePrecision("prompt_ms"),
    predictedMs: doublePrecision("predicted_ms"),
    draftTokens: integer("draft_tokens"),
    draftAccepted: integer("draft_accepted"),
    /** What the tokens would cost at the model's prices, in USD. */
    cost: doublePrecision("cost"),
    finishReason: text("finish_reason"),
    toolNames: textArray("tool_names"),
    params: jsonb("params").$type<{ [key: string]: JsonValue }>(),
    /** `x-session-id`, or the client's own conversation id. */
    sessionId: text("session_id"),
    userId: text("user_id"),
    tags: textArray("tags"),
    metadata: jsonb("metadata").$type<{ [key: string]: JsonValue }>(),
    promptId: uuid("prompt_id"),
    promptVersion: integer("prompt_version"),
    evalRunId: uuid("eval_run_id"),
    userAgent: text("user_agent"),
    clientIp: text("client_ip"),
    /** First 300 characters; empty when capture is `metadata`. */
    inputPreview: text("input_preview").notNull().default(""),
    outputPreview: text("output_preview").notNull().default(""),
  },
  (t) => [
    index("traces_started_idx").on(t.startedAt.desc()),
    index("traces_key_idx").on(t.keyId, t.startedAt.desc()),
    index("traces_model_idx").on(t.modelId, t.startedAt.desc()),
    index("traces_status_idx").on(t.status, t.startedAt.desc()),
    index("traces_session_idx").on(t.sessionId, t.startedAt),
    index("traces_run_idx").on(t.evalRunId),
  ],
);

/** Apart from `traces` so it can expire sooner. */
export const tracePayloads = pgTable("trace_payloads", {
  traceId: text("trace_id")
    .primaryKey()
    .references(() => traces.id, { onDelete: "cascade" }),
  /** The body as the caller sent it. */
  request: jsonb("request").$type<JsonValue>().notNull(),
  /** The complete response; assembled from the chunks when streamed. */
  response: jsonb("response").$type<JsonValue>(),
  outputText: text("output_text").notNull().default(""),
  reasoningText: text("reasoning_text").notNull().default(""),
  toolCalls: jsonb("tool_calls")
    .$type<{ id: string | null; name: string; arguments: string }[]>()
    .notNull()
    .default([]),
  createdAt: createdAt(),
});

export const spans = pgTable(
  "spans",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    traceId: text("trace_id")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    /** `auth`, `limits`, `queue`, `prompt`, `reasoning`, `output`, `tool_call`. */
    name: text("name").notNull(),
    offsetMs: integer("offset_ms").notNull(),
    durationMs: integer("duration_ms").notNull(),
    attributes: jsonb("attributes")
      .$type<{ [key: string]: JsonValue }>()
      .notNull()
      .default({}),
  },
  (t) => [index("spans_trace_idx").on(t.traceId, t.offsetMs)],
);

export const scores = pgTable(
  "scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    traceId: text("trace_id")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    value: doublePrecision("value").notNull(),
    comment: text("comment"),
    source: text("source", { enum: SCORE_SOURCES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("scores_unique_idx").on(t.traceId, t.name, t.source)],
);

export const prompts = pgTable("prompts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  latestVersion: integer("latest_version").notNull().default(1),
  /** What a request naming the prompt without a version gets. */
  productionVersion: integer("production_version"),
  archivedAt: at("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const promptVersions = pgTable(
  "prompt_versions",
  {
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    messages: jsonb("messages").$type<ChatMessage[]>().notNull(),
    params: jsonb("params").$type<ModelParams>().notNull().default({}),
    modelId: text("model_id"),
    note: text("note").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.promptId, t.version] })],
);

export const datasets = pgTable("datasets", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const datasetItems = pgTable(
  "dataset_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    datasetId: uuid("dataset_id")
      .notNull()
      .references(() => datasets.id, { onDelete: "cascade" }),
    messages: jsonb("messages").$type<ChatMessage[]>().notNull(),
    variables: jsonb("variables")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    expected: text("expected"),
    sourceTraceId: text("source_trace_id"),
    createdAt: createdAt(),
  },
  (t) => [index("dataset_items_dataset_idx").on(t.datasetId, t.createdAt)],
);

export const evalRuns = pgTable(
  "eval_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    datasetId: uuid("dataset_id")
      .notNull()
      .references(() => datasets.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    modelRevision: integer("model_revision"),
    promptId: uuid("prompt_id"),
    promptVersion: integer("prompt_version"),
    params: jsonb("params").$type<ModelParams>().notNull().default({}),
    scorers: jsonb("scorers").$type<Scorer[]>().notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull().default("queued"),
    total: integer("total").notNull().default(0),
    completed: integer("completed").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Mean of each scorer, keyed by scorer label. */
    summary: jsonb("summary")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    error: text("error"),
    createdAt: createdAt(),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("eval_runs_status_idx").on(t.status, t.createdAt),
    foreignKey({
      columns: [t.promptId, t.promptVersion],
      foreignColumns: [promptVersions.promptId, promptVersions.version],
    }).onDelete("set null"),
  ],
);

export const evalResults = pgTable(
  "eval_results",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => evalRuns.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => datasetItems.id, { onDelete: "cascade" }),
    traceId: text("trace_id"),
    output: text("output").notNull().default(""),
    /** 0 to 1, keyed by scorer label. */
    scores: jsonb("scores")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    /** A judge's reasoning, keyed by scorer label. */
    comments: jsonb("comments")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.itemId] })],
);

/** One row per model every 15 seconds. Counters are the engine's own totals. */
export const samples = pgTable(
  "samples",
  {
    at: at("at").notNull(),
    modelId: text("model_id").notNull(),
    healthy: boolean("healthy").notNull(),
    running: integer("running").notNull(),
    queued: integer("queued").notNull(),
    promptTokensTotal: bigint("prompt_tokens_total", { mode: "number" }),
    cachedTokensTotal: bigint("cached_tokens_total", { mode: "number" }),
    predictedTokensTotal: bigint("predicted_tokens_total", { mode: "number" }),
    draftTokensTotal: bigint("draft_tokens_total", { mode: "number" }),
    draftAcceptedTotal: bigint("draft_accepted_total", { mode: "number" }),
    gpuUtilization: doublePrecision("gpu_utilization"),
    gpuMemoryUsedMb: doublePrecision("gpu_memory_used_mb"),
    gpuMemoryTotalMb: doublePrecision("gpu_memory_total_mb"),
    gpuTemperature: doublePrecision("gpu_temperature"),
    gpuPowerWatts: doublePrecision("gpu_power_watts"),
  },
  (t) => [primaryKey({ columns: [t.modelId, t.at] })],
);

/** One row, id 1. */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  paused: boolean("paused").notNull().default(false),
  payloadRetentionDays: integer("payload_retention_days").notNull().default(90),
  traceRetentionDays: integer("trace_retention_days").notNull().default(730),
  sampleRetentionDays: integer("sample_retention_days").notNull().default(90),
  updatedAt: updatedAt(),
});

export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: at("at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    /** `key.create`, `model.update`, … */
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    detail: jsonb("detail")
      .$type<{ [key: string]: JsonValue }>()
      .notNull()
      .default({}),
  },
  (t) => [index("audit_events_at_idx").on(t.at.desc())],
);
