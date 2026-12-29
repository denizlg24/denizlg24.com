"use client";

import type {
  MoveVivadoJobInput,
  VivadoJob,
  VivadoOverview,
  VivadoProject,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { DropdownMenuItem } from "@repo/ui/dropdown-menu";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup } from "@repo/ui/stat";
import { RowActions } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CircuitBoard,
  type LucideIcon,
  Pause,
  Play,
  Plus,
  SquareTerminal,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArmedButton } from "./armed-button";
import { FilterBar } from "./filter-bar";
import {
  DASH,
  formatBytes,
  formatDuration,
  formatRatio,
  matchesQuery,
  shortCommit,
} from "./format";
import { useVivado } from "./host";
import { JobPages, useJobPages } from "./job-table";
import {
  currentStage,
  daysUntil,
  FLOW_LABEL,
  jobElapsedMs,
  jobFigures,
  jobListPath,
  jobTitle,
} from "./jobs";
import {
  Ago,
  EmptyLine,
  LoadFailure,
  ROW,
  ROW_CONTROL,
  ROW_LINK,
  RowsSkeleton,
  Slack,
  StatusMark,
  useAction,
  useNow,
} from "./marks";
import { FLOW_OPTIONS, STATUS_OPTIONS } from "./project-page";
import {
  ACTIVE_MS,
  ALL,
  IDLE_MS,
  invalidateJobs,
  jobsQuery,
  overviewQuery,
  projectsQuery,
  useVivadoQuery,
} from "./query";
import { openTerminal } from "./terminals";
import { useUrlState } from "./use-url-state";

const LICENSE_WARN_DAYS = 30;

function busy(overview: VivadoOverview | undefined): boolean {
  return (
    overview !== undefined &&
    (overview.queue.running !== null ||
      (overview.queue.queued > 0 && !overview.queue.paused))
  );
}

function Figures({ overview }: { overview: VivadoOverview }) {
  const { running, queued, paused } = overview.queue;
  const now = useNow(1_000, running !== null);
  const { disk, memory, license } = overview;
  const days = license.expiresAt ? daysUntil(license.expiresAt, now) : null;
  const stage = running ? currentStage(running) : null;
  return (
    <StatGroup className="lg:grid-cols-5">
      <Stat
        label="Running"
        value={running ? formatDuration(jobElapsedMs(running, now)) : DASH}
        tone={running ? "default" : "muted"}
        hint={
          running
            ? [running.projectId, stage?.id ?? FLOW_LABEL[running.flow]]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
      />
      <Stat
        label="Queued"
        value={queued}
        tone={queued > 0 ? "default" : "muted"}
        hint={paused ? "Paused" : undefined}
      />
      <Stat
        label="Disk free"
        value={formatBytes(disk.freeBytes)}
        tone={
          disk.freeBytes < disk.reserveBytes
            ? "critical"
            : disk.freeBytes < disk.reserveBytes * 2
              ? "warning"
              : "default"
        }
        hint={`of ${formatBytes(disk.totalBytes)}`}
      />
      <Stat
        label="Memory"
        value={memory ? formatBytes(memory.usedBytes) : DASH}
        tone={
          memory?.limitBytes && memory.usedBytes / memory.limitBytes > 0.9
            ? "warning"
            : memory
              ? "default"
              : "muted"
        }
        hint={
          memory?.limitBytes
            ? `of ${formatBytes(memory.limitBytes)}`
            : undefined
        }
      />
      <Stat
        label="License"
        value={
          !license.present
            ? "None"
            : days === null
              ? "Valid"
              : days < 0
                ? "Expired"
                : `${days}d`
        }
        tone={
          !license.present || (days !== null && days < 0)
            ? "critical"
            : days !== null && days < LICENSE_WARN_DAYS
              ? "warning"
              : "default"
        }
        hint={
          license.expiresAt
            ? new Date(license.expiresAt).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })
            : undefined
        }
      />
    </StatGroup>
  );
}

