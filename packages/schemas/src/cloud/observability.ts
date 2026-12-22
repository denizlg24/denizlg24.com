import { z } from "zod";

import { cloudDateTimeSchema } from "./common";

export const OBSERVABILITY_MAX_POINTS = 1_000;
export const OBSERVABILITY_MAX_SERIES = 200;
export const OBSERVABILITY_MAX_NAMES = 1_000;
export const OBSERVABILITY_MAX_LOG_LINES = 2_000;
export const OBSERVABILITY_DEFAULT_LOG_LINES = 500;
export const OBSERVABILITY_MAX_ROWS = 500;

const UNIX_SECONDS = /^\d{1,12}(\.\d{1,9})?$/;

/**
 * Epoch milliseconds for a unix-seconds number or an RFC 3339 / ISO 8601
 * timestamp, null for anything else. Both are what Prometheus and Loki accept,
 * so the editor can pass its own input through.
 */
export function parseObservabilityTime(value: string): number | null {
  const trimmed = value.trim();
  if (UNIX_SECONDS.test(trimmed)) return Math.round(Number(trimmed) * 1_000);
  if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

const STEP = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)?$/;
const STEP_UNIT_SECONDS: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 3_600,
  d: 86_400,
  w: 604_800,
};

/** Seconds for `15`, `0.5`, `30s`, `5m`; null when it is not a positive step. */
export function parseObservabilityStep(value: string): number | null {
  const match = STEP.exec(value.trim());
  if (!match) return null;
  const seconds = Number(match[1]) * (STEP_UNIT_SECONDS[match[2] ?? "s"] ?? 1);
  return seconds > 0 ? seconds : null;
}

export const observabilityTimeSchema = z
  .string()
  .max(64)
  .refine((value) => parseObservabilityTime(value) !== null, {
    message: "Expected unix seconds or an RFC 3339 timestamp",
  });

const queryTextSchema = z.string().trim().min(1).max(8_192);
const nameSchema = z.string().min(1).max(256);
const matchSchema = z.array(z.string().min(1).max(2_048)).max(20);

export const observabilityInstantQuerySchema = z.object({
  query: queryTextSchema,
  time: observabilityTimeSchema.optional(),
});
export type ObservabilityInstantQuery = z.infer<
  typeof observabilityInstantQuerySchema
>;

export const observabilityRangeQuerySchema = z
  .object({
    query: queryTextSchema,
    start: observabilityTimeSchema,
    end: observabilityTimeSchema,
    step: z
      .string()
      .max(32)
      .refine((value) => parseObservabilityStep(value) !== null, {
        message: "Expected a positive step in seconds or a duration like 30s",
      }),
  })
  .superRefine((value, context) => {
    const start = parseObservabilityTime(value.start);
    const end = parseObservabilityTime(value.end);
    const step = parseObservabilityStep(value.step);
    if (start === null || end === null || step === null) return;
    if (end <= start) {
      context.addIssue({
        code: "custom",
        path: ["end"],
        message: "end must be after start",
      });
      return;
    }
    const minimum = (end - start) / 1_000 / OBSERVABILITY_MAX_POINTS;
    if (step < minimum) {
      context.addIssue({
        code: "custom",
        path: ["step"],
        message: `step must be at least ${minimum}s for this range (at most ${OBSERVABILITY_MAX_POINTS} steps per series)`,
      });
    }
  });
export type ObservabilityRangeQuery = z.infer<
  typeof observabilityRangeQuerySchema
>;

export const observabilityLabelsQuerySchema = z.object({
  match: matchSchema.default([]),
  start: observabilityTimeSchema.optional(),
  end: observabilityTimeSchema.optional(),
});
export type ObservabilityLabelsQuery = z.infer<
  typeof observabilityLabelsQuerySchema
>;

export const observabilityLabelNameSchema = nameSchema;

export const observabilitySeriesQuerySchema = z.object({
  match: matchSchema.min(1),
  start: observabilityTimeSchema.optional(),
  end: observabilityTimeSchema.optional(),
});
export type ObservabilitySeriesQuery = z.infer<
  typeof observabilitySeriesQuerySchema
>;

export const observabilityLogsQuerySchema = z.object({
  query: queryTextSchema,
  start: observabilityTimeSchema.optional(),
  end: observabilityTimeSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(OBSERVABILITY_MAX_LOG_LINES)
    .default(OBSERVABILITY_DEFAULT_LOG_LINES),
  direction: z.enum(["backward", "forward"]).default("backward"),
});
export type ObservabilityLogsQuery = z.infer<
  typeof observabilityLogsQuerySchema
