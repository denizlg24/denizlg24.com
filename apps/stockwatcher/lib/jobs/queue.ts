import "server-only";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { store } from "../db";

/** NOTIFY channel: a job was queued (payload: kind) or finished (payload: id). */
export const queuedChannel = "stockwatcher_jobs_queued";
export const finishedChannel = "stockwatcher_jobs_finished";

export const leaseMs = 60_000;
export const perUserQueued = 5;
/** One user's jobs at a time, so parallel tool calls do not wait in line. */
export const perUserRunning = 2;
/** An identical request this recent is the same question asked again. */
const reuseMinutes = 5;

export type JobStatus = "queued" | "running" | "done" | "dead";

export type Job = {
  id: string;
  kind: string;
  userId: string | null;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  result: unknown;
  error: string | null;
};

type JobRow = {
  id: string;
  kind: string;
  user_id: string | null;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  result: unknown;
  error: string | null;
};

const toJob = (row: JobRow): Job => ({
  id: row.id,
  kind: row.kind,
  userId: row.user_id,
  payload: row.payload,
  status: row.status,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  result: row.result,
  error: row.error,
});

export class QueueFullError extends Error {}

export async function pgSql(): Promise<postgres.Sql> {
  const s = await store();
  if (s.kind !== "pg") throw new Error("The job queue needs DATABASE_URL.");
  return s.sql;
}

/**
 * Queues a job, or returns the user's identical one that is still going or
 * just finished: a turn that was cut off picks its result up on the retry.
 */
