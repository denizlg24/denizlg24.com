import {
  jobProperties,
  nextCronRuns,
  SCHEDULER_JOB_TYPE,
  SCHEDULER_NEXT_RUNS,
} from "@repo/schemas/platform";
import { inArray } from "drizzle-orm";

import {
  type RmResourceRow,
  rmSchedulerJobStates,
} from "../../db/platform-schema";
import type { Executor } from "../executor";

type JobRow = Pick<RmResourceRow, "id" | "type" | "properties">;

/**
 * A job's `lastRun` and `nextRuns` are read-only facts that go stale the
 * moment they are stored, so they are never trusted from the row: `nextRuns`
 * is computed from the schedule and `lastRun` comes from the poller's state.
 * Returns the properties to serve for each job row, keyed by row id.
 */
export async function servedJobProperties(
  executor: Executor,
  rows: readonly JobRow[],
  now: Date = new Date(),
): Promise<Map<string, Record<string, unknown>>> {
  const served = new Map<string, Record<string, unknown>>();
  const jobs = rows.filter((row) => row.type === SCHEDULER_JOB_TYPE);
  if (jobs.length === 0) return served;
  const states = await executor
    .select({
      resourceId: rmSchedulerJobStates.resourceId,
      lastRunAt: rmSchedulerJobStates.lastRunAt,
      lastRunStatus: rmSchedulerJobStates.lastRunStatus,
      lastRunDurationMs: rmSchedulerJobStates.lastRunDurationMs,
    })
    .from(rmSchedulerJobStates)
    .where(
      inArray(
        rmSchedulerJobStates.resourceId,
        jobs.map((job) => job.id),
      ),
    );
  const byResource = new Map(states.map((state) => [state.resourceId, state]));
  for (const job of jobs) {
    const parsed = jobProperties.safeParse(job.properties);
    if (!parsed.success) continue;
    const { schedule, enabled } = parsed.data;
    const state = byResource.get(job.id);
    served.set(job.id, {
      ...job.properties,
      lastRun:
        state?.lastRunAt && state.lastRunStatus
          ? {
              at: state.lastRunAt.toISOString(),
              status: state.lastRunStatus,
              durationMs: state.lastRunDurationMs,
            }
          : null,
      nextRuns: enabled
        ? nextCronRuns(
            schedule.expression,
            schedule.timeZone,
            now,
            SCHEDULER_NEXT_RUNS,
          ).map((date) => date.toISOString())
        : [],
    });
  }
  return served;
}