>;

export const observabilityLogLabelsQuerySchema = z.object({
  start: observabilityTimeSchema.optional(),
  end: observabilityTimeSchema.optional(),
});
export type ObservabilityLogLabelsQuery = z.infer<
  typeof observabilityLogLabelsQuerySchema
>;

export const observabilityLogLabelValuesQuerySchema =
  observabilityLogLabelsQuerySchema.extend({
    query: queryTextSchema.optional(),
  });
export type ObservabilityLogLabelValuesQuery = z.infer<
  typeof observabilityLogLabelValuesQuerySchema
>;

const labelSetSchema = z.record(z.string(), z.string());

export const observabilityPointSchema = z.object({
  /** Epoch milliseconds. */
  ts: z.number(),
  value: z.number(),
});
export type ObservabilityPoint = z.infer<typeof observabilityPointSchema>;

export const observabilitySeriesSchema = z.object({
  metric: labelSetSchema,
  points: z.array(observabilityPointSchema),
});
export type ObservabilitySeries = z.infer<typeof observabilitySeriesSchema>;

export const observabilityRangeResultSchema = z.object({
  series: z.array(observabilitySeriesSchema),
  warnings: z.array(z.string()),
  /** More series matched than the cap; the first ones are returned. */
  truncated: z.boolean(),
});
export type ObservabilityRangeResult = z.infer<
  typeof observabilityRangeResultSchema
>;

export const observabilitySampleSchema = z.object({
  metric: labelSetSchema,
  value: z.number(),
  /** Epoch milliseconds. */
  ts: z.number(),
});
export type ObservabilitySample = z.infer<typeof observabilitySampleSchema>;

export const observabilityInstantResultSchema = z.object({
  samples: z.array(observabilitySampleSchema),
  warnings: z.array(z.string()),
  truncated: z.boolean(),
});
export type ObservabilityInstantResult = z.infer<
  typeof observabilityInstantResultSchema
>;

export const observabilityNamesResultSchema = z.object({
  names: z.array(z.string()),
  truncated: z.boolean(),
});
export type ObservabilityNamesResult = z.infer<
  typeof observabilityNamesResultSchema
>;

export const observabilitySeriesListResultSchema = z.object({
  series: z.array(labelSetSchema),
  truncated: z.boolean(),
});
export type ObservabilitySeriesListResult = z.infer<
  typeof observabilitySeriesListResultSchema
>;

export const observabilityLogEntrySchema = z.object({
  /** Epoch milliseconds. */
  ts: z.number(),
  /** Nanosecond timestamp as Loki reports it, for paging past the last entry. */
  tsNs: z.string(),
  line: z.string(),
});
export type ObservabilityLogEntry = z.infer<typeof observabilityLogEntrySchema>;

export const observabilityLogStreamSchema = z.object({
  labels: labelSetSchema,
  entries: z.array(observabilityLogEntrySchema),
});
export type ObservabilityLogStream = z.infer<
  typeof observabilityLogStreamSchema
>;

export const observabilityLogsResultSchema = z.object({
  streams: z.array(observabilityLogStreamSchema),
  /** Total entries across streams; never above the requested `limit`. */
  count: z.number().int().nonnegative(),
});
export type ObservabilityLogsResult = z.infer<
  typeof observabilityLogsResultSchema
>;

export const observabilityAlertStateSchema = z.enum([
  "active",
  "suppressed",
  "unprocessed",
]);
export type ObservabilityAlertState = z.infer<
  typeof observabilityAlertStateSchema
>;

export const observabilityAlertSchema = z.object({
  fingerprint: z.string(),
  name: z.string(),
  severity: z.string().nullable(),
  state: observabilityAlertStateSchema,
  startsAt: cloudDateTimeSchema,
  endsAt: cloudDateTimeSchema.nullable(),
  summary: z.string(),
  labels: labelSetSchema,
  annotations: labelSetSchema,
  silencedBy: z.array(z.string()),
  inhibitedBy: z.array(z.string()),
});
export type ObservabilityAlert = z.infer<typeof observabilityAlertSchema>;

export const observabilityAlertsResultSchema = z.object({
  alerts: z.array(observabilityAlertSchema),
  truncated: z.boolean(),
});
export type ObservabilityAlertsResult = z.infer<
  typeof observabilityAlertsResultSchema
>;

