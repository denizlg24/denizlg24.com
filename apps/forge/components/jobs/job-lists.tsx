"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import {
  ConsoleSection,
  ROW_CONTROL,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import type { HostJob, MoveHostJobInput } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArmedButton } from "@repo/vivado-ui/armed-button";
import { useAction, WARNING_TEXT } from "@repo/vivado-ui/marks";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  RotateCw,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ago, fillTone } from "@/components/marks";
import { hostJobs, jobRoutes } from "@/lib/host-jobs";
import {
  etaParts,
  formatCores,
  formatProgressCount,
  formatSpan,
  jobElapsedMs,
  jobTitle,
  memoryPercent,
  waitReason,
} from "@/lib/job-format";
import {
  DEFAULT_JOB_SORT,
  groupJobs,
  JOB_SORTS,
  JOB_SORTS_DESC,
  type JobSort,
  jobSortValue,
} from "@/lib/job-list";
import { invalidateJobs } from "@/lib/queries";
import { JobDot, JobProgress, JobStatusText } from "./marks";

const HEAD = cn(LABEL_CLASS, "h-8 border-b");
const FIGURE = "text-right text-xs tabular-nums text-accent-strong";

function NameCell({
  job,
  showWorkspace,
  detail,
  dot = true,
}: {
  job: HostJob;
  showWorkspace: boolean;
  detail?: string | null;
  dot?: boolean;
}) {
  const line = [showWorkspace ? job.workspaceId : null, detail].filter(Boolean);
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {dot ? <JobDot job={job} /> : null}
      <span className="flex min-w-0 flex-col">
        <Link
          href={jobRoutes.job(job.id)}
          className={cn(ROW_LINK, !job.label && "font-mono text-xs leading-5")}
        >
          {jobTitle(job)}
        </Link>
        {line.length > 0 ? (
          <span className="truncate text-[11px] text-muted-foreground">
            {line.join(" · ")}
          </span>
        ) : null}
      </span>
    </span>
  );
}

const RUNNING =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_5.5rem_8rem_5rem]";

function RunningRow({
  job,
  now,
  showWorkspace,
}: {
  job: HostJob;
  now: number;
  showWorkspace: boolean;
}) {
  const eta = etaParts(job.progress?.etaAt, now);
  const memory = job.usage?.memoryBytes ?? null;
  const tone =
    memory === null ? "good" : fillTone(memoryPercent(memory, job.memoryGb));
  return (
    <li className={TABLE_ROW}>
      <div className={cn(RUNNING, "min-h-12 py-2")}>
        <NameCell job={job} showWorkspace={showWorkspace} />
        <span className={cn(FIGURE, "md:order-last")}>
          {formatSpan(jobElapsedMs(job, now))}
        </span>
        {job.progress ? (
          <span className="col-span-2 flex min-w-0 flex-col gap-0.5 md:col-span-1">
            <JobProgress job={job} label={`${jobTitle(job)} progress`} />
            <span className="flex justify-between gap-3 text-[11px] tabular-nums text-muted-foreground">
              <span className="truncate">
                {formatProgressCount(job.progress)}
                {job.progress.label ? ` ${job.progress.label}` : ""}
              </span>
              {eta ? (
                <span className="shrink-0">
                  {eta.left} · {eta.at}
                </span>
              ) : null}
            </span>
          </span>
        ) : (
          <span className="hidden text-xs text-muted-foreground md:block">
            —
          </span>
        )}
        <span className="col-span-2 flex justify-between gap-5 md:contents">
          <span className={FIGURE}>
            {formatCores(job.usage?.cpus ?? null)}
            <span className="text-muted-foreground">
              {" "}
              / {job.cpus}
              <span className="md:sr-only"> CPUs</span>
            </span>
          </span>
          <span
            className={cn(
              FIGURE,
              tone === "warning" && WARNING_TEXT,
              tone === "critical" && "text-status-critical",
            )}
          >
            {memory === null ? "—" : formatBytes(memory)}
            <span className="text-muted-foreground"> / {job.memoryGb} GB</span>
          </span>
        </span>
      </div>
    </li>
  );
}

const QUEUED =
  "grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 md:grid-cols-[1.5rem_minmax(0,1.3fr)_minmax(0,1fr)_7rem_3rem_auto] md:gap-x-5";

const MOVES: readonly {
  to: MoveHostJobInput["to"];
  label: string;
  icon: typeof ArrowUp;
  upward: boolean;
  className?: string;
}[] = [
  {
    to: "front",
    label: "To the front",
    icon: ArrowUpToLine,
    upward: true,
    className: "hidden sm:inline-flex",
  },
  { to: "up", label: "Up", icon: ArrowUp, upward: true },
  { to: "down", label: "Down", icon: ArrowDown, upward: false },
  {
    to: "back",
    label: "To the back",
    icon: ArrowDownToLine,
    upward: false,
    className: "hidden sm:inline-flex",
  },
];

