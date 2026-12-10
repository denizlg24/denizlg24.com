import {
  formatResourceId,
  type JobProperties,
  jobProperties,
  type ParsedResourceId,
  type PicronJob,
  type PicronRun,
  picronRunSchema,
} from "@repo/schemas/platform";

export const API_BASE = "https://api.denizlg24.com";

export function jobId(group: string, name: string): ParsedResourceId {
  return { group, type: "Deniz.Scheduler/jobs", names: [name] };
}

export function jobIdString(group: string, name: string): string {
  return formatResourceId(jobId(group, name));
}

/** The resolver URL the spec spells out, built independently of the code under test. */
export function expectedResolverUrl(base: string, resourceId: string): string {
  return `${base}/platform/v1/internal/scheduler/jobs/${encodeURIComponent(resourceId)}/resolve`;
}

export function urlJob(overrides: Record<string, unknown> = {}): JobProperties {
  return jobProperties.parse({
    schedule: { expression: "*/5 * * * *", timeZone: "UTC" },
    target: {
      kind: "url",
      url: "https://example.com/cron",
      headers: {
        Authorization: {
          kind: "vault",
          vault: "acme-kv",
          secret: "cron-token",
        },
        "X-Plain": { kind: "plain", value: "plain-header-value" },
      },
      body: "payload-body",
    },
    timeoutMs: 45_000,
    retry: { attempts: 2, backoffMs: 5_000 },
    concurrency: "allow",
    enabled: false,
    ...overrides,
  });
}

/** Picron's view of a job that matches `properties` exactly, written from the contract. */
export function picronJobFor(
  resourceId: string,
  properties: JobProperties,
  base = API_BASE,
): PicronJob {
  return {
    external_id: resourceId,
    name: resourceId,
    expression: properties.schedule.expression,
    timezone: properties.schedule.timeZone,
    enabled: properties.enabled,
    timeout_ms: properties.timeoutMs,
    concurrency: properties.concurrency,
    retry: {
      attempts: properties.retry.attempts,
      backoff_ms: properties.retry.backoffMs,
    },
    resolver_url: expectedResolverUrl(base, resourceId),
  };
}

let runCounter = 0;

export interface WireAttempt {
  id: string;
  started_at: string;
  duration_ms?: number | null;
  status: string;
  http_status?: number | null;
  error?: string | null;
  attempt?: number | null;
  trigger?: string | null;
  response?: string | null;
}

export interface WireRun extends WireAttempt {
  attempts?: WireAttempt[] | null;
}

/** One history item exactly as picron's `GET …/history` serves it. */
export function wireRun(
  status: string,
  overrides: Partial<WireRun> = {},
): WireRun {
  runCounter += 1;
  const id = `run-${runCounter}`;
  const startedAt = new Date(
    Date.UTC(2026, 11, 1, 0, runCounter),
  ).toISOString();
  const attempt: WireAttempt = {
    id,
    started_at: startedAt,
    duration_ms: 120,
    status,
    http_status: status === "success" ? 200 : 500,
    error: status === "success" ? "" : "boom",
    attempt: 1,
    trigger: "schedule",
    response: status === "success" ? "ok" : "",
  };
  return { ...attempt, attempts: [attempt], ...overrides };
}

/** A history item read through the contract's parser. */
export function run(
  status: string,
  overrides: Partial<WireRun> = {},
): PicronRun {
  return picronRunSchema.parse(wireRun(status, overrides));
}