export const observabilityMatcherSchema = z.object({
  name: z.string().min(1).max(256),
  value: z.string().max(2_048),
  isRegex: z.boolean().default(false),
  isEqual: z.boolean().default(true),
});
export type ObservabilityMatcher = z.infer<typeof observabilityMatcherSchema>;

export const observabilitySilenceStatusSchema = z.enum([
  "active",
  "pending",
  "expired",
]);
export type ObservabilitySilenceStatus = z.infer<
  typeof observabilitySilenceStatusSchema
>;

export const observabilitySilenceSchema = z.object({
  id: z.string(),
  matchers: z.array(observabilityMatcherSchema),
  createdBy: z.string(),
  comment: z.string(),
  startsAt: cloudDateTimeSchema,
  endsAt: cloudDateTimeSchema,
  status: observabilitySilenceStatusSchema,
});
export type ObservabilitySilence = z.infer<typeof observabilitySilenceSchema>;

export const observabilitySilencesResultSchema = z.object({
  silences: z.array(observabilitySilenceSchema),
  truncated: z.boolean(),
});
export type ObservabilitySilencesResult = z.infer<
  typeof observabilitySilencesResultSchema
>;

export const OBSERVABILITY_MAX_SILENCE_DAYS = 365;

export const observabilitySilenceInputSchema = z
  .object({
    matchers: z.array(observabilityMatcherSchema).min(1).max(20),
    /** Defaults to now. */
    startsAt: cloudDateTimeSchema.optional(),
    endsAt: cloudDateTimeSchema,
    comment: z.string().trim().min(1).max(1_024),
  })
  .superRefine((value, context) => {
    const start = value.startsAt ? Date.parse(value.startsAt) : Date.now();
    const end = Date.parse(value.endsAt);
    if (end <= start) {
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "endsAt must be after startsAt",
      });
    } else if (end - start > OBSERVABILITY_MAX_SILENCE_DAYS * 86_400_000) {
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: `A silence lasts at most ${OBSERVABILITY_MAX_SILENCE_DAYS} days`,
      });
    }
  });
export type ObservabilitySilenceInput = z.infer<
  typeof observabilitySilenceInputSchema
>;

export const observabilityRuleStateSchema = z.enum([
  "inactive",
  "pending",
  "firing",
]);
export const observabilityRuleHealthSchema = z.enum(["ok", "err", "unknown"]);

export const observabilityRuleSchema = z.object({
  type: z.enum(["alerting", "recording"]),
  name: z.string(),
  query: z.string(),
  /** Seconds the condition must hold; 0 for recording rules. */
  duration: z.number().nonnegative(),
  /** Null for recording rules. */
  state: observabilityRuleStateSchema.nullable(),
  health: observabilityRuleHealthSchema,
  lastError: z.string().nullable(),
  lastEvaluation: cloudDateTimeSchema.nullable(),
  /** Seconds the last evaluation took. */
  evaluationTime: z.number().nonnegative(),
  labels: labelSetSchema,
  annotations: labelSetSchema,
  activeAlerts: z.number().int().nonnegative(),
});
export type ObservabilityRule = z.infer<typeof observabilityRuleSchema>;

export const observabilityRuleGroupSchema = z.object({
  name: z.string(),
  file: z.string(),
  /** Seconds between evaluations. */
  interval: z.number().nonnegative(),
  lastEvaluation: cloudDateTimeSchema.nullable(),
  rules: z.array(observabilityRuleSchema),
});
export type ObservabilityRuleGroup = z.infer<
  typeof observabilityRuleGroupSchema
>;

export const observabilityRulesResultSchema = z.object({
  groups: z.array(observabilityRuleGroupSchema),
});
export type ObservabilityRulesResult = z.infer<
  typeof observabilityRulesResultSchema
>;

export const observabilityTargetSchema = z.object({
  job: z.string(),
  instance: z.string(),
  health: z.enum(["up", "down", "unknown"]),
  scrapeUrl: z.string(),
  lastScrape: cloudDateTimeSchema.nullable(),
  /** Seconds the last scrape took. */
  scrapeDuration: z.number().nonnegative(),
  lastError: z.string().nullable(),
  labels: labelSetSchema,
});
export type ObservabilityTarget = z.infer<typeof observabilityTargetSchema>;

export const observabilityTargetsResultSchema = z.object({
  targets: z.array(observabilityTargetSchema),
  truncated: z.boolean(),
});
export type ObservabilityTargetsResult = z.infer<
  typeof observabilityTargetsResultSchema
>;