export async function enqueue(
  kind: string,
  payload: postgres.JSONValue,
  options: { userId: string | null; maxAttempts?: number },
): Promise<string> {
  const sql = await pgSql();
  const { userId } = options;
  return sql.begin(async (tx) => {
    if (userId) {
      // One enqueue per user at a time, so two overlapping retries see each other.
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`stockwatcher-jobs:${userId}`}))`;
      const [same] = await tx<{ id: string }[]>`
        SELECT id FROM stockwatcher_jobs
        WHERE user_id = ${userId} AND kind = ${kind}
          AND payload = ${sql.json(payload)}
          AND (status IN ('queued', 'running')
            OR (status = 'done' AND result->>'ok' = 'true'
              AND finished_at > now() - ${`${reuseMinutes} minutes`}::interval))
        ORDER BY created_at DESC LIMIT 1`;
      if (same) return same.id;
    }
    const id = randomUUID();
    const inserted = await tx`
      INSERT INTO stockwatcher_jobs
        (id, kind, user_id, payload, status, max_attempts, run_after, created_at)
      SELECT ${id}, ${kind}, ${userId}, ${sql.json(payload)}, 'queued',
        ${options.maxAttempts ?? 2}, now(), now()
      WHERE ${userId}::text IS NULL OR (
        SELECT COUNT(*) FROM stockwatcher_jobs
        WHERE user_id = ${userId} AND status IN ('queued', 'running')
      ) < ${perUserQueued}`;
    if (inserted.count === 0)
      throw new QueueFullError(
        `${perUserQueued} computations are already waiting. Let them finish, then retry.`,
      );
    await tx.notify(queuedChannel, kind);
    return id;
  });
}

export async function readJob(id: string): Promise<Job | null> {
  const sql = await pgSql();
  const [row] = await sql<JobRow[]>`
    SELECT * FROM stockwatcher_jobs WHERE id = ${id}`;
  return row ? toJob(row) : null;
}

/**
 * Leases the oldest ready job whose user is under the running limit, so one
 * user's burst cannot hold every worker slot.
 */
export async function claimNext(
  worker: string,
  kinds: readonly string[],
): Promise<Job | null> {
  const sql = await pgSql();
  const [row] = await sql<JobRow[]>`
    UPDATE stockwatcher_jobs SET status = 'running',
      attempts = attempts + 1, worker = ${worker},
      lease_until = now() + ${`${leaseMs} milliseconds`}::interval
    WHERE id = (
      SELECT j.id FROM stockwatcher_jobs j
      WHERE j.status = 'queued' AND j.run_after <= now()
        AND j.kind = ANY(${kinds as string[]})
        AND (j.user_id IS NULL OR (
          SELECT COUNT(*) FROM stockwatcher_jobs r
          WHERE r.user_id = j.user_id AND r.status = 'running'
        ) < ${perUserRunning})
      ORDER BY j.run_after LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`;
  return row ? toJob(row) : null;
}

/** False once the lease is lost: the job was reaped and may run elsewhere. */
export async function heartbeat(id: string, worker: string): Promise<boolean> {
  const sql = await pgSql();
  const result = await sql`
    UPDATE stockwatcher_jobs
    SET lease_until = now() + ${`${leaseMs} milliseconds`}::interval
    WHERE id = ${id} AND worker = ${worker} AND status = 'running'`;
  return result.count === 1;
}

/** What a running job is doing, for the person waiting on it. */
export async function reportProgress(
  id: string,
  worker: string,
  note: string,
): Promise<void> {
  const sql = await pgSql();
  await sql`
    UPDATE stockwatcher_jobs SET progress = ${note.slice(0, 200)}
    WHERE id = ${id} AND worker = ${worker} AND status = 'running'`;
}

/** The user's most recent job still going. */
export async function activeJob(userId: string, kind: string) {
  const sql = await pgSql();
  const [row] = await sql<
    { status: JobStatus; progress: string | null; created_at: Date }[]
  >`
    SELECT status, progress, created_at FROM stockwatcher_jobs
    WHERE user_id = ${userId} AND kind = ${kind}
      AND status IN ('queued', 'running')
    ORDER BY created_at DESC LIMIT 1`;
  return row
    ? {
        status: row.status,
        progress: row.progress,
        since: row.created_at.toISOString(),
      }
    : null;
}

/** Hands a stopping worker's unfinished jobs straight back, without spending an attempt. */
export async function release(worker: string): Promise<void> {
  const sql = await pgSql();
  const rows = await sql`
    UPDATE stockwatcher_jobs SET status = 'queued', lease_until = NULL,
      attempts = GREATEST(0, attempts - 1), run_after = now(), worker = NULL,
      progress = NULL
    WHERE worker = ${worker} AND status = 'running'
    RETURNING id`;
  if (rows.length) await sql.notify(queuedChannel, "released");
}

export async function complete(
  id: string,
  worker: string,
  result: postgres.JSONValue,
): Promise<void> {
  const sql = await pgSql();
  const updated = await sql`
    UPDATE stockwatcher_jobs SET status = 'done', result = ${sql.json(result)},
      finished_at = now(), lease_until = NULL
    WHERE id = ${id} AND worker = ${worker} AND status = 'running'`;
  if (updated.count) await sql.notify(finishedChannel, id);
}

/** Requeues with backoff while attempts remain, otherwise dead-letters. */
export async function fail(
  id: string,
  worker: string,
  error: string,
): Promise<void> {
  const sql = await pgSql();
  const [row] = await sql<{ status: JobStatus }[]>`
    UPDATE stockwatcher_jobs SET
      status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'dead' END,
      run_after = now() + (attempts * interval '5 seconds'),
      error = ${error.slice(0, 2000)}, lease_until = NULL,
      finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END
    WHERE id = ${id} AND worker = ${worker} AND status = 'running'
    RETURNING status`;
  if (row?.status === "dead") await sql.notify(finishedChannel, id);
  else if (row) await sql.notify(queuedChannel, "retry");
}

/** Jobs whose worker stopped heartbeating go back to the queue, or die. */
export async function reapExpired(): Promise<number> {
  const sql = await pgSql();
  const rows = await sql<{ id: string; status: JobStatus }[]>`
    UPDATE stockwatcher_jobs SET
      status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'dead' END,
      error = 'Lease expired', lease_until = NULL, run_after = now(),
      finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END
    WHERE status = 'running' AND lease_until < now()
    RETURNING id, status`;
  for (const row of rows)
    if (row.status === "dead") await sql.notify(finishedChannel, row.id);
  if (rows.some((row) => row.status === "queued"))
    await sql.notify(queuedChannel, "reaped");
  return rows.length;
}

export async function purgeFinished(olderThanDays = 7): Promise<number> {
  const sql = await pgSql();
  const result = await sql`
    DELETE FROM stockwatcher_jobs
    WHERE status IN ('done', 'dead')
      AND finished_at < now() - ${`${olderThanDays} days`}::interval`;
  return result.count;
}

/**
 * True for exactly one caller per period across every worker: the winner
 * moves next_run forward in the same statement that checks it.
 */
export async function claimSchedule(
  name: string,
  everyMs: number,
): Promise<boolean> {
  const sql = await pgSql();
  await sql`
    INSERT INTO stockwatcher_schedules (name, next_run) VALUES (${name}, now())
    ON CONFLICT (name) DO NOTHING`;
  const claimed = await sql`
    UPDATE stockwatcher_schedules
    SET next_run = now() + ${`${everyMs} milliseconds`}::interval
    WHERE name = ${name} AND next_run <= now()`;
  return claimed.count === 1;
}