const MOVES: readonly {
  to: MoveVivadoJobInput["to"];
  label: string;
  icon: LucideIcon;
}[] = [
  { to: "front", label: "Move to front", icon: ArrowUpToLine },
  { to: "up", label: "Move up", icon: ArrowUp },
  { to: "down", label: "Move down", icon: ArrowDown },
  { to: "back", label: "Move to back", icon: ArrowDownToLine },
];

function QueueRow({
  job,
  last,
  paused,
}: {
  job: VivadoJob;
  /** Position of the last queued job. */
  last: number;
  paused: boolean;
}) {
  const { client, routes } = useVivado();
  const running = job.status === "running";
  const now = useNow(1_000, running);
  const { pending, run } = useAction();
  const stage = currentStage(job);
  const move = (to: MoveVivadoJobInput["to"]) =>
    run(async () => {
      await client.post(`jobs/${job.id}/move`, { to });
      invalidateJobs(client);
    });
  const stuck = (to: MoveVivadoJobInput["to"]) =>
    to === "front" || to === "up" ? job.position === 1 : job.position === last;
  return (
    <li
      className={cn(
        ROW,
        "flex min-h-11 items-center gap-3 border-b border-border/60 last:border-0",
      )}
    >
      <span className="flex w-4 shrink-0 justify-center text-xs tabular-nums text-muted-foreground">
        {running ? <StatusMark status="running" /> : job.position}
      </span>
      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-3">
        <Link href={routes.job(job.id)} className={ROW_LINK}>
          {jobTitle(job)}
        </Link>
        <span className="truncate text-xs text-muted-foreground">
          {[
            job.projectId ?? "local folder",
            job.label ? FLOW_LABEL[job.flow] : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end text-xs text-muted-foreground sm:flex-row sm:gap-3">
        {running ? (
          <>
            <span className="max-w-32 truncate font-mono">{stage?.id}</span>
            <span className="tabular-nums text-accent-strong">
              {formatDuration(jobElapsedMs(job, now))}
            </span>
          </>
        ) : (
          <span>{paused ? "Paused" : <Ago value={job.createdAt} />}</span>
        )}
      </span>
      <span className={cn(ROW_CONTROL, "flex shrink-0 items-center")}>
        {running ? null : (
          <>
            <span className="hidden items-center sm:flex">
              {MOVES.map(({ to, label, icon: Icon }) => (
                <Button
                  key={to}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={label}
                  title={label}
                  disabled={pending || stuck(to)}
                  onClick={() => void move(to)}
                  className="text-muted-foreground"
                >
                  <Icon />
                </Button>
              ))}
            </span>
            <RowActions label="Move" className="sm:hidden">
              {MOVES.map(({ to, label, icon: Icon }) => (
                <DropdownMenuItem
                  key={to}
                  disabled={pending || stuck(to)}
                  onSelect={() => void move(to)}
                >
                  <Icon />
                  {label}
                </DropdownMenuItem>
              ))}
            </RowActions>
          </>
        )}
        <ArmedButton
          compact
          label="Cancel job"
          armedLabel="Cancel"
          icon={<X />}
          onConfirm={async () => {
            await client.post(`jobs/${job.id}/cancel`);
            invalidateJobs(client);
          }}
        />
      </span>
    </li>
  );
}

function Queue({ overview }: { overview: VivadoOverview }) {
  const { client } = useVivado();
  const { pending, run } = useAction();
  const { running, queued, paused } = overview.queue;
  const waiting = useVivadoQuery(
    jobsQuery,
    queued > 0 ? jobListPath({ status: "queued" }, { limit: 200 }) : null,
    { interval: ACTIVE_MS, refreshKey: String(queued) },
  );
  const jobs = (waiting.data?.jobs ?? [])
    .filter((job) => job.id !== running?.id)
    .sort((left, right) => (left.position ?? 0) - (right.position ?? 0));
  return (
    <Section
      title="Queue"
      count={queued + (running ? 1 : 0)}
      actions={
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              overviewQuery.prime(
                ALL,
                await client.put<VivadoOverview>("queue", { paused: !paused }),
              );
            })
          }
        >
          {paused ? <Play /> : <Pause />}
          {paused ? "Resume" : "Pause"}
        </Button>
      }
    >
      {running || jobs.length > 0 ? (
        <ol>
          {running ? (
            <QueueRow key={running.id} job={running} last={0} paused={false} />
          ) : null}
          {jobs.map((job) => (
            <QueueRow
              key={job.id}
              job={job}
              last={jobs.length}
              paused={paused}
            />
          ))}
        </ol>
      ) : queued > 0 && !waiting.error ? (
        <RowsSkeleton rows={Math.min(queued, 4)} />
      ) : waiting.error && queued > 0 ? (
        <LoadFailure
          error={waiting.error}
          onRetry={() => void waiting.reload()}
        />
      ) : (
        <EmptyLine label={paused ? "Paused" : "Idle"} />
      )}
    </Section>
  );
}

