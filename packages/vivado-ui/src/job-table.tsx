"use client";

import type { VivadoJob, VivadoJobList } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@repo/ui/table";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DASH, formatDuration, formatRatio, shortCommit } from "./format";
import { useVivado } from "./host";
import {
  appendPage,
  FLOW_LABEL,
  type JobFilter,
  jobElapsedMs,
  jobFigures,
  jobListPath,
  jobTitle,
  mergeFirstPage,
  type VivadoResource,
} from "./jobs";
import {
  Ago,
  EmptyLine,
  LABEL_CLASS,
  LoadFailure,
  RowsSkeleton,
  Slack,
  StatusMark,
  useAction,
  useNow,
} from "./marks";
import { ACTIVE_MS, IDLE_MS, jobsQuery, useVivadoQuery } from "./query";

export function hasActiveJob(jobs: readonly VivadoJob[] | undefined): boolean {
  return (jobs ?? []).some(
    (job) => job.status === "queued" || job.status === "running",
  );
}

interface Pages {
  key: string;
  /** The first-page answer already folded in. */
  seen: VivadoJobList | undefined;
  jobs: VivadoJob[];
  /** Undefined until an older page was loaded. */
  cursor: string | null | undefined;
}

/** Jobs under a filter: a live first page, and older ones on request. */
export function useJobPages(filter: JobFilter) {
  const { client } = useVivado();
  const key = jobListPath(filter);
  const first = useVivadoQuery(jobsQuery, key, {
    interval: (page) => (hasActiveJob(page?.jobs) ? ACTIVE_MS : IDLE_MS),
  });
  const [pages, setPages] = useState<Pages>({
    key,
    seen: undefined,
    jobs: [],
    cursor: undefined,
  });
  const more = useAction();

  let current = pages;
  if (current.key !== key) {
    current = { key, seen: undefined, jobs: [], cursor: undefined };
  }
  if (first.data && first.data !== current.seen) {
    current = {
      ...current,
      seen: first.data,
      jobs: mergeFirstPage(current.jobs, first.data),
    };
  }
  if (current !== pages) setPages(current);

  const cursor =
    current.cursor === undefined ? first.data?.nextBefore : current.cursor;
  return {
    jobs: first.data ? current.jobs : undefined,
    error: first.error,
    reload: first.reload,
    loadMore: cursor
      ? () =>
          more.run(async () => {
            const page = await client.get<VivadoJobList>(
              jobListPath(filter, { before: cursor }),
            );
            setPages((held) =>
              held.key === key
                ? {
                    ...held,
                    jobs: appendPage(held.jobs, page.jobs),
                    cursor: page.nextBefore,
                  }
                : held,
            );
          })
      : null,
    loadingMore: more.pending,
  };
}

const FIGURE = "w-16 text-right tabular-nums text-xs";
const HEAD = cn(LABEL_CLASS, "h-8");
const FROM_LG = "hidden @3xl:table-cell";
const FROM_XL = "hidden @5xl:table-cell";

const RESOURCES: readonly { resource: VivadoResource; className: string }[] = [
  { resource: "LUT", className: "hidden @md:table-cell" },
  { resource: "FF", className: FROM_LG },
  { resource: "BRAM", className: FROM_LG },
  { resource: "DSP", className: FROM_LG },
];

