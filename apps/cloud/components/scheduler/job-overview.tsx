"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  formatResourceId,
  type JobProperties,
  type Resource,
  type SchedulerRun,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Loader2, Pause, Play, Zap } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { CodeBlock } from "@/components/console/code-block";
import { useNow } from "@/components/console/use-now";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { LinkedResources } from "@/components/product/linked";
import { useResourceEdit } from "@/components/resource/edit-context";
import { useResourceReferences } from "@/components/resource/references";
import { shortAge, shortDuration } from "@/lib/console/format";
import { type JobResource, targetSite } from "@/lib/console/job-model";
import { resourceHref, resourceTabHref } from "@/lib/console/routes";
import {
  describeCron,
  outcomeLabel,
  RUN_TONE_FILL,
  RUN_TONE_TEXT,
  runTone,
} from "@/lib/console/schedule";
import { ALL, estateQuery, jobRunsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { schedulerApi } from "@/lib/scheduler-api";
import { DstLine, NextFires, useDstWarnings } from "./job-fields";

const SPARK_RUNS = 50;

function Label({ children }: { children: ReactNode }) {
  return (
    <dt className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
      {children}
    </dt>
  );
}

function SiteChip({
  group,
  site,
  slot,
}: {
  group: string;
  site: string;
  slot: string;
}) {
  const estate = useQuery(estateQuery, ALL);
  const id = formatResourceId({
    group,
    type: "Deniz.Web/sites",
    names: [site],
  });
  const resource = estate.data?.find((entry) => entry.id === id);
  const missing = estate.data !== undefined && !resource;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Link
        href={resourceHref(id) ?? "#"}
        className={cn(
          "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors",
          missing
            ? "bg-status-critical/10 text-status-critical"
            : "bg-surface text-accent-strong hover:bg-muted",
        )}
      >
        <ResourceMark
          type="Deniz.Web/sites"
          framework={resource ? frameworkOf(resource) : null}
          size="sm"
        />
        <span className="truncate">{site}</span>
      </Link>
      <span className="font-mono text-xs text-muted-foreground">{slot}</span>
    </span>
  );
}

function Target({ job }: { job: JobResource }) {
  const { target } = job.properties;
  if (target.kind === "url") {
    return (
      <dd className="flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {target.method}
          </span>
          <a
            href={target.url}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 truncate font-mono text-xs text-accent-strong hover:underline"
          >
            {target.url}
          </a>
        </span>
      </dd>
    );
  }
  const site = targetSite(job.properties) ?? "";
  return (
    <dd className="flex min-w-0 flex-col gap-1.5">
      <SiteChip group={job.group} site={site} slot={target.slot} />
      {target.kind === "site" ? (
        <span className="flex min-w-0 items-baseline gap-2 font-mono text-xs">
          <span className="text-muted-foreground">{target.method}</span>
          <span className="truncate text-accent-strong">{target.path}</span>
        </span>
      ) : (
        <CodeBlock
          code={target.command.join(" ")}
          prompt={target.shell ? "sh -c" : "$"}
          maxHeight="max-h-24"
        />
      )}
    </dd>
  );
}

function LastRun({
  run,
  fallback,
  now,
}: {
  run: SchedulerRun | null;
  fallback: JobProperties["lastRun"];
  now: number;
}) {
  const status = run?.status ?? fallback?.status ?? null;
  const at = run?.startedAt ?? fallback?.at ?? null;
  const duration = run?.durationMs ?? fallback?.durationMs ?? null;
  if (!status || !at) {
    return <dd className="text-[13px] text-muted-foreground">—</dd>;
  }
  const tone = runTone(status);
  return (
    <dd className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]">
      <span
        className={cn("size-2 shrink-0 rounded-full", RUN_TONE_FILL[tone])}
      />
      <span className={cn("font-medium", RUN_TONE_TEXT[tone])}>
        {outcomeLabel(status)}
      </span>
      {run?.httpStatus != null ? (
        <span className="font-mono text-xs text-foreground tabular-nums">
          {run.httpStatus}
        </span>
      ) : null}
      {duration !== null ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {shortDuration(duration)}
        </span>
      ) : null}
      <time
        dateTime={at}
        title={new Date(at).toLocaleString()}
        className="text-xs text-muted-foreground tabular-nums"
      >
        {shortAge(at, now)}
      </time>
    </dd>
  );
}