function ProjectRow({ project }: { project: VivadoProject }) {
  const { routes } = useVivado();
  const { git, design, lastJob } = project;
  const figures = lastJob ? jobFigures(lastJob) : null;
  const target = [design.xpr ?? design.top, design.part].filter(Boolean);
  return (
    <li
      className={cn(
        ROW,
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-b border-border/60 py-2 last:border-0 @3xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)_minmax(0,1.4fr)_minmax(0,1.6fr)_4.5rem]",
      )}
    >
      <Link href={routes.project(project.id)} className={ROW_LINK}>
        {project.id}
      </Link>
      <span
        className={cn(
          "col-start-1 truncate text-xs text-muted-foreground @3xl:col-start-auto",
          !git && "hidden @3xl:block",
        )}
      >
        {git ? (
          <>
            {git.branch ?? "detached"}
            <span className="font-mono">@{shortCommit(git.commit)}</span>
            {git.dirty ? (
              <span className="text-accent-strong"> dirty</span>
            ) : null}
            {git.behind ? (
              <span className="text-accent-strong"> ↓{git.behind}</span>
            ) : null}
          </>
        ) : (
          DASH
        )}
      </span>
      <span
        className={cn(
          "col-start-1 truncate font-mono text-[11px] text-muted-foreground @3xl:col-start-auto",
          target.length === 0 && "hidden @3xl:block",
        )}
      >
        {target.length > 0 ? target.join(" · ") : DASH}
      </span>
      <span className="col-span-2 flex min-w-0 items-center gap-2 text-xs tabular-nums text-muted-foreground @3xl:col-span-1">
        {project.state === "cloning" ? (
          <>
            <StatusMark status="running" />
            Cloning
          </>
        ) : project.state === "failed" ? (
          <>
            <StatusMark status="failed" />
            <span className="truncate">Clone failed</span>
          </>
        ) : lastJob ? (
          <>
            <StatusMark status={lastJob.status} />
            <span className="shrink-0">{FLOW_LABEL[lastJob.flow]}</span>
            {figures?.wnsNs !== null && figures ? (
              <Slack ns={figures.wnsNs} />
            ) : null}
            <span className="truncate">
              {(["LUT", "FF", "BRAM", "DSP"] as const)
                .flatMap((resource) => {
                  const usage = figures?.usage[resource];
                  return usage ? `${resource} ${formatRatio(usage.ratio)}` : [];
                })
                .join("  ")}
            </span>
          </>
        ) : (
          "No jobs"
        )}
      </span>
      <span className="col-start-2 row-start-1 text-right whitespace-nowrap text-xs text-muted-foreground @3xl:col-start-auto @3xl:row-start-auto">
        <Ago value={lastJob?.createdAt ?? project.createdAt} />
      </span>
    </li>
  );
}