function JobRow({
  job,
  now,
  showProject,
  selected,
  onToggle,
}: {
  job: VivadoJob;
  now: number;
  showProject: boolean;
  selected: boolean;
  onToggle: ((id: string) => void) | undefined;
}) {
  const { routes } = useVivado();
  const router = useRouter();
  const figures = jobFigures(job);
  const href = routes.job(job.id);
  const title = jobTitle(job);
  const elapsed = formatDuration(jobElapsedMs(job, now));
  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className="cursor-pointer border-border/60 has-[a:focus-visible]:bg-surface"
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("a,button")
        ) {
          return;
        }
        if (event.metaKey || event.ctrlKey) window.open(href, "_blank");
        else if (!window.getSelection()?.toString()) router.push(href);
      }}
    >
      {onToggle ? (
        <TableCell className="w-8 pr-0">
          <Checkbox
            checked={selected}
            aria-label={`Compare ${title}`}
            onCheckedChange={() => onToggle(job.id)}
          />
        </TableCell>
      ) : null}
      <TableCell className="py-1.5">
        <span className="flex min-w-0 items-center gap-2.5">
          <StatusMark status={job.status} />
          <span className="flex min-w-0 flex-col">
            <Link
              href={href}
              className="truncate text-[13px] font-medium text-accent-strong focus-visible:underline focus-visible:outline-none"
            >
              {title}
            </Link>
            <span className="truncate text-xs text-muted-foreground">
              {[
                showProject ? (job.projectId ?? "local folder") : null,
                job.label ? FLOW_LABEL[job.flow] : null,
                job.error ?? (showProject || job.label ? null : job.command),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </span>
      </TableCell>
      <TableCell className={FIGURE}>
        <Slack ns={figures.wnsNs} />
      </TableCell>
      <TableCell className={cn(FIGURE, FROM_XL)}>
        {figures.fmaxMhz?.toFixed(1) ?? DASH}
      </TableCell>
      {RESOURCES.map(({ resource, className }) => {
        const usage = figures.usage[resource];
        return (
          <TableCell
            key={resource}
            title={
              usage
                ? `${usage.used.toLocaleString("en-US")} / ${usage.available.toLocaleString("en-US")}`
                : undefined
            }
            className={cn(FIGURE, className)}
          >
            {formatRatio(usage?.ratio ?? null)}
          </TableCell>
        );
      })}
      <TableCell className={cn(FIGURE, FROM_XL)}>
        {figures.powerW === null ? DASH : `${figures.powerW.toFixed(2)} W`}
      </TableCell>
      <TableCell className={cn(FIGURE, "hidden w-20 @xl:table-cell")}>
        {elapsed}
      </TableCell>
      <TableCell
        className={cn(FIGURE, FROM_XL, "w-20 font-mono")}
        title={job.git?.subject ?? undefined}
      >
        {shortCommit(job.git?.commit) ?? DASH}
        {job.git?.dirty ? "*" : ""}
      </TableCell>
      <TableCell className="w-14 text-right text-xs text-muted-foreground">
        <Ago value={job.createdAt} />
      </TableCell>
    </TableRow>
  );
}

export function JobTable({
  jobs,
  showProject = false,
  selection,
  onToggle,
}: {
  jobs: readonly VivadoJob[];
  showProject?: boolean;
  selection?: readonly string[];
  onToggle?: (id: string) => void;
}) {
  const now = useNow(1_000, hasActiveJob(jobs));
  return (
    <div className="@container">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {onToggle ? (
              <TableHead className="w-8">
                <span className="sr-only">Compare</span>
              </TableHead>
            ) : null}
            <TableHead className={HEAD}>Job</TableHead>
            <TableHead className={cn(FIGURE, HEAD)}>WNS</TableHead>
            <TableHead className={cn(FIGURE, HEAD, FROM_XL)}>Fmax</TableHead>
            {RESOURCES.map(({ resource, className }) => (
              <TableHead key={resource} className={cn(FIGURE, HEAD, className)}>
                {resource}
              </TableHead>
            ))}
            <TableHead className={cn(FIGURE, HEAD, FROM_XL)}>Power</TableHead>
            <TableHead
              className={cn(FIGURE, HEAD, "hidden w-20 @xl:table-cell")}
            >
              Time
            </TableHead>
            <TableHead className={cn(FIGURE, HEAD, FROM_XL, "w-20")}>
              Commit
            </TableHead>
            <TableHead className={cn(HEAD, "w-14 text-right")}>Age</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((job) => (
            <JobRow
              key={job.id}
              job={job}
              now={now}
              showProject={showProject}
              selected={selection?.includes(job.id) ?? false}
              onToggle={onToggle}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** The table with its loading, failed, empty and older-page states. */
export function JobPages({
  pages,
  ...table
}: {
  pages: ReturnType<typeof useJobPages>;
  showProject?: boolean;
  selection?: readonly string[];
  onToggle?: (id: string) => void;
}) {
  if (!pages.jobs) {
    return pages.error ? (
      <LoadFailure error={pages.error} onRetry={() => void pages.reload()} />
    ) : (
      <RowsSkeleton rows={6} />
    );
  }
  if (pages.jobs.length === 0) return <EmptyLine label="No jobs" />;
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="w-full">
        <JobTable jobs={pages.jobs} {...table} />
      </div>
      {pages.loadMore ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={pages.loadingMore}
          onClick={() => void pages.loadMore?.()}
        >
          Older
        </Button>
      ) : null}
    </div>
  );
}