/** Newest on the right, one bar per run, failures full height. */
function Sparkline({ runs }: { runs: readonly SchedulerRun[] }) {
  const shown = runs.slice(0, SPARK_RUNS).reverse();
  const succeeded = shown.filter((run) => run.status === "success").length;
  return (
    <div className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={`${succeeded} of ${shown.length} runs succeeded`}
        className="flex h-7 max-w-lg items-end gap-px"
      >
        {Array.from({ length: SPARK_RUNS - shown.length }, (_, index) => (
          <span
            key={`empty-${index}`}
            className="h-px min-w-[2px] flex-1 bg-border"
          />
        ))}
        {shown.map((run) => {
          const tone = runTone(run.status);
          return (
            <span
              key={run.id}
              title={`${outcomeLabel(run.status)} · ${new Date(run.startedAt).toLocaleString()}`}
              className={cn(
                "min-w-[2px] flex-1",
                RUN_TONE_FILL[tone],
                tone === "good"
                  ? "h-2/5 opacity-60"
                  : tone === "muted"
                    ? "h-1/4"
                    : "h-full",
              )}
            />
          );
        })}
      </div>
      <p className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
        <span>
          <span className="text-accent-strong">{succeeded}</span>/{shown.length}{" "}
          succeeded
        </span>
      </p>
    </div>
  );
}

type RunNotice =
  | { kind: "started" }
  | { kind: "running" }
  | { kind: "failed"; message: string };

function JobActions({ job, onRan }: { job: JobResource; onRan: () => void }) {
  const { apply, writer } = useResourceEdit();
  const [pending, setPending] = useState<"run" | "toggle" | null>(null);
  const [notice, setNotice] = useState<RunNotice | null>(null);
  const enabled = job.properties.enabled;

  const runNow = async () => {
    setPending("run");
    setNotice(null);
    try {
      const result = await schedulerApi.run(job.id);
      setNotice({ kind: result.started ? "started" : "running" });
      onRan();
    } catch (error) {
      setNotice({ kind: "failed", message: errorMessage(error) });
    } finally {
      setPending(null);
    }
  };

  const toggle = async () => {
    setPending("toggle");
    setNotice(null);
    try {
      await apply({ properties: { enabled: !enabled } });
    } catch (error) {
      setNotice({ kind: "failed", message: errorMessage(error) });
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={pending !== null || !enabled}
          onClick={() => void runNow()}
        >
          {pending === "run" ? <Loader2 className="animate-spin" /> : <Zap />}
          Run now
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending !== null || !writer}
          onClick={() => void toggle()}
        >
          {pending === "toggle" ? (
            <Loader2 className="animate-spin" />
          ) : enabled ? (
            <Pause />
          ) : (
            <Play />
          )}
          {enabled ? "Disable" : "Enable"}
        </Button>
      </div>
      {notice?.kind === "started" ? (
        <p role="status" className="text-xs text-status-good">
          Started
        </p>
      ) : notice?.kind === "running" ? (
        <p role="status" className="text-xs text-muted-foreground">
          Already running
        </p>
      ) : notice?.kind === "failed" ? (
        <p role="alert" className="text-xs break-words text-status-critical">
          {notice.message}
        </p>
      ) : null}
    </div>
  );
}

