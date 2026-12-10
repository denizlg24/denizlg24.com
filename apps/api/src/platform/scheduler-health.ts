import type { Database } from "@repo/cloud-core";
import {
  advanceJobHealth,
  compareSchedulerDrift,
  type JobHealthEvent,
  jobExternalId,
  type LiveJob,
  listLiveJobs,
  loadJobHealth,
  type PicronClient,
  saveJobHealth,
  type Transaction,
} from "@repo/cloud-core/platform";
import type { NotificationPayload } from "@repo/schemas/cloud";
import {
  type ParsedResourceId,
  SCHEDULER_JOB_TYPE,
} from "@repo/schemas/platform";

import { sql } from "drizzle-orm";

import type { NotificationDispatcher } from "../ops/notifications";

const HISTORY_WINDOW = 50;

function externalIdOf(job: LiveJob): string {
  const id: ParsedResourceId = {
    group: job.groupName,
    type: SCHEDULER_JOB_TYPE,
    names: [job.row.name],
  };
  return jobExternalId(id);
}

export interface SchedulerHealthOptions {
  db: Database;
  picron: PicronClient;
  notifications: Pick<NotificationDispatcher, "dispatch">;
  consoleUrl: string;
  intervalMs?: number;
  log?: (message: string, error?: unknown) => void;
  now?: () => Date;
}

export function jobNotification(
  event: JobHealthEvent,
  job: { group: string; name: string; resourceId: string },
  consoleUrl: string,
): NotificationPayload {
  const base = consoleUrl.replace(/\/$/, "");
  const url = `${base}/g/${job.group}/Deniz.Scheduler/jobs/${job.name}`;
  const label = `${job.group}/${job.name}`;
  if (event.kind === "failed") {
    const cause =
      event.run.outcome === "resolve_failed"
        ? "the control plane did not resolve the run"
        : "the request itself failed";
    return {
      type: "job_failed",
      severity: "error",
      subjectKey: job.resourceId,
      title: `${label} failed ${event.consecutiveFailures} times in a row`,
      message: `${cause}${event.run.error ? `: ${event.run.error}` : ""}`.slice(
        0,
        4_000,
      ),
      url,
      details: {
        resourceId: job.resourceId,
        outcome: event.run.outcome,
        consecutiveFailures: String(event.consecutiveFailures),
        ...(event.run.http_status
          ? { httpStatus: String(event.run.http_status) }
          : {}),
      },
    };
  }
  return {
    type: "job_recovered",
    severity: "info",
    subjectKey: job.resourceId,
    title: `${label} recovered`,
    message: "The job succeeded after failing.",
    url,
    details: { resourceId: job.resourceId },
  };
}

/**
 * Polls picron's run history for every enabled job and announces a failure
 * streak once, at `notify.afterConsecutiveFailures`, staying quiet until a
 * success. Picron never calls back, so a minute of latency is the price. The
 * same pass reports drift, which it only ever logs.
 */
export class SchedulerHealthPoller {
  readonly #options: SchedulerHealthOptions;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #lastDriftKey = "";

  constructor(options: SchedulerHealthOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#timer) return;
    const tick = () => {
      void this.runOnce().catch((error) =>
        this.#log("scheduler health pass failed", error),
      );
    };
    this.#timer = setInterval(tick, this.#options.intervalMs ?? 60_000);
    this.#timer.unref();
    tick();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  #log(message: string, error?: unknown): void {
    (this.#options.log ?? ((m, e) => console.error(`[scheduler] ${m}`, e)))(
      message,
      error,
    );
  }

  async runOnce(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const { db, picron } = this.#options;
      // The lock is held for the pass, so a second API instance skips it
      // instead of announcing the same streak.
      await db.transaction(async (tx) => {
        const rows = await tx.execute(
          sql<{
            locked: boolean;
          }>`select pg_try_advisory_xact_lock(hashtextextended('scheduler:health', 0)) as locked`,
        );
        if (Array.from(rows)[0]?.locked !== true) return;
        const jobs = await listLiveJobs(tx);
        for (const job of jobs) {
          if (!job.properties.enabled) continue;
          const externalId = externalIdOf(job);
          try {
            await this.#check(tx, job, externalId, picron);
          } catch (error) {
            this.#log(`could not read the history of ${externalId}`, error);
          }
        }
        await this.#reportDrift(jobs, picron);
      });
    } finally {
      this.#running = false;
    }
  }

  async #check(
    executor: Transaction,
    job: LiveJob,
    externalId: string,
    picron: PicronClient,
  ): Promise<void> {
    const { notifications, consoleUrl } = this.#options;
    const now = (this.#options.now ?? (() => new Date()))();
    const history = await picron.history(externalId, HISTORY_WINDOW);
    const state = await loadJobHealth(executor, job.row.id);
    const step = advanceJobHealth(state, history, job.properties.notify, {
      job: job.properties,
      now,
    });
    let announcedAt: Date | null = null;
    // Dispatch before saving: a failed send leaves the streak unannounced, so
    // the next pass tries again instead of losing it.
    for (const event of step.events) {
      await notifications.dispatch(
        jobNotification(
          event,
          { group: job.groupName, name: job.row.name, resourceId: externalId },
          consoleUrl,
        ),
      );
      announcedAt = now;
    }
    await saveJobHealth(executor, job.row.id, step.state, announcedAt);
  }

  async #reportDrift(jobs: LiveJob[], picron: PicronClient): Promise<void> {
    const held = await picron.listExternalJobs();
    const drift = compareSchedulerDrift(
      jobs.map((job) => ({
        id: externalIdOf(job),
        properties: job.properties,
      })),
      held,
      (this.#options.now ?? (() => new Date()))(),
    );
    const key = JSON.stringify([
      drift.missingInPicron,
      drift.orphanedInPicron,
      drift.changed,
    ]);
    if (key === this.#lastDriftKey) return;
    this.#lastDriftKey = key;
    if (
      drift.missingInPicron.length +
        drift.orphanedInPicron.length +
        drift.changed.length >
      0
    ) {
      this.#log(`scheduler drift: ${key}`);
    }
  }
}
