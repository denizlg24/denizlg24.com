import { z } from "zod";

import { execCommandSchema } from "../cloud/container-exec";
import {
  groupNameSchema,
  platformDateTimeSchema,
  resourceNameSchema,
} from "./common";
import { isValidCronExpression, isValidTimeZone } from "./cron";
import { settingValueSchema } from "./references";
import { resourceIdSchema } from "./resource-id";

export const SCHEDULER_DEFAULT_TIME_ZONE = "Europe/Lisbon";
export const SCHEDULER_MIN_TIMEOUT_MS = 1_000;
export const SCHEDULER_MAX_TIMEOUT_MS = 900_000;
export const SCHEDULER_DEFAULT_TIMEOUT_MS = 30_000;
export const SCHEDULER_MAX_RETRY_ATTEMPTS = 3;
export const SCHEDULER_MIN_BACKOFF_MS = 1_000;
export const SCHEDULER_MAX_BACKOFF_MS = 600_000;
export const SCHEDULER_DEFAULT_BACKOFF_MS = 30_000;
export const SCHEDULER_DEFAULT_SLOT = "production";
export const SCHEDULER_MAX_HEADERS = 32;
export const SCHEDULER_BODY_MAX_LENGTH = 65_536;
/** Each of `stdout` and `stderr` in an exec answer is cut to this many bytes. */
export const SCHEDULER_EXEC_OUTPUT_LIMIT_BYTES = 16 * 1_024;
export const SCHEDULER_TICKET_TTL_SECONDS = 60;
export const SCHEDULER_RUNS_LIMIT_DEFAULT = 50;
export const SCHEDULER_RUNS_LIMIT_MAX = 200;
export const SCHEDULER_INTERNAL_PREFIX = "/internal/scheduler";

export const SCHEDULER_JOB_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
] as const;
export const schedulerJobMethodSchema = z.enum(SCHEDULER_JOB_METHODS);
export type SchedulerJobMethod = z.infer<typeof schedulerJobMethodSchema>;

export const cronExpressionSchema = z
  .string()
  .max(256)
  .refine(isValidCronExpression, {
    message: "Expected a 5-field cron expression: minute hour dom month dow",
  });

export const timeZoneSchema = z.string().refine(isValidTimeZone, {
  message: "Expected an IANA time zone such as Europe/Lisbon",
});

export const schedulerScheduleSchema = z.object({
  expression: cronExpressionSchema,
  timeZone: timeZoneSchema.default(SCHEDULER_DEFAULT_TIME_ZONE),
});

const SITE_NAME = "[a-z][a-z0-9-]{1,62}";
const SITE_REFERENCE = new RegExp(
  `^@resource\\((?:(${SITE_NAME})|/resourceGroups/(${SITE_NAME})/providers/Deniz\\.Web/sites/(${SITE_NAME}))\\)$`,
);

export interface SiteReference {
  name: string;
  /** Set when the reference spells out a group; null means the job's own. */
  group: string | null;
}

/**
 * `@resource(site)` names a site in the job's own group. The long form
 * `@resource(/resourceGroups/<group>/providers/Deniz.Web/sites/<site>)` exists
 * so a reference into another group can be written down and refused.
 */
export function parseSiteReference(value: string): SiteReference | null {
  const match = SITE_REFERENCE.exec(value);
  if (!match) return null;
  if (match[1] !== undefined) return { name: match[1], group: null };
  if (match[2] !== undefined && match[3] !== undefined) {
    return { name: match[3], group: match[2] };
  }
  return null;
}

export function formatSiteReference(name: string): string {
  return `@resource(${name})`;
}

export const siteReferenceSchema = z
  .string()
  .refine((value) => parseSiteReference(value) !== null, {
    message: "Expected @resource(<site>)",
  });

const headerNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/, "Not a valid header name");

