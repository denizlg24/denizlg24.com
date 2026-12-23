import { z } from "zod";

export const ENDPOINTS = [
  "chat.completions",
  "completions",
  "responses",
  "messages",
] as const;
export const TRACE_STATUSES = [
  "queued",
  "running",
  "ok",
  "error",
  "cancelled",
  "rejected",
] as const;
export const TRACE_SOURCES = ["api", "playground", "eval"] as const;
export const CAPTURE_MODES = ["full", "metadata"] as const;
export const SCORE_SOURCES = ["human", "api", "evaluator"] as const;
export const RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;

export type Endpoint = (typeof ENDPOINTS)[number];
export type TraceStatus = (typeof TRACE_STATUSES)[number];
export type TraceSource = (typeof TRACE_SOURCES)[number];
export type CaptureMode = (typeof CAPTURE_MODES)[number];

const limit = z.number().int().positive().nullable();
const slug = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "Lowercase letters, digits, . _ -");
const tags = z.array(z.string().trim().min(1).max(40)).max(20);

/** Null means unlimited. */
export const keyLimitsSchema = z.object({
  requestsPerMinute: limit,
  tokensPerMinute: limit,
  requestsPerDay: limit,
  tokensPerDay: limit,
  tokensPerMonth: limit,
  maxConcurrent: limit,
  maxInputTokens: limit,
  maxOutputTokens: limit,
});
export type KeyLimits = z.infer<typeof keyLimitsSchema>;

export const apiKeyInputSchema = keyLimitsSchema.extend({
  name: z.string().trim().min(1).max(80),
  /** Empty allows every model. */
  models: z.array(slug).max(50),
  capture: z.enum(CAPTURE_MODES),
  /** Higher runs first when requests queue. */
  priority: z.number().int().min(0).max(100),
  expiresAt: z.coerce.date().nullable(),
  tags,
  notes: z.string().max(2000),
});
export type ApiKeyInput = z.infer<typeof apiKeyInputSchema>;

/** Merged under what the caller sends: a request's own value wins. */
export const modelParamsSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  top_k: z.number().int().min(0).optional(),
  min_p: z.number().min(0).max(1).optional(),
  presence_penalty: z.number().min(-2).max(2).optional(),
  frequency_penalty: z.number().min(-2).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  seed: z.number().int().optional(),
  enable_thinking: z.boolean().optional(),
});
export type ModelParams = z.infer<typeof modelParamsSchema>;

export const modelInputSchema = z.object({
  id: slug,
  description: z.string().max(500),
  aliases: z.array(z.string().trim().min(1).max(100)).max(20),
  enabled: z.boolean(),
  upstreamUrl: z.url({ protocol: /^https?$/ }),
  upstreamModel: z.string().trim().min(1).max(200),
  /** Name of the gateway environment variable holding the upstream key. */
  upstreamKeyEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*_API_KEY$/)
    .nullable(),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive().nullable(),
  concurrency: z.number().int().min(1).max(64),
  maxQueue: z.number().int().min(0).max(1000),
  queueTimeoutMs: z.number().int().min(1000).max(3_600_000),
  /** USD per million tokens, for comparing with a hosted model. */
  inputPrice: z.number().min(0),
  cachedInputPrice: z.number().min(0),
  outputPrice: z.number().min(0),
  defaultParams: modelParamsSchema,
});
export type ModelInput = z.infer<typeof modelInputSchema>;

export const chatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export const messagesSchema = z.array(chatMessageSchema).min(1).max(200);

export const promptVersionInputSchema = z.object({
  /** `{{name}}` marks a variable. */
  messages: messagesSchema,
  params: modelParamsSchema,
  modelId: slug.nullable(),
  note: z.string().max(500),
});
export const promptInputSchema = promptVersionInputSchema.extend({
  name: slug,
  description: z.string().max(500),
});

export const datasetInputSchema = z.object({
  name: slug,
  description: z.string().max(500),
});
export const datasetItemInputSchema = z.object({
  messages: messagesSchema,
  /** Prompt template variables, when a run uses a prompt. */
  variables: z.record(z.string(), z.string()),
  expected: z.string().nullable(),
});

export const scorerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), ignoreCase: z.boolean() }),
  z.object({ kind: z.literal("contains"), ignoreCase: z.boolean() }),
  z.object({ kind: z.literal("regex"), pattern: z.string().min(1).max(500) }),
  z.object({ kind: z.literal("json_valid") }),
  z.object({ kind: z.literal("json_equals") }),
  z.object({ kind: z.literal("max_latency"), ms: z.number().int().positive() }),
  z.object({
    kind: z.literal("judge"),
    criteria: z.string().trim().min(1).max(2000),
    modelId: slug,
  }),
]);
export type Scorer = z.infer<typeof scorerSchema>;

export const evalRunInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  datasetId: z.uuid(),
  modelId: slug,
  promptId: z.uuid().nullable(),
  promptVersion: z.number().int().positive().nullable(),
  params: modelParamsSchema,
  scorers: z.array(scorerSchema).min(1).max(10),
});
export type EvalRunInput = z.infer<typeof evalRunInputSchema>;

export const scoreInputSchema = z.object({
  name: slug,
  value: z.number().min(-1_000_000).max(1_000_000),
  comment: z.string().max(2000).nullable().default(null),
});

export const settingsSchema = z.object({
  /** New requests answer 503 with this set. */
  paused: z.boolean(),
  payloadRetentionDays: z.number().int().min(1).max(3650),
  traceRetentionDays: z.number().int().min(1).max(3650),
  sampleRetentionDays: z.number().int().min(1).max(3650),
});
export type Settings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS: Settings = {
  paused: false,
  payloadRetentionDays: 90,
  traceRetentionDays: 730,
  sampleRetentionDays: 90,
};

/** `GET /internal/state` on the gateway. */
export const gatewayStateSchema = z.object({
  startedAt: z.iso.datetime(),
  version: z.string(),
  models: z.array(
    z.object({
      id: z.string(),
      healthy: z.boolean(),
      checkedAt: z.iso.datetime().nullable(),
      error: z.string().nullable(),
      build: z.string().nullable(),
      running: z.number().int(),
      queued: z.number().int(),
    }),
  ),
  requests: z.array(
    z.object({
      traceId: z.string(),
      keyName: z.string(),
      modelId: z.string(),
      source: z.enum(TRACE_SOURCES),
      state: z.enum(["queued", "prompt", "generating"]),
      startedAt: z.iso.datetime(),
      position: z.number().int().nullable(),
      outputTokens: z.number().int(),
    }),
  ),
});
export type GatewayState = z.infer<typeof gatewayStateSchema>;
