"use client";

import type {
  VivadoArtifact,
  VivadoJob,
  VivadoMessage,
  VivadoMessageSeverity,
  VivadoMetrics,
  VivadoRule,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Meter } from "@repo/ui/meter";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup } from "@repo/ui/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@repo/ui/table";
import { FilterTabs, SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import {
  ArrowUpToLine,
  CircuitBoard,
  Copy,
  Download,
  Loader2,
  RotateCw,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArmedButton } from "./armed-button";
import { download } from "./download";
import { basename, groupArtifacts, isViewable } from "./files";
import {
  DASH,
  formatBytes,
  formatCount,
  formatDuration,
  formatRatio,
  formatSlack,
  matchesQuery,
  shortCommit,
  withParams,
} from "./format";
import { useVivado } from "./host";
import {
  FLOW_LABEL,
  jobElapsedMs,
  jobFigures,
  jobTitle,
  stageSegments,
  usageTone,
} from "./jobs";
import { LinesView } from "./lines-view";
import { textLines } from "./log";
import { LogView } from "./log-view";
import {
  Ago,
  EmptyLine,
  LABEL_CLASS,
  LoadFailure,
  RowsSkeleton,
  SERIOUS_TEXT,
  StatusMark,
  slackClass,
  useAction,
  useNow,
  WARNING_TEXT,
} from "./marks";
import {
  ACTIVE_MS,
  artifactsQuery,
  errorMessage,
  IDLE_MS,
  invalidateJobs,
  jobQuery,
  messagesQuery,
  useVivadoQuery,
} from "./query";
import { Split } from "./split";
import { openTerminal } from "./terminals";
import { useUrlState } from "./use-url-state";

const TABS = ["summary", "messages", "log", "files"] as const;
type JobTab = (typeof TABS)[number];

const MESSAGE_PAGE = 200;
const HEAD = cn(LABEL_CLASS, "h-8");

const SEVERITIES: readonly {
  value: VivadoMessageSeverity;
  label: string;
  className: string;
}[] = [
  { value: "error", label: "Errors", className: "text-status-critical" },
  { value: "critical", label: "Critical", className: SERIOUS_TEXT },
  { value: "warning", label: "Warnings", className: WARNING_TEXT },
  { value: "info", label: "Info", className: "text-muted-foreground" },
];

function isActive(job: VivadoJob | undefined): boolean {
  return job?.status === "queued" || job?.status === "running";
}

function MessageRow({
  message,
  projectId,
}: {
  message: VivadoMessage;
  projectId: string | null;
}) {
  const { routes } = useVivado();
  const severity = SEVERITIES.find((each) => each.value === message.severity);
  const place = message.file
    ? `${message.file}${message.line ? `:${message.line}` : ""}`
    : null;
  return (
    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-b border-border/60 py-2 text-[13px] last:border-0">
      <span className={cn("text-xs leading-5", severity?.className)}>
        {message.severity}
        {message.count > 1 ? (
          <span className="tabular-nums"> ×{message.count}</span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="leading-5 break-words text-accent-strong">
          {message.text}
        </span>
        <span className="flex flex-wrap gap-x-3 font-mono text-[11px] text-muted-foreground">
          {message.id ? <span>{message.id}</span> : null}
          {place && message.file && projectId ? (
            <Link
              href={withParams(routes.project(projectId), {
                tab: "files",
                file: message.file,
                line: message.line ? String(message.line) : null,
              })}
              className="break-all underline-offset-2 hover:text-accent-strong hover:underline"
            >
              {place}
            </Link>
          ) : place ? (
            <span className="break-all">{place}</span>
          ) : null}
        </span>
      </span>
    </li>
  );
}

function Failure({ job }: { job: VivadoJob }) {
  const url = useUrlState();
  const errors = useVivadoQuery(messagesQuery, job.id, {
    refreshKey: job.status,
  });
  const first = (errors.data?.messages ?? []).filter(
    (message) => message.severity === "error",
  );
  return (
    <div className="flex flex-col gap-1">
      {job.error ? (
        <p
          role="alert"
          className="text-sm break-words whitespace-pre-wrap text-status-critical"
        >
          {job.error}
          {job.exitCode !== null && job.exitCode !== 0 ? (
            <span className="text-xs text-muted-foreground">
              {" "}
              exit {job.exitCode}
            </span>
          ) : null}
        </p>
      ) : null}
      {first.length > 0 ? (
        <ul>
          {first.slice(0, 5).map((message, index) => (
            <MessageRow
              key={index}
              message={message}
              projectId={job.projectId}
            />
          ))}
        </ul>
      ) : null}
      {first.length > 5 ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => url.set({ tab: "messages", severity: "error" })}
        >
          {first.length - 5} more
        </Button>
      ) : null}
    </div>
  );
}

const SEGMENT = {
  done: "bg-accent-strong/60",
  running: "bg-status-info animate-pulse motion-reduce:animate-none",
  failed: "bg-status-critical",
} as const;

function Stages({ job, now }: { job: VivadoJob; now: number }) {
  const segments = stageSegments(job.stages, now);
  return (
    <Section title="Stages">
      <div aria-hidden className="flex h-1 gap-0.5">
        {segments.map((segment, index) => (
          <span
            key={index}
            title={`${segment.id} ${formatDuration(segment.ms)}`}
            className={cn("min-w-0.5 rounded-full", SEGMENT[segment.status])}
            style={{ flex: `${segment.share} 1 0%` }}
          />
        ))}
      </div>
      <ol className="flex flex-wrap gap-x-6 gap-y-2">
        {segments.map((segment, index) => (
          <li key={index} className="flex flex-col">
            <span
              className={cn(
                "font-mono text-[11px] text-muted-foreground",
                segment.status === "running" && "text-status-info",
                segment.status === "failed" && "text-status-critical",
              )}
            >
              {segment.id}
              {segment.status === "done" ? null : (
                <span className="sr-only"> {segment.status}</span>
              )}
            </span>
            <span className="text-[13px] tabular-nums text-accent-strong">
              {formatDuration(segment.ms)}
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function slackTone(ns: number | null) {
  if (ns === null) return "muted";
  return ns < 0 ? "critical" : "good";
}

const FROM_LABEL = {
  synth: "synthesis estimate",
  place: "after place",
  route: "routed",
} as const;

function Timing({ metrics }: { metrics: VivadoMetrics }) {
  const { timing, power, unroutedNets, from } = metrics;
  const { fmaxMhz } = jobFigures({ metrics });
  if (!timing && !power && unroutedNets === null) return null;
  return (
    <Section title={from ? `Timing, ${FROM_LABEL[from]}` : "Timing"}>
      <StatGroup className="xl:grid-cols-7">
        {timing ? (
          <>
            <Stat
              label="WNS ns"
              value={formatSlack(timing.wnsNs)}
              tone={slackTone(timing.wnsNs)}
              hint={
                timing.setupFailing > 0
                  ? `${formatCount(timing.setupFailing)} failing`
                  : undefined
              }
            />
            <Stat
              label="TNS ns"
              value={formatSlack(timing.tnsNs)}
              tone={slackTone(timing.tnsNs)}
            />
            <Stat
              label="WHS ns"
              value={formatSlack(timing.whsNs)}
              tone={slackTone(timing.whsNs)}
              hint={
                timing.holdFailing > 0
                  ? `${formatCount(timing.holdFailing)} failing`
                  : undefined
              }
            />
            <Stat
              label="THS ns"
              value={formatSlack(timing.thsNs)}
              tone={slackTone(timing.thsNs)}
            />
            {timing.wpwsNs !== null && timing.wpwsNs < 0 ? (
              <Stat
                label="WPWS ns"
                value={formatSlack(timing.wpwsNs)}
                tone="critical"
              />
            ) : null}
            <Stat
              label="Fmax MHz"
              value={fmaxMhz?.toFixed(1) ?? DASH}
              tone={fmaxMhz === null ? "muted" : "default"}
            />
          </>
        ) : null}
        {power ? (
          <Stat
            label="Power W"
            value={power.totalW.toFixed(3)}
            hint={[
              `${power.dynamicW.toFixed(2)} dynamic`,
              power.junctionC === null ? null : `${power.junctionC} °C`,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        ) : null}
        {unroutedNets !== null ? (
          <Stat
            label="Unrouted nets"
            value={formatCount(unroutedNets)}
            tone={unroutedNets > 0 ? "critical" : "muted"}
          />
        ) : null}
      </StatGroup>
      {timing && timing.clocks.length > 0 ? (
        <Table className="mt-2 max-w-2xl table-fixed">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={HEAD}>Clock</TableHead>
              <TableHead className={cn(HEAD, "w-20 text-right")}>
                Period
              </TableHead>
              <TableHead className={cn(HEAD, "w-20 text-right")}>WNS</TableHead>
              <TableHead className={cn(HEAD, "w-24 text-right")}>
                Fmax
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {timing.clocks.map((clock) => (
              <TableRow
                key={clock.name}
                className="border-border/60 text-xs tabular-nums"
              >
                <TableCell
                  title={clock.name}
                  className="truncate py-1.5 font-mono text-accent-strong"
                >
                  {clock.name}
                </TableCell>
                <TableCell className="py-1.5 text-right">
                  {clock.periodNs.toFixed(3)}
                </TableCell>
                <TableCell
                  className={cn("py-1.5 text-right", slackClass(clock.wnsNs))}
                >
                  {formatSlack(clock.wnsNs)}
                </TableCell>
                <TableCell className="py-1.5 text-right">
                  {clock.fmaxMhz === null
                    ? DASH
                    : `${clock.fmaxMhz.toFixed(1)} MHz`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </Section>
  );
}

function Utilization({ metrics }: { metrics: VivadoMetrics }) {
  const { usage } = jobFigures({ metrics });
  if (metrics.utilization.length === 0) return null;
  return (
    <Section title="Utilization">
      <dl className="grid grid-cols-1 gap-x-12 sm:grid-cols-2">
        {metrics.utilization.map(({ resource, used, available }) => {
          const ratio = usage[resource]?.ratio ?? 0;
          const tone = usageTone(ratio);
          return (
            <div
              key={resource}
              className="grid h-8 grid-cols-[4rem_minmax(2rem,1fr)_7.5rem_2.5rem] items-center gap-3 text-xs tabular-nums"
            >
              <dt className="text-muted-foreground">{resource}</dt>
              <Meter value={ratio} tone={tone} />
              <dd className="text-right text-muted-foreground">
                <span className="text-accent-strong">{formatCount(used)}</span>{" "}
                / {formatCount(available)}
              </dd>
              <dd
                className={cn(
                  "text-right text-accent-strong",
                  tone === "critical" && "text-status-critical",
                  tone === "warning" && WARNING_TEXT,
                )}
              >
                {formatRatio(ratio)}
              </dd>
            </div>
          );
        })}
      </dl>
    </Section>
  );
}

function severityClass(severity: string): string {
  if (/critical/i.test(severity)) return SERIOUS_TEXT;
  if (/error|fatal/i.test(severity)) return "text-status-critical";
  if (/warn/i.test(severity)) return WARNING_TEXT;
  return "text-muted-foreground";
}

function Rules({
  title,
  rules,
}: {
  title: string;
  rules: readonly VivadoRule[] | null;
}) {
  if (!rules) return null;
  return (
    <Section
      title={title}
      count={rules.reduce((sum, rule) => sum + rule.count, 0)}
    >
      {rules.length === 0 ? null : (
        <Table className="table-fixed">
          <colgroup>
            <col className="w-32 sm:w-40" />
            <col />
            <col className="w-14" />
          </colgroup>
          <TableHeader className="sr-only">
            <TableRow>
              <TableHead>Rule</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Count</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.map((rule) => (
              <TableRow
                key={`${rule.rule}:${rule.severity}`}
                className="border-border/60 text-xs"
              >
                <TableCell className="truncate py-1.5 align-top">
                  <span className="block truncate font-mono text-accent-strong">
                    {rule.rule}
                  </span>
                  <span className={severityClass(rule.severity)}>
                    {rule.severity}
                  </span>
                </TableCell>
                <TableCell className="py-1.5 align-top break-words whitespace-normal">
                  {rule.description}
                </TableCell>
                <TableCell className="py-1.5 text-right align-top tabular-nums">
                  {formatCount(rule.count)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

function MessageCounts({ job }: { job: VivadoJob }) {
  const url = useUrlState();
  return (
    <span className="flex flex-wrap items-center gap-x-3">
      {SEVERITIES.filter(
        ({ value }) => value !== "info" && (job.messages[value] ?? 0) > 0,
      ).map(({ value, label, className }) => (
        <button
          key={value}
          type="button"
          onClick={() => url.set({ tab: "messages", severity: value })}
          className={cn(
            "rounded-sm tabular-nums underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            className,
          )}
        >
          {formatCount(job.messages[value] ?? 0)} {label.toLowerCase()}
        </button>
      ))}
    </span>
  );
}

function Summary({ job, now }: { job: VivadoJob; now: number }) {
  const { metrics } = job;
  return (
    <>
      {job.status !== "succeeded" && !isActive(job) ? (
        <Failure job={job} />
      ) : null}
      {job.stages.length > 0 ? <Stages job={job} now={now} /> : null}
      {metrics ? (
        <>
          <Timing metrics={metrics} />
          <Utilization metrics={metrics} />
          <Rules title="DRC" rules={metrics.drc} />
          <Rules title="Methodology" rules={metrics.methodology} />
          <Rules title="Lint" rules={metrics.lint} />
        </>
      ) : null}
      {job.status === "queued" ? (
        <EmptyLine label={`Position ${job.position ?? DASH}`} />
      ) : null}
    </>
  );
}

function Messages({ job }: { job: VivadoJob }) {
  const url = useUrlState();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(MESSAGE_PAGE);
  const read = useVivadoQuery(messagesQuery, job.id, {
    interval: isActive(job) ? ACTIVE_MS * 2 : undefined,
    refreshKey: job.status,
  });
  const severity =
    SEVERITIES.find((each) => each.value === url.get("severity"))?.value ??
    "all";
  const all = read.data?.messages ?? [];
  const found = all.filter((message) =>
    matchesQuery(query, [message.id, message.text, message.file]),
  );
  const shown = found.filter(
    (message) => severity === "all" || message.severity === severity,
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search messages"
          className="w-full sm:w-56"
        />
        <FilterTabs
          value={severity}
          onChange={(value) =>
            url.set({ severity: value === "all" ? null : value })
          }
          className="max-w-full overflow-x-auto [scrollbar-width:none]"
          options={[
            { value: "all" as const, label: "All", count: found.length },
            ...SEVERITIES.map(({ value, label }) => ({
              value,
              label,
              count: found.filter((message) => message.severity === value)
                .length,
            })),
          ]}
        />
      </div>
      {!read.data ? (
        read.error ? (
          <LoadFailure error={read.error} onRetry={() => void read.reload()} />
        ) : (
          <RowsSkeleton rows={8} />
        )
      ) : shown.length === 0 ? (
        <EmptyLine label={all.length === 0 ? "No messages" : "No matches"} />
      ) : (
        <ul>
          {shown.slice(0, limit).map((message, index) => (
            <MessageRow
              key={index}
              message={message}
              projectId={job.projectId}
            />
          ))}
        </ul>
      )}
      {shown.length > limit ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setLimit(limit + MESSAGE_PAGE)}
        >
          {shown.length - limit} more
        </Button>
      ) : null}
    </div>
  );
}

function Report({ jobId, path }: { jobId: string; path: string }) {
  const { client, copyText } = useVivado();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    client
      .raw(`jobs/${jobId}/artifact?path=${encodeURIComponent(path)}`, {
        signal: abort.signal,
      })
      .then((response) => response.text())
      .then((body) => {
        if (!abort.signal.aborted) setText(body);
      })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted) setError(errorMessage(cause));
      });
    return () => abort.abort();
  }, [client, jobId, path]);

  const lines = useMemo(() => textLines(text ?? ""), [text]);
  const width = useMemo(
    () => lines.reduce((most, line) => Math.max(most, line.text.length), 0),
    [lines],
  );
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? lines.filter((line) => line.text.toLowerCase().includes(needle))
    : lines;

  return (
    <>
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-3">
        <span
          title={path}
          className="min-w-0 flex-1 truncate font-mono text-xs text-accent-strong"
        >
          {basename(path)}
        </span>
        <SearchField
          value={query}
          onChange={setQuery}
          className="w-36 min-w-0 sm:w-48"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Copy"
          title="Copy"
          disabled={text === null}
          onClick={() => {
            if (text === null) return;
            copyText(text).then(
              () => toast.success("Copied"),
              (cause: unknown) => toast.error(errorMessage(cause)),
            );
          }}
        >
          <Copy />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="p-3 text-[13px] text-status-critical">
          {error}
        </p>
      ) : text === null ? (
        <div aria-hidden className="flex flex-col gap-2 p-3">
          {["w-1/2", "w-1/3", "w-2/3", "w-2/5", "w-1/2"].map((each, index) => (
            <Skeleton key={index} className={cn("h-3", each)} />
          ))}
        </div>
      ) : (
        <LinesView lines={shown} width={width} label={basename(path)} />
      )}
    </>
  );
}

function ArtifactRow({
  jobId,
  artifact,
  open,
  onOpen,
}: {
  jobId: string;
  artifact: VivadoArtifact;
  open: boolean;
  onOpen: () => void;
}) {
  const host = useVivado();
  const { pending, run } = useAction();
  const save = () =>
    void run(() =>
      download(
        host,
        `jobs/${jobId}/artifact?path=${encodeURIComponent(artifact.path)}&download=1`,
        basename(artifact.path),
      ),
    );
  return (
    <li
      className={cn(
        "flex h-8 items-center gap-1 rounded-md pr-0.5 transition-colors",
        open ? "bg-surface dark:bg-muted" : "hover:bg-surface/60",
      )}
    >
      <button
        type="button"
        title={artifact.path}
        aria-current={open || undefined}
        disabled={pending}
        onClick={isViewable(artifact) ? onOpen : save}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
          open && "font-medium text-accent-strong",
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {basename(artifact.path)}
        </span>
        <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground">
          {formatBytes(artifact.bytes)}
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Download ${basename(artifact.path)}`}
        disabled={pending}
        onClick={save}
        className="text-muted-foreground"
      >
        {pending ? <Loader2 className="animate-spin" /> : <Download />}
      </Button>
    </li>
  );
}

function Artifacts({
  job,
  artifacts,
  error,
  reload,
}: {
  job: VivadoJob;
  artifacts: readonly VivadoArtifact[] | undefined;
  error: string | null;
  reload: () => Promise<void>;
}) {
  const host = useVivado();
  const url = useUrlState();
  const { pending, run } = useAction();
  const [query, setQuery] = useState("");
  const open = url.get("file") || null;
  const groups = groupArtifacts(
    (artifacts ?? []).filter((artifact) =>
      matchesQuery(query, [artifact.path, artifact.kind]),
    ),
  );
  const total = (artifacts ?? []).reduce((sum, each) => sum + each.bytes, 0);
  return (
    <Split
      onBack={() => url.set({ file: null })}
      detail={open ? <Report key={open} jobId={job.id} path={open} /> : null}
      list={
        <>
          <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3">
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder={
                artifacts ? `${artifacts.length} files` : "Search files"
              }
              className="min-w-0 flex-1"
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={pending || !artifacts?.length}
              aria-label="Download all"
              onClick={() =>
                void run(() =>
                  download(
                    host,
                    `jobs/${job.id}/archive`,
                    `${job.projectId ?? "job"}-${job.flow}-${job.id.slice(0, 8)}.tar.gz`,
                  ),
                )
              }
            >
              {pending ? <Loader2 className="animate-spin" /> : <Download />}
              {formatBytes(total)}
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3">
            {!artifacts ? (
              error ? (
                <div className="px-1.5">
                  <LoadFailure error={error} onRetry={() => void reload()} />
                </div>
              ) : (
                <RowsSkeleton rows={8} className="px-2" />
              )
            ) : groups.length === 0 ? (
              <div className="px-1.5">
                <EmptyLine label="No files" />
              </div>
            ) : (
              groups.map((group) => (
                <section key={group.kind}>
                  <h2 className={cn(LABEL_CLASS, "px-2 pt-4 pb-1")}>
                    {group.label}
                  </h2>
                  <ul>
                    {group.files.map((artifact) => (
                      <ArtifactRow
                        key={artifact.path}
                        jobId={job.id}
                        artifact={artifact}
                        open={artifact.path === open}
                        onOpen={() => url.set({ file: artifact.path })}
                      />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </>
      }
    />
  );
}

function JobActions({
  job,
  hasCheckpoint,
}: {
  job: VivadoJob;
  hasCheckpoint: boolean;
}) {
  const { client, routes } = useVivado();
  const router = useRouter();
  const { pending, run } = useAction();
  return (
    <>
      {job.status === "queued" && job.position !== 1 ? (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Move to front"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              await client.post(`jobs/${job.id}/move`, { to: "front" });
              invalidateJobs(client);
            })
          }
        >
          <ArrowUpToLine />
          <span className="hidden sm:inline">Front</span>
        </Button>
      ) : null}
      {hasCheckpoint ? (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Open checkpoint in a Tcl console"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              const terminal = await openTerminal(client, {
                kind: "tcl",
                jobId: job.id,
              });
              router.push(routes.terminals(terminal.id));
            })
          }
        >
          <SquareTerminal />
          <span className="hidden sm:inline">Checkpoint</span>
        </Button>
      ) : null}
      {isActive(job) ? (
        <ArmedButton
          label="Cancel"
          armedLabel="Cancel job"
          icon={<X />}
          onConfirm={async () => {
            jobQuery.prime(
              job.id,
              await client.post<VivadoJob>(`jobs/${job.id}/cancel`),
            );
            invalidateJobs(client);
          }}
        />
      ) : (
        <>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Retry"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                const next = await client.post<VivadoJob>(
                  `jobs/${job.id}/retry`,
                );
                invalidateJobs(client);
                router.push(routes.job(next.id));
              })
            }
          >
            <RotateCw />
            <span className="hidden sm:inline">Retry</span>
          </Button>
          <ArmedButton
            compact
            label="Delete job"
            armedLabel="Delete"
            icon={<Trash2 />}
            onConfirm={async () => {
              await client.del(`jobs/${job.id}`);
              invalidateJobs(client);
              router.push(
                job.projectId ? routes.project(job.projectId) : routes.root,
              );
            }}
          />
        </>
      )}
    </>
  );
}

export function JobSkeleton() {
  const { routes, Frame } = useVivado();
  return (
    <Frame
      title={<Skeleton className="h-4 w-32" />}
      icon={<CircuitBoard />}
      crumbs={[{ label: "Vivado", href: routes.root }]}
      width="wide"
    >
      <Skeleton className="h-1 w-full" />
      <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-6 w-20" />
          </div>
        ))}
      </div>
      <RowsSkeleton rows={6} />
    </Frame>
  );
}

export function JobPage({ jobId }: { jobId: string }) {
  const { routes, Frame } = useVivado();
  const url = useUrlState();
  const query = useVivadoQuery(jobQuery, jobId, {
    interval: (job) => (isActive(job) ? ACTIVE_MS : IDLE_MS),
  });
  const job = query.data;
  const active = isActive(job);
  const now = useNow(1_000, active);
  const artifacts = useVivadoQuery(artifactsQuery, job ? jobId : null, {
    interval: active ? ACTIVE_MS * 3 : undefined,
    refreshKey: job?.status,
  });

  if (!job) {
    if (query.loading) return <JobSkeleton />;
    return (
      <Frame
        title={jobId.slice(0, 8)}
        icon={<CircuitBoard />}
        crumbs={[{ label: "Vivado", href: routes.root }]}
      >
        <LoadFailure
          error={query.error ?? "Not found"}
          onRetry={() => void query.reload()}
        />
      </Frame>
    );
  }

  const files = artifacts.data?.artifacts;
  const tab: JobTab = TABS.find((each) => each === url.get("tab")) ?? "summary";
  const bleed = tab === "log" || tab === "files";
  return (
    <Frame
      title={jobTitle(job)}
      icon={<StatusMark status={job.status} />}
      width="wide"
      bleed={bleed}
      crumbs={[
        { label: "Vivado", href: routes.root },
        ...(job.projectId
          ? [{ label: job.projectId, href: routes.project(job.projectId) }]
          : []),
      ]}
      actions={
        <JobActions
          job={job}
          hasCheckpoint={
            files?.some((artifact) => artifact.path.endsWith(".dcp")) ?? false
          }
        />
      }
      meta={
        <>
          <StatusMark label status={job.status} />
          {job.label ? <span>{FLOW_LABEL[job.flow]}</span> : null}
          <span className="tabular-nums">
            {formatDuration(jobElapsedMs(job, now))}
          </span>
          <Ago value={job.createdAt} />
          {job.git ? (
            <span title={job.git.subject ?? undefined}>
              {job.git.branch ? `${job.git.branch}@` : ""}
              <span className="font-mono">{shortCommit(job.git.commit)}</span>
              {job.git.dirty ? " dirty" : ""}
            </span>
          ) : null}
          <span className="min-w-0 font-mono text-[11px] break-all">
            {job.command}
          </span>
          {job.retryOf ? (
            <Link
              href={routes.job(job.retryOf)}
              className="underline-offset-4 hover:text-accent-strong hover:underline"
            >
              retry of {job.retryOf.slice(0, 7)}
            </Link>
          ) : null}
          <MessageCounts job={job} />
        </>
      }
      tabs={{
        value: tab,
        onChange: (value) =>
          url.set({ tab: value === "summary" ? null : value, file: null }),
        items: [
          { value: "summary", label: "Summary" },
          { value: "messages", label: "Messages" },
          { value: "log", label: "Log" },
          { value: "files", label: "Reports & files", count: files?.length },
        ],
      }}
    >
      {tab === "summary" ? (
        <Summary job={job} now={now} />
      ) : tab === "messages" ? (
        <Messages job={job} />
      ) : tab === "log" ? (
        <LogView key={jobId} jobId={jobId} />
      ) : (
        <Artifacts
          job={job}
          artifacts={files}
          error={artifacts.error}
          reload={artifacts.reload}
        />
      )}
    </Frame>
  );
}