export const schedulerHeadersSchema = z
  .record(headerNameSchema, settingValueSchema)
  .refine((headers) => Object.keys(headers).length <= SCHEDULER_MAX_HEADERS, {
    message: `At most ${SCHEDULER_MAX_HEADERS} headers`,
  })
  .default({});

const bodySchema = z.string().max(SCHEDULER_BODY_MAX_LENGTH).nullable();

const urlTargetSchema = z.object({
  kind: z.literal("url"),
  url: z
    .url()
    .max(2_048)
    .refine((value) => /^https?:\/\//i.test(value), {
      message: "Expected an http or https URL",
    }),
  method: schedulerJobMethodSchema.default("GET"),
  headers: schedulerHeadersSchema,
  body: bodySchema.default(null),
});

const siteTargetSchema = z.object({
  kind: z.literal("site"),
  site: siteReferenceSchema,
  slot: resourceNameSchema.default(SCHEDULER_DEFAULT_SLOT),
  path: z
    .string()
    .max(2_048)
    .regex(/^\//, "Expected a path starting with /")
    .default("/"),
  method: schedulerJobMethodSchema.default("POST"),
  headers: schedulerHeadersSchema,
  body: bodySchema.default(null),
});

const execTargetSchema = z.object({
  kind: z.literal("exec"),
  site: siteReferenceSchema,
  slot: resourceNameSchema.default(SCHEDULER_DEFAULT_SLOT),
  command: execCommandSchema,
  /** The command is joined and handed to `/bin/sh -c`; otherwise it is argv. */
  shell: z.boolean().default(false),
});

export const schedulerTargetSchema = z.discriminatedUnion("kind", [
  urlTargetSchema,
  siteTargetSchema,
  execTargetSchema,
]);
export type SchedulerTarget = z.infer<typeof schedulerTargetSchema>;
export type SchedulerUrlTarget = z.infer<typeof urlTargetSchema>;
export type SchedulerSiteTarget = z.infer<typeof siteTargetSchema>;
export type SchedulerExecTarget = z.infer<typeof execTargetSchema>;

export const schedulerRetrySchema = z.object({
  attempts: z
    .number()
    .int()
    .min(0)
    .max(SCHEDULER_MAX_RETRY_ATTEMPTS)
    .default(0),
  backoffMs: z
    .number()
    .int()
    .min(SCHEDULER_MIN_BACKOFF_MS)
    .max(SCHEDULER_MAX_BACKOFF_MS)
    .default(SCHEDULER_DEFAULT_BACKOFF_MS),
});

export const SCHEDULER_CONCURRENCY = ["skip", "allow"] as const;
export const schedulerConcurrencySchema = z.enum(SCHEDULER_CONCURRENCY);

export const schedulerNotifySchema = z.object({
  afterConsecutiveFailures: z.number().int().min(1).max(10).default(3),
  onRecovery: z.boolean().default(false),
});

/** What picron last reported about the job; the status is picron's own word for the outcome. */
export const schedulerLastRunSchema = z.object({
  at: platformDateTimeSchema,
  status: z.string(),
  durationMs: z.number().int().nonnegative().nullable(),
});
export type SchedulerLastRun = z.infer<typeof schedulerLastRunSchema>;

export const SCHEDULER_NEXT_RUNS = 5;

export const jobProperties = z.object({
  schedule: schedulerScheduleSchema,
  target: schedulerTargetSchema,
  timeoutMs: z
    .number()
    .int()
    .min(SCHEDULER_MIN_TIMEOUT_MS)
    .max(SCHEDULER_MAX_TIMEOUT_MS)
    .default(SCHEDULER_DEFAULT_TIMEOUT_MS),
  retry: schedulerRetrySchema.prefault({}),
  concurrency: schedulerConcurrencySchema.default("skip"),
  enabled: z.boolean().default(true),
  notify: schedulerNotifySchema.prefault({}),
  /** Read-only: picron's. Never accepted on a write. */
  lastRun: schedulerLastRunSchema.nullable().default(null),
  nextRuns: z
    .array(platformDateTimeSchema)
    .max(SCHEDULER_NEXT_RUNS)
    .default([]),
});
export type JobProperties = z.infer<typeof jobProperties>;

/** Keys of `jobProperties` a caller may write. */
export const JOB_WRITABLE_KEYS = [
  "schedule",
  "target",
  "timeoutMs",
  "retry",
  "concurrency",
  "enabled",
  "notify",
] as const;
export const JOB_READ_ONLY_KEYS = ["lastRun", "nextRuns"] as const;

export const SCHEDULER_HEALTH = [
  "healthy",
  "degraded",
  "unreachable",
  "unknown",
] as const;

export const schedulerProperties = z.object({
  baseUrl: z.url(),
  health: z.enum(SCHEDULER_HEALTH).default("unknown"),
});
export type SchedulerProperties = z.infer<typeof schedulerProperties>;

export const SCHEDULER_JOB_TYPE = "Deniz.Scheduler/jobs";
export const SCHEDULER_SYSTEM_GROUP = "platform";
export const SCHEDULER_SYSTEM_NAME = "picron";

export const schedulerJobParamsSchema = z.object({
  group: groupNameSchema,
  name: resourceNameSchema,
});

export const schedulerRunsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SCHEDULER_RUNS_LIMIT_MAX)
    .default(SCHEDULER_RUNS_LIMIT_DEFAULT),
});
export type SchedulerRunsQuery = z.infer<typeof schedulerRunsQuerySchema>;

