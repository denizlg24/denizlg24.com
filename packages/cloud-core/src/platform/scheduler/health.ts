import type { SchedulerLastRun, SchedulerRun } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import {
  type RmSchedulerJobStateRow,
  rmSchedulerJobStates,
} from "../../db/platform-schema";
import type { Executor } from "../executor";
import type { PicronRun } from "./picron-client";

export interface JobHealthState {
  lastRunId: string | null;
  /** The latest settled run the poller has seen; what `lastRun` serves. */
  lastRun: SchedulerLastRun | null;
  consecutiveFailures: number;
  alerting: boolean;
}

export const EMPTY_JOB_HEALTH: JobHealthState = {
  lastRunId: null,
  lastRun: null,
  consecutiveFailures: 0,
  alerting: false,
};

export interface JobNotifyPolicy {
  afterConsecutiveFailures: number;
  onRecovery: boolean;
}

export type JobHealthEvent =
  | { kind: "failed"; consecutiveFailures: number; run: PicronRun }
  | { kind: "recovered"; run: PicronRun };

export interface JobHealthStep {
  state: JobHealthState;
  events: JobHealthEvent[];
}

type Verdict = "success" | "failure" | "ignored";

function verdictOf(run: PicronRun): Verdict {
  if (run.outcome === "success") return "success";
  if (run.outcome === "skipped") return "ignored";
  return "failure";
}

export interface JobSettleSpec {
  timeoutMs: number;
  retry: { attempts: number; backoffMs: number };
}

const MAX_BACKOFF_MS = 600_000;
const SETTLE_SLACK_MS = 60_000;
const PERMANENT_RESOLVE_REFUSAL = /resolver returned 4\d\d/;

function attemptCount(run: PicronRun): number {
  return Math.max(1, run.attempts.length);
}

/**
 * Picron writes each attempt as it happens and has no "running" outcome, so a
 * failed attempt may be one of several. A run is settled once it succeeded,
 * was skipped, used its last attempt, was refused permanently by the resolver
 * (which ends the retries), or is older than the longest it could still run.
 */
export function isRunSettled(
  run: PicronRun,
  job: JobSettleSpec,
  now: Date,
): boolean {
  if (run.outcome === "success" || run.outcome === "skipped") return true;
  const maxAttempts = job.retry.attempts + 1;
  if (attemptCount(run) >= maxAttempts) return true;
  const last = run.attempts.at(-1);
  if (run.outcome === "resolve_failed") {
    const refused = [run.http_status, last?.http_status].some(
      (status) => status != null && status >= 400 && status < 500,
    );
    if (refused) return true;
    if (PERMANENT_RESOLVE_REFUSAL.test(last?.error ?? run.error ?? "")) {
      return true;
    }
  }
  const started = Date.parse(run.started_at);
  if (Number.isNaN(started)) return true;
  let backoffs = 0;
  for (let index = 0; index < job.retry.attempts; index++) {
    backoffs += Math.min(job.retry.backoffMs * 2 ** index, MAX_BACKOFF_MS);
  }
  const deadline =
    started + maxAttempts * job.timeoutMs + backoffs + SETTLE_SLACK_MS;
  return now.getTime() > deadline;
}

export interface JobSettling {
  job: JobSettleSpec;
  now: Date;
}

function lastRunOf(run: PicronRun): SchedulerLastRun {
  return {
    at: toDateTime(run.started_at),
    status: run.outcome,
    durationMs: run.duration_ms ?? null,
  };
}

/**
 * Folds picron's history (newest first) into the job's health state. Only runs
 * newer than the last one already seen count, oldest first, and the walk stops
 * at the first run not yet settled so it is judged once it finishes. Without
 * `settling` every run counts as settled.
 *
 * A job seen for the first time is seeded from its current failure streak
 * alone: history that already recovered is not news, a streak still running is.
 * `failed` is emitted once when the streak reaches the threshold, and
 * `recovered` on the first success after that, only when the policy asks.
 */