function Projects() {
  const url = useUrlState();
  const query = useVivadoQuery(projectsQuery, ALL, {
    interval: (data) =>
      data?.projects.some(
        (project) =>
          project.state === "cloning" ||
          project.lastJob?.status === "running" ||
          project.lastJob?.status === "queued",
      )
        ? ACTIVE_MS
        : IDLE_MS,
  });
  const projects = query.data?.projects ?? [];
  const activity = (project: VivadoProject) =>
    project.lastJob?.createdAt ?? project.createdAt;
  const shown = projects
    .filter((project) =>
      matchesQuery(url.get("p"), [
        project.id,
        project.git?.branch,
        project.git?.remote,
        project.design.top,
        project.design.part,
      ]),
    )
    .sort((left, right) => activity(right).localeCompare(activity(left)));
  return (
    <Section
      title="Projects"
      count={
        query.data
          ? shown.length === projects.length
            ? projects.length
            : `${shown.length}/${projects.length}`
          : undefined
      }
    >
      {!query.data ? (
        query.error ? (
          <LoadFailure
            error={query.error}
            onRetry={() => void query.reload()}
          />
        ) : (
          <RowsSkeleton rows={4} />
        )
      ) : projects.length === 0 ? (
        <EmptyLine label="No projects" />
      ) : (
        <>
          {projects.length > 5 || url.get("p") ? (
            <FilterBar searchKey="p" placeholder="Search projects" />
          ) : null}
          {shown.length === 0 ? (
            <EmptyLine label="No matches" />
          ) : (
            <div className="@container">
              <ul>
                {shown.map((project) => (
                  <ProjectRow key={project.id} project={project} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

function RecentJobs() {
  const url = useUrlState();
  const projects = useVivadoQuery(projectsQuery, ALL);
  const pages = useJobPages({
    q: url.get("q"),
    status: url.get("status"),
    flow: url.get("flow"),
    project: url.get("project"),
  });
  return (
    <Section title="Jobs">
      <FilterBar
        placeholder="Search jobs"
        facets={[
          {
            key: "project",
            label: "Project",
            options: (projects.data?.projects ?? []).map((project) => ({
              value: project.id,
              hint: project.jobCount,
            })),
          },
          { key: "flow", label: "Flow", options: FLOW_OPTIONS },
          { key: "status", label: "Status", options: STATUS_OPTIONS },
        ]}
      />
      <JobPages pages={pages} showProject />
    </Section>
  );
}

function FiguresSkeleton() {
  return (
    <div
      aria-hidden
      className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:grid-cols-5"
    >
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-6 w-20" />
          <Skeleton className="h-3 w-12" />
        </div>
      ))}
    </div>
  );
}

export function VivadoSkeleton() {
  const { Frame } = useVivado();
  return (
    <Frame title="Vivado" icon={<CircuitBoard />} width="wide">
      <FiguresSkeleton />
      <RowsSkeleton rows={3} />
      <RowsSkeleton rows={6} />
    </Frame>
  );
}

export function VivadoPage() {
  const { client, routes, Frame } = useVivado();
  const router = useRouter();
  const { pending, run } = useAction();
  const query = useVivadoQuery(overviewQuery, ALL, {
    interval: (overview) => (busy(overview) ? ACTIVE_MS : IDLE_MS),
  });
  const overview = query.data;
  return (
    <Frame
      title="Vivado"
      icon={<CircuitBoard />}
      width="wide"
      meta={
        overview ? (
          <>
            <span>{overview.version ?? "Not installed"}</span>
            {overview.desktopRunning ? <span>Desktop open</span> : null}
            <Link
              href={routes.terminals()}
              className="rounded-sm underline-offset-4 hover:text-accent-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Terminals
            </Link>
          </>
        ) : null
      }
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                const terminal = await openTerminal(client, { kind: "shell" });
                router.push(routes.terminals(terminal.id));
              })
            }
          >
            <SquareTerminal />
            Shell
          </Button>
          <Button size="sm" asChild>
            <Link href={routes.newProject}>
              <Plus />
              New project
            </Link>
          </Button>
        </>
      }
    >
      {overview ? (
        <>
          <Figures overview={overview} />
          <Queue overview={overview} />
        </>
      ) : query.error ? (
        <LoadFailure error={query.error} onRetry={() => void query.reload()} />
      ) : (
        <>
          <FiguresSkeleton />
          <RowsSkeleton rows={1} />
        </>
      )}
      <Projects />
      <RecentJobs />
    </Frame>
  );
}