export const SCHEDULER_RUN_TRIGGERS = ["schedule", "manual"] as const;
export const schedulerRunTriggerSchema = z.enum(SCHEDULER_RUN_TRIGGERS);
export type SchedulerRunTrigger = z.infer<typeof schedulerRunTriggerSchema>;

export const schedulerAttemptSchema = z.object({
  attempt: z.number().int().positive(),
  startedAt: platformDateTimeSchema,
  durationMs: z.number().int().nonnegative().nullable(),
  status: z.string(),
  httpStatus: z.number().int().nullable(),
  error: z.string().nullable(),
  /** Picron truncates it to 2 KB. */
  response: z.string().nullable(),
});
export type SchedulerAttempt = z.infer<typeof schedulerAttemptSchema>;

export const schedulerRunSchema = z.object({
  id: z.string(),
  startedAt: platformDateTimeSchema,
  durationMs: z.number().int().nonnegative().nullable(),
  /** `success`, `failed`, `resolve_failed`, `skipped` or `running`: picron's word. */
  status: z.string(),
  httpStatus: z.number().int().nullable(),
  error: z.string().nullable(),
  attempt: z.number().int().positive(),
  trigger: schedulerRunTriggerSchema,
  /** Picron truncates it to 2 KB. */
  response: z.string().nullable(),
  attempts: z.array(schedulerAttemptSchema),
});
export type SchedulerRun = z.infer<typeof schedulerRunSchema>;

export const schedulerRunListSchema = z.object({
  value: z.array(schedulerRunSchema),
});
export type SchedulerRunList = z.infer<typeof schedulerRunListSchema>;

export const runJobResponseSchema = z.object({
  /** False when picron skipped it because a run is already in flight. */
  started: z.boolean(),
  triggeredAt: platformDateTimeSchema,
});
export type RunJobResponse = z.infer<typeof runJobResponseSchema>;

export const schedulerResolveRequestSchema = z.object({
  trigger: schedulerRunTriggerSchema.default("schedule"),
  attempt: z.number().int().min(1).default(1),
});
export type SchedulerResolveRequest = z.infer<
  typeof schedulerResolveRequestSchema
>;

export const schedulerResolveResponseSchema = z.object({
  url: z.string(),
  method: schedulerJobMethodSchema,
  headers: z.record(z.string(), z.string()),
  body: z.string().nullable(),
  timeoutMs: z.number().int().positive(),
});
export type SchedulerResolveResponse = z.infer<
  typeof schedulerResolveResponseSchema
>;

