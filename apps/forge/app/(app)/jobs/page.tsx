"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  Figures,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import { useUrlState } from "@repo/console/use-url-state";
import { HOST_JOB_STATUSES, type HostJobsOverview } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { RowsSkeleton, useAction, WARNING_TEXT } from "@repo/vivado-ui/marks";
import { Pause, Play, Plus } from "lucide-react";
import Link from "next/link";
import { JobLists } from "@/components/jobs/job-lists";
import { JOB_TONE } from "@/components/jobs/marks";
import { WorkspaceList } from "@/components/jobs/workspace-list";
import { Dot, fillTone, Meter } from "@/components/marks";
import { hostJobs, jobRoutes } from "@/lib/host-jobs";
import { formatCores, STATUS_LABEL } from "@/lib/job-format";
import { filterJobs } from "@/lib/job-list";
import { ALL, jobsOverviewQuery } from "@/lib/queries";
import { useLiveQuery } from "@/lib/query";
import { ACTIVE_MS, IDLE_MS, useJobPages } from "@/lib/use-job-pages";

function QueueToggle({ paused }: { paused: boolean }) {
  const { pending, run } = useAction();
  const label = paused ? "Resume queue" : "Pause queue";
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      disabled={pending}
      onClick={() =>
        void run(async () => {
          jobsOverviewQuery.prime(ALL, await hostJobs.setPaused(!paused));
        })
      }
    >
      {paused ? <Play /> : <Pause />}
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

function share(reserved: number, total: number): number {
  return total > 0 ? (reserved / total) * 100 : 0;
}

function Pool({
  overview,
  inUse,
}: {
  overview: HostJobsOverview;
  /** Cores the running jobs really use. */
  inUse: number;
}) {
  const { cpus, memoryGb, disk, hostMemoryAvailableBytes } = overview;
  const diskUsed = share(disk.totalBytes - disk.freeBytes, disk.totalBytes);
  const diskTone = fillTone(diskUsed);
  const meter = (percent: number, label: string, tone = fillTone(0)) => (
    <Meter percent={percent} tone={tone} label={label} className="my-2 w-32" />
  );
  return (
    <Figures
      figures={[
        {
          label: "CPUs reserved",
          value: `${cpus.reserved}/${cpus.total}`,
          detail: (
            <>
              {meter(share(cpus.reserved, cpus.total), "CPUs reserved")}
              {formatCores(inUse)} in use
            </>
          ),
        },
        {
          label: "Memory reserved",
          value: `${memoryGb.reserved}/${memoryGb.total}`,
          detail: (
            <>
              {meter(
                share(memoryGb.reserved, memoryGb.total),
                "Memory reserved",
              )}
              {memoryGb.total - memoryGb.reserved} GB free
            </>
          ),
        },
        {
          label: "Host memory free",
          value:
            hostMemoryAvailableBytes === null
              ? "—"
              : formatBytes(hostMemoryAvailableBytes),
        },
        {
          label: "Disk free",
          value: formatBytes(disk.freeBytes),
          tone:
            diskTone === "warning" || diskTone === "critical"
              ? diskTone
              : "default",
          detail: (
            <>
              {meter(diskUsed, "Disk used", diskTone)}
              of {formatBytes(disk.totalBytes)}
            </>
          ),
        },
      ]}
    />
  );
}

export default function JobsPage() {
  const url = useUrlState();
  const overview = useLiveQuery(jobsOverviewQuery, ALL, (data) =>
    data && data.running + data.queued > 0 ? ACTIVE_MS : IDLE_MS,
  );
  const list = useJobPages();

  if (!overview.data && !overview.loading && !list.jobs) {
    return (
      <ConsolePage>
        <ConsoleTitle title="Jobs" />
        <LoadFailure
          error={overview.error}
          onRetry={() => {
            void overview.reload();
            void list.reload();
          }}
        />
      </ConsolePage>
    );
  }

  const jobs = list.jobs ?? [];
  const query = url.get("q");
  const statuses = url.getAll("status");
  const workspaces = url.getAll("workspace");
  const filtered = filterJobs(jobs, { query, statuses, workspaces });
  const workspaceIds = [...new Set(jobs.map((job) => job.workspaceId))].sort();
  const paused = overview.data?.paused ?? false;
  const inUse = jobs.reduce(
    (sum, job) =>
      job.status === "running" ? sum + (job.usage?.cpus ?? 0) : sum,
    0,
  );

  return (
    <ConsolePage>
      <ConsoleTitle
        title="Jobs"
        actions={
          <>
            {overview.data ? <QueueToggle paused={paused} /> : null}
            <Button asChild size="sm">
              <Link href={jobRoutes.new()}>
                <Plus />
                New job
              </Link>
            </Button>
          </>
        }
        meta={
          overview.data ? (
            <>
              <span>{overview.data.running} running</span>
              <MetaDot />
              <span>{overview.data.queued} queued</span>
              {paused ? (
                <>
                  <MetaDot />
                  <span className={WARNING_TEXT}>queue paused</span>
                </>
              ) : null}
              {overview.error ? (
                <>
                  <MetaDot />
                  <span className="text-status-critical">{overview.error}</span>
                </>
              ) : null}
            </>
          ) : null
        }
      />
      {overview.data ? (
        <Pool overview={overview.data} inUse={inUse} />
      ) : overview.error ? (
        <LoadFailure
          error={overview.error}
          onRetry={() => void overview.reload()}
        />
      ) : (
        <div className="flex flex-wrap gap-12" aria-hidden>
          {["w-24", "w-24", "w-28", "w-28"].map((width, index) => (
            <Skeleton key={index} className={`h-16 ${width}`} />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-6">
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Search labels, commands, ids"
          shown={list.jobs ? filtered.length : undefined}
          total={list.total}
          facets={[
            {
              key: "status",
              label: "Status",
              options: HOST_JOB_STATUSES.filter((status) =>
                jobs.some((job) => job.status === status),
              ).map((status) => ({
                value: status,
                label: STATUS_LABEL[status],
                icon: <Dot tone={JOB_TONE[status]} />,
                hint: jobs.filter((job) => job.status === status).length,
              })),
              selected: statuses,
              onChange: (value) => url.set({ status: value }),
            },
            {
              key: "workspace",
              label: "Workspace",
              options: workspaceIds.map((id) => ({
                value: id,
                label: id,
                hint: jobs.filter((job) => job.workspaceId === id).length,
              })),
              selected: workspaces,
              onChange: (value) => url.set({ workspace: value }),
            },
          ]}
        />
        {!list.jobs ? (
          list.error ? (
            <LoadFailure
              error={list.error}
              onRetry={() => void list.reload()}
            />
          ) : (
            <RowsSkeleton rows={6} />
          )
        ) : filtered.length === 0 ? (
          <EmptyLine label={jobs.length === 0 ? "No jobs" : "No matches"} />
        ) : (
          <div className="flex flex-col gap-8">
            <JobLists
              jobs={filtered}
              queueLength={overview.data?.queued ?? 0}
              paused={paused}
            />
          </div>
        )}
        {list.loadMore || list.loadingMore ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            disabled={list.loadingMore}
            onClick={() => list.loadMore?.()}
          >
            Older
          </Button>
        ) : null}
      </div>

      <WorkspaceList />
    </ConsolePage>
  );
}