/** A scheduled job's Overview: when it fires, what it calls, how it has gone. */
export function JobOverview({ job }: { job: JobResource }) {
  const now = useNow();
  const runs = useQuery(jobRunsQuery, job.id, { intervalMs: 30_000 });
  const { uses, loading: refsLoading } = useResourceReferences(job.id);
  const { schedule, enabled } = job.properties;
  const words = describeCron(schedule.expression);
  const warnings = useDstWarnings(schedule.expression, schedule.timeZone);
  const latest = runs.data?.[0] ?? null;
  const runsHref = resourceTabHref(job.id, "runs");

  return (
    <div className="flex flex-col gap-12">
      <section
        aria-label="Schedule"
        className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"
      >
        <div className="flex min-w-0 flex-col gap-6">
          <dl className="grid min-w-0 gap-x-8 gap-y-5 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
              <Label>Schedule</Label>
              <dd className="flex min-w-0 flex-col gap-1">
                <span className="font-calistoga text-2xl leading-tight text-accent-strong">
                  {words ?? schedule.expression}
                </span>
                <span className="flex flex-wrap items-baseline gap-x-2 font-mono text-xs text-muted-foreground">
                  <code className="text-foreground">{schedule.expression}</code>
                  <span>{schedule.timeZone}</span>
                </span>
              </dd>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label>State</Label>
              <dd className="inline-flex items-center gap-2 text-[13px]">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    enabled ? "bg-status-good" : "bg-muted-foreground/50",
                  )}
                />
                <span
                  className={cn(
                    "font-medium",
                    enabled ? "text-accent-strong" : "text-muted-foreground",
                  )}
                >
                  {enabled ? "Enabled" : "Disabled"}
                </span>
              </dd>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label>Last run</Label>
              {runs.loading ? (
                <Skeleton className="h-4 w-40" />
              ) : (
                <LastRun
                  run={latest}
                  fallback={job.properties.lastRun}
                  now={now}
                />
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
              <Label>Target</Label>
              <Target job={job} />
            </div>
          </dl>
          <JobActions job={job} onRan={() => void runs.reload()} />
          <DstLine warnings={warnings} />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <dl className="flex flex-col gap-1.5">
            <Label>Next</Label>
            <dd>
              {enabled ? (
                <NextFires
                  expression={schedule.expression}
                  timeZone={schedule.timeZone}
                />
              ) : (
                <span className="text-[13px] text-muted-foreground">
                  Disabled
                </span>
              )}
            </dd>
          </dl>
        </div>
      </section>

      <Section
        title="Runs"
        count={runs.data ? Math.min(runs.data.length, SPARK_RUNS) : undefined}
        actions={
          runsHref && runs.data && runs.data.length > 0 ? (
            <Link
              href={runsHref}
              className="text-xs text-muted-foreground hover:text-accent-strong"
            >
              All
            </Link>
          ) : null
        }
      >
        {runs.data ? (
          runs.data.length === 0 ? (
            <p className="text-xs text-muted-foreground">—</p>
          ) : (
            <Sparkline runs={runs.data} />
          )
        ) : runs.error ? (
          <p role="alert" className="text-xs break-words text-status-critical">
            {runs.error}
          </p>
        ) : (
          <Skeleton className="h-8" />
        )}
      </Section>

      <LinkedResources
        title="Uses"
        references={uses}
        direction="uses"
        loading={refsLoading}
        selfId={job.id}
      />
    </div>
  );
}

/** Picron as the platform holds it: read-only. */
export function SchedulerOverview({ resource }: { resource: Resource }) {
  if (resource.type !== "Deniz.Scheduler/schedulers") return null;
  const { baseUrl, health } = resource.properties;
  const tone =
    health === "healthy"
      ? "text-status-good"
      : health === "degraded"
        ? "text-status-warning"
        : health === "unreachable"
          ? "text-status-critical"
          : "text-muted-foreground";
  return (
    <dl className="grid gap-x-10 gap-y-5 sm:grid-cols-[repeat(auto-fit,minmax(12rem,max-content))]">
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label>Health</Label>
        <dd className={cn("text-[15px] font-medium", tone)}>{health}</dd>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label>URL</Label>
        <dd className="font-mono text-xs text-accent-strong">{baseUrl}</dd>
      </div>
    </dl>
  );
}