export function advanceJobHealth(
  state: JobHealthState | null,
  history: readonly PicronRun[],
  policy: JobNotifyPolicy,
  settling?: JobSettling,
): JobHealthStep {
  const isSettled = (run: PicronRun) =>
    settling === undefined || isRunSettled(run, settling.job, settling.now);
  const events: JobHealthEvent[] = [];
  let next = state ?? EMPTY_JOB_HEALTH;

  let fresh: readonly PicronRun[];
  if (state === null) {
    const settled = history.filter(isSettled);
    const streak: PicronRun[] = [];
    for (const run of settled.filter((run) => verdictOf(run) !== "ignored")) {
      if (verdictOf(run) !== "failure") break;
      streak.push(run);
    }
    const newestSettled = settled[0];
    next = {
      lastRunId: newestSettled?.run_id ?? null,
      lastRun: newestSettled ? lastRunOf(newestSettled) : null,
      consecutiveFailures: 0,
      alerting: false,
    };
    fresh = streak.reverse();
  } else {
    const seenAt = history.findIndex((run) => run.run_id === state.lastRunId);
    const unseen = seenAt < 0 ? history : history.slice(0, seenAt);
    fresh = [...unseen].reverse();
  }

  for (const run of fresh) {
    const verdict = verdictOf(run);
    if (!isSettled(run)) break;
    if (verdict === "ignored") {
      next = { ...next, lastRunId: run.run_id, lastRun: lastRunOf(run) };
      continue;
    }
    if (verdict === "success") {
      if (next.alerting && policy.onRecovery) {
        events.push({ kind: "recovered", run });
      }
      next = {
        lastRunId: run.run_id,
        lastRun: lastRunOf(run),
        consecutiveFailures: 0,
        alerting: false,
      };
      continue;
    }
    const failures = next.consecutiveFailures + 1;
    const announce =
      !next.alerting && failures >= policy.afterConsecutiveFailures;
    if (announce) {
      events.push({ kind: "failed", consecutiveFailures: failures, run });
    }
    next = {
      lastRunId: run.run_id,
      lastRun: lastRunOf(run),
      consecutiveFailures: failures,
      alerting: next.alerting || announce,
    };
  }
  return { state: next, events };
}

function toDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

export function toRunView(run: PicronRun): SchedulerRun {
  const ordered = [...run.attempts].sort((a, b) => a.attempt - b.attempt);
  const last = ordered.at(-1);
  return {
    id: run.run_id,
    startedAt: toDateTime(run.started_at),
    durationMs: run.duration_ms ?? null,
    status: run.outcome,
    httpStatus: run.http_status ?? last?.http_status ?? null,
    error: run.error ? run.error : null,
    attempt: Math.max(1, run.attempts.length),
    trigger: run.trigger === "manual" ? "manual" : "schedule",
    response: last?.response ? last.response : (run.response ?? null),
    attempts: ordered.map((attempt) => ({
      attempt: Math.max(1, attempt.attempt),
      startedAt: toDateTime(attempt.started_at),
      durationMs: attempt.duration_ms,
      status: attempt.outcome,
      httpStatus: attempt.http_status,
      error: attempt.error,
      response: attempt.response,
    })),
  };
}

function toState(row: RmSchedulerJobStateRow): JobHealthState {
  return {
    lastRunId: row.lastRunId,
    lastRun:
      row.lastRunAt && row.lastRunStatus
        ? {
            at: row.lastRunAt.toISOString(),
            status: row.lastRunStatus,
            durationMs: row.lastRunDurationMs,
          }
        : null,
    consecutiveFailures: row.consecutiveFailures,
    alerting: row.alerting,
  };
}

export async function loadJobHealth(
  executor: Executor,
  resourceId: string,
): Promise<JobHealthState | null> {
  const [row] = await executor
    .select()
    .from(rmSchedulerJobStates)
    .where(eq(rmSchedulerJobStates.resourceId, resourceId))
    .limit(1);
  return row ? toState(row) : null;
}

export async function saveJobHealth(
  executor: Executor,
  resourceId: string,
  state: JobHealthState,
  announcedAt: Date | null,
): Promise<void> {
  const values = {
    lastRunId: state.lastRunId,
    lastRunAt: state.lastRun ? new Date(state.lastRun.at) : null,
    lastRunStatus: state.lastRun?.status ?? null,
    lastRunDurationMs: state.lastRun?.durationMs ?? null,
    consecutiveFailures: state.consecutiveFailures,
    alerting: state.alerting,
    updatedAt: new Date(),
    ...(announcedAt === null ? {} : { notifiedAt: announcedAt }),
  };
  await executor
    .insert(rmSchedulerJobStates)
    .values({ resourceId, ...values })
    .onConflictDoUpdate({
      target: rmSchedulerJobStates.resourceId,
      set: values,
    });
}