function QueuedRow({
  job,
  last,
  paused,
  showWorkspace,
}: {
  job: HostJob;
  /** The last position of the whole queue, not of the rows on screen. */
  last: number;
  paused: boolean;
  showWorkspace: boolean;
}) {
  const { pending, run } = useAction();
  const reason = waitReason(job, paused);
  return (
    <li className={TABLE_ROW}>
      <div className={cn(QUEUED, "min-h-11 py-1.5")}>
        <span className="text-right font-calistoga text-base tabular-nums text-muted-foreground">
          {job.position ?? "—"}
        </span>
        <span className="flex min-w-0 flex-col">
          <NameCell job={job} showWorkspace={showWorkspace} dot={false} />
          {reason ? (
            <span
              className={cn("truncate text-[11px] md:hidden", WARNING_TEXT)}
            >
              {reason}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "hidden truncate text-xs md:block",
            reason ? WARNING_TEXT : "text-muted-foreground",
          )}
        >
          {reason ?? "—"}
        </span>
        <span className={cn(FIGURE, "hidden md:block")}>
          {job.cpus} CPU, {job.memoryGb} GB
        </span>
        <span className="hidden text-right text-xs text-muted-foreground md:block">
          <Ago value={job.createdAt} />
        </span>
        <span
          className={cn(
            ROW_CONTROL,
            "flex items-center justify-end text-muted-foreground",
          )}
        >
          {MOVES.map(({ to, label, icon: Icon, upward, className }) => (
            <Button
              key={to}
              variant="ghost"
              size="icon-sm"
              aria-label={`${label}: ${jobTitle(job)}`}
              title={label}
              disabled={
                pending || (upward ? job.position === 1 : job.position === last)
              }
              onClick={() =>
                void run(async () => {
                  await hostJobs.move(job.id, to);
                  invalidateJobs();
                })
              }
              className={className}
            >
              <Icon />
            </Button>
          ))}
          <ArmedButton
            compact
            label={`Cancel ${jobTitle(job)}`}
            armedLabel="Cancel"
            icon={<X />}
            onConfirm={async () => {
              await hostJobs.cancel(job.id);
              invalidateJobs();
            }}
          />
        </span>
      </div>
    </li>
  );
}

const FINISHED =
  "grid grid-cols-[minmax(0,1fr)_4rem_3rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_5rem_8rem_4rem_1.75rem] md:gap-x-5";

function FinishedRow({
  job,
  now,
  showWorkspace,
}: {
  job: HostJob;
  now: number;
  showWorkspace: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useAction();
  return (
    <li className={TABLE_ROW}>
      <div className={cn(FINISHED, "min-h-11 py-1.5")}>
        <NameCell job={job} showWorkspace={showWorkspace} detail={job.error} />
        <JobStatusText
          job={job}
          className="hidden truncate text-[13px] md:block"
        />
        <span className={FIGURE}>{formatSpan(jobElapsedMs(job, now))}</span>
        <span className={cn(FIGURE, "hidden md:block")}>
          {job.usage ? formatBytes(job.usage.memoryPeakBytes) : "—"}
          <span className="text-muted-foreground"> / {job.memoryGb} GB</span>
        </span>
        <span className="text-right text-xs text-muted-foreground">
          <Ago value={job.finishedAt} />
        </span>
        <span className={cn(ROW_CONTROL, "hidden md:flex")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Retry ${jobTitle(job)}`}
            title="Retry"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                const next = await hostJobs.retry(job.id);
                invalidateJobs();
                router.push(jobRoutes.job(next.id));
              })
            }
            className="text-muted-foreground"
          >
            <RotateCw />
          </Button>
        </span>
      </div>
    </li>
  );
}

const ROWS = "flex flex-col divide-y divide-border/60";

/** Running, queued and finished jobs, each with the columns it has use for. */
export function JobLists({
  jobs,
  queueLength,
  paused,
  showWorkspace = true,
}: {
  jobs: readonly HostJob[];
  queueLength: number;
  paused: boolean;
  showWorkspace?: boolean;
}) {
  const url = useUrlState();
  const { running, queued, finished } = groupJobs(jobs);
  const now = useNow(1_000, running.length > 0);
  const sort = parseSort(url.get("sort"), JOB_SORTS, DEFAULT_JOB_SORT);
  const sorted = sortRows(finished, sort, (job, key) =>
    jobSortValue(job, key, now),
  );
  const header = {
    sort,
    onSort: (column: JobSort) =>
      url.set({ sort: formatSort(toggleSort(sort, column, JOB_SORTS_DESC)) }),
  };
  return (
    <>
      {running.length > 0 ? (
        <ConsoleSection
          label="Running"
          count={running.length}
          className="gap-0"
        >
          <div className={cn(RUNNING, HEAD, "hidden md:grid")}>
            <span>Job</span>
            <span>Progress</span>
            <span className="text-right">CPU</span>
            <span className="text-right">Memory</span>
            <span className="text-right">Time</span>
          </div>
          <ul className={ROWS}>
            {running.map((job) => (
              <RunningRow
                key={job.id}
                job={job}
                now={now}
                showWorkspace={showWorkspace}
              />
            ))}
          </ul>
        </ConsoleSection>
      ) : null}
      {queued.length > 0 ? (
        <ConsoleSection label="Queued" count={queued.length} className="gap-0">
          <ul className={ROWS}>
            {queued.map((job) => (
              <QueuedRow
                key={job.id}
                job={job}
                last={queueLength}
                paused={paused}
                showWorkspace={showWorkspace}
              />
            ))}
          </ul>
        </ConsoleSection>
      ) : null}
      {finished.length > 0 ? (
        <ConsoleSection
          label="Finished"
          count={finished.length}
          className="gap-0"
        >
          <div className={cn(FINISHED, HEAD)}>
            <SortHeader column="job" {...header}>
              Job
            </SortHeader>
            <SortHeader
              column="status"
              {...header}
              className="hidden md:inline-flex"
            >
              Status
            </SortHeader>
            <SortHeader column="time" align="end" {...header}>
              Time
            </SortHeader>
            <SortHeader
              column="memory"
              align="end"
              {...header}
              className="hidden md:inline-flex"
            >
              Peak memory
            </SortHeader>
            <SortHeader column="finished" align="end" {...header}>
              Age
            </SortHeader>
          </div>
          <ul className={ROWS}>
            {sorted.map((job) => (
              <FinishedRow
                key={job.id}
                job={job}
                now={now}
                showWorkspace={showWorkspace}
              />
            ))}
          </ul>
        </ConsoleSection>
      ) : null}
    </>
  );
}
