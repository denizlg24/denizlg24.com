import { matchesQuery } from "@repo/console/search";
import type { SortState } from "@repo/console/sort";
import {
  type HostJob,
  type HostJobList,
  type HostJobStatus,
  isHostJobActive,
} from "@repo/schemas/cloud";
import { jobElapsedMs, jobTitle, STATUS_LABEL } from "./job-format";

export const JOB_PAGE = 100;

export interface JobFilter {
  query: string;
  /** Empty for any. */
  statuses: readonly string[];
  workspaces: readonly string[];
}

export function filterJobs(
  jobs: readonly HostJob[],
  { query, statuses, workspaces }: JobFilter,
): HostJob[] {
  return jobs.filter(
    (job) =>
      (statuses.length === 0 || statuses.includes(job.status)) &&
      (workspaces.length === 0 || workspaces.includes(job.workspaceId)) &&
      matchesQuery(query, [
        job.label,
        job.command,
        job.workspaceId,
        job.id,
        job.error,
        STATUS_LABEL[job.status],
      ]),
  );
}

export interface JobGroups {
  running: HostJob[];
  queued: HostJob[];
  finished: HostJob[];
}

/** Queued jobs by position; the others keep their order. */
export function groupJobs(jobs: readonly HostJob[]): JobGroups {
  const groups: JobGroups = { running: [], queued: [], finished: [] };
  for (const job of jobs) {
    if (job.status === "running") groups.running.push(job);
    else if (job.status === "queued") groups.queued.push(job);
    else groups.finished.push(job);
  }
  groups.queued.sort(
    (left, right) =>
      (left.position ?? Number.MAX_SAFE_INTEGER) -
      (right.position ?? Number.MAX_SAFE_INTEGER),
  );
  return groups;
}

/**
 * Pages read one after another, as one list. Jobs created or ended between two
 * reads shift the offsets, so a job can come twice: its first reading stays.
 */
export function mergeJobPages(pages: readonly HostJobList[]): HostJobList {
  const jobs = new Map<string, HostJob>();
  for (const page of pages) {
    for (const job of page.jobs) {
      if (!jobs.has(job.id)) jobs.set(job.id, job);
    }
  }
  return { jobs: [...jobs.values()], total: pages.at(-1)?.total ?? 0 };
}

export const JOB_SORTS = [
  "job",
  "status",
  "time",
  "memory",
  "finished",
] as const;
export type JobSort = (typeof JOB_SORTS)[number];
export const DEFAULT_JOB_SORT: SortState<JobSort> = {
  key: "finished",
  desc: true,
};
/** Columns whose first click puts the largest on top. */
export const JOB_SORTS_DESC: readonly JobSort[] = [
  "time",
  "memory",
  "finished",
];

const STATUS_RANK: Record<HostJobStatus, number> = {
  running: 0,
  queued: 1,
  failed: 2,
  interrupted: 3,
  cancelled: 4,
  succeeded: 5,
};

export function jobSortValue(
  job: HostJob,
  key: JobSort,
  now: number,
): string | number | null {
  switch (key) {
    case "job":
      return jobTitle(job).toLowerCase();
    case "status":
      return STATUS_RANK[job.status];
    case "time":
      return jobElapsedMs(job, now);
    case "memory":
      return job.usage?.memoryPeakBytes ?? null;
    case "finished":
      return job.finishedAt ? Date.parse(job.finishedAt) : null;
  }
}

export function hasActiveJob(jobs: readonly HostJob[] | undefined): boolean {
  return (jobs ?? []).some((job) => isHostJobActive(job.status));
}