export const schedulerExecResponseSchema = z.object({
  /** Null when the command was killed at its deadline. */
  exitCode: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
});
export type SchedulerExecResponse = z.infer<typeof schedulerExecResponseSchema>;

export const schedulerDriftSchema = z.object({
  checkedAt: platformDateTimeSchema,
  /** In the registry and enabled-or-not, but picron has no job for it. */
  missingInPicron: z.array(resourceIdSchema),
  /** Picron resolver jobs whose external id names no registry job. */
  orphanedInPicron: z.array(z.string()),
  /** In both, but picron's schedule, switch or limits differ from the registry. */
  changed: z.array(
    z.object({ id: resourceIdSchema, fields: z.array(z.string()) }),
  ),
});
export type SchedulerDrift = z.infer<typeof schedulerDriftSchema>;

/** Picron's admin API as the control plane reads it; unknown fields are ignored. */
export const picronJobSchema = z.object({
  id: z.string().optional(),
  external_id: z.string().nullish(),
  name: z.string().optional(),
  expression: z.string(),
  timezone: z.string().optional(),
  enabled: z.boolean(),
  timeout_ms: z.number().optional(),
  concurrency: z.string().optional(),
  retry: z
    .object({ attempts: z.number(), backoff_ms: z.number() })
    .partial()
    .optional(),
  resolver_url: z.string().nullish(),
  last_run: z.string().nullish(),
  last_status: z.union([z.string(), z.number()]).nullish(),
  last_outcome: z.string().nullish(),
  last_error: z.string().nullish(),
  next_run: z.string().nullish(),
});
export type PicronJob = z.infer<typeof picronJobSchema>;

export const PICRON_OUTCOMES = [
  "success",
  "failed",
  "resolve_failed",
  "skipped",
] as const;

const blankToNull = (value: string | null | undefined): string | null =>
  value ? value : null;

/** Picron's `models.Run` as one attempt row: zero and empty stand for absent. */
const picronWireAttemptSchema = z.object({
  id: z.string(),
  started_at: z.string(),
  duration_ms: z.number().nullish(),
  status: z.string(),
  http_status: z.number().nullish(),
  error: z.string().nullish(),
  attempt: z.number().nullish(),
  trigger: z.string().nullish(),
  response: z.string().nullish(),
});

const picronAttemptSchema = picronWireAttemptSchema.transform((wire) => ({
  attempt: wire.attempt ?? 1,
  started_at: wire.started_at,
  duration_ms: wire.duration_ms ?? null,
  outcome: wire.status,
  http_status: wire.http_status ? wire.http_status : null,
  error: blankToNull(wire.error),
  response: blankToNull(wire.response),
}));

/**
 * One run of a job as `GET /history` returns `[]models.Run`: `id` is the run
 * id, `status` the outcome, and the run carries its final attempt's status,
 * error and response with `attempts` listing every try. Read into the shape
 * the control plane works with.
 */
export const picronRunSchema = picronWireAttemptSchema
  .extend({ attempts: z.array(picronAttemptSchema).nullish() })
  .transform((wire) => {
    const attempts = wire.attempts ?? [];
    return {
      run_id: wire.id,
      started_at: wire.started_at,
      duration_ms: wire.duration_ms ?? null,
      outcome: wire.status,
      http_status: wire.http_status ? wire.http_status : null,
      error: blankToNull(wire.error),
      trigger: wire.trigger ? wire.trigger : undefined,
      response: blankToNull(wire.response),
      attempts,
    };
  });
export type PicronRun = z.output<typeof picronRunSchema>;

export const picronLoginSchema = z.object({ token: z.string() });
export const picronErrorSchema = z.object({ error: z.string() });
export const picronJwtClaimsSchema = z.object({ exp: z.number() });
/** Lists come back as a bare array or wrapped in `value`. */
export const picronListSchema = z.union([
  z.array(z.unknown()),
  z.object({ value: z.array(z.unknown()) }).transform((body) => body.value),
]);
