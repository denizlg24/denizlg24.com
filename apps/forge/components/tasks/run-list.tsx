"use client";

import { formatDurationMs } from "@repo/cloud-ui/format";
import { LABEL_CLASS } from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import type { SafeTaskRun } from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Ago, Dot, RUN_TONE, TONE_TEXT, type Tone } from "@/components/marks";
import { RUNS_PAGE_SIZE, runsKey, taskRunsQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  type FactTone,
  RUN_TABLE_ROWS,
  type RunReport,
  runReport,
} from "@/lib/run-report";
import { isActive, RUN_OUTCOME_LABELS, runDurationMs } from "@/lib/tasks";

const FACT_TONE: Record<FactTone, Tone> = {
  good: "good",
  warning: "warning",
  critical: "critical",
  muted: "muted",
};

const ROW =
  "grid min-h-10 grid-cols-[1rem_minmax(0,1fr)_5rem] items-center gap-x-3 md:grid-cols-[1rem_7rem_10rem_5rem_minmax(0,1fr)]";

function firstLine(text: string | null): string | null {
  if (!text) return null;
  const line = text.split("\n").find((entry) => entry.trim() !== "");
  return line ? line.slice(0, 200) : null;
}

function summaryOf(run: SafeTaskRun, report: RunReport): string | null {
  if (run.error) return firstLine(run.error);
  const facts = report.facts.slice(0, 3);
  if (facts.length > 0) {
    return facts.map((fact) => `${fact.label} ${fact.value}`).join(" · ");
  }
  return firstLine(run.output);
}

function ReportFacts({ report }: { report: RunReport }) {
  if (report.facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
      {report.facts.map((fact) => (
        <div key={fact.label} className="min-w-0">
          <dt className={LABEL_CLASS}>{fact.label}</dt>
          <dd
            className={cn(
              "mt-0.5 truncate text-[13px] tabular-nums",
              fact.mono && "font-mono text-xs",
              fact.tone
                ? TONE_TEXT[FACT_TONE[fact.tone]]
                : "text-accent-strong",
              fact.tone === "muted" && "text-accent-strong",
            )}
            title={fact.value}
          >
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReportTables({ report }: { report: RunReport }) {
  return (
    <>
      {report.tables.map((table) => (
        <div key={table.label} className="flex min-w-0 flex-col gap-1.5">
          <div className={cn(LABEL_CLASS, "flex items-center gap-2")}>
            <span
              className={
                table.tone && table.tone !== "muted"
                  ? TONE_TEXT[FACT_TONE[table.tone]]
                  : undefined
              }
            >
              {table.label}
            </span>
            <span className="tabular-nums text-muted-foreground/70">
              {table.total > table.rows.length
                ? `${table.rows.length} of ${table.total}`
                : table.total}
            </span>
          </div>
          <div className="max-h-72 overflow-auto [scrollbar-width:thin]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b">
                  {table.columns.map((column) => (
                    <th
                      key={column}
                      className={cn(LABEL_CLASS, "py-1 pr-4 font-medium")}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {table.rows.map((row, index) => (
                  <tr key={index}>
                    {row.map((cell, column) => (
                      <td
                        key={column}
                        className={cn(
                          "max-w-[28rem] truncate py-1 pr-4 font-mono text-[11px]",
                          column === 0
                            ? "text-accent-strong"
                            : "text-muted-foreground",
                        )}
                        title={cell}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {table.total > RUN_TABLE_ROWS ? (
            <span className="text-[11px] text-muted-foreground">
              {table.total - RUN_TABLE_ROWS} more in the raw report
            </span>
          ) : null}
        </div>
      ))}
    </>
  );
}

function RunDetail({ run, report }: { run: SafeTaskRun; report: RunReport }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-5 border-l-2 border-border py-3 pr-2 pl-4 md:ml-[0.4rem]">
      {run.error ? (
        <pre className="max-h-64 overflow-auto rounded-md bg-status-critical/5 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-status-critical [scrollbar-width:thin]">
          {run.error}
        </pre>
      ) : null}
      <ReportFacts report={report} />
      <ReportTables report={report} />
      {run.output ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL_CLASS}>Output</span>
          <pre className="max-h-80 overflow-auto rounded-md bg-surface/50 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-accent-strong [scrollbar-width:thin]">
            {run.output}
          </pre>
        </div>
      ) : null}
      {run.status === "running" && !run.output ? (
        <span className="text-xs text-muted-foreground">Running…</span>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
        <span>{run.id}</span>
        {run.failureNotifiedAt ? (
          <span>
            notified <Ago value={run.failureNotifiedAt} suffix />
          </span>
        ) : null}
        <button
          type="button"
          aria-expanded={raw}
          onClick={() => setRaw((value) => !value)}
          className="underline-offset-4 hover:text-accent-strong hover:underline"
        >
          {raw ? "Hide raw" : "Raw"}
        </button>
      </div>
      {raw ? (
        <pre className="max-h-96 overflow-auto rounded-md bg-surface/50 px-3 py-2 font-mono text-[11px] leading-relaxed text-accent-strong [scrollbar-width:thin]">
          {JSON.stringify(run, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

function RunRow({
  run,
  open,
  onToggle,
}: {
  run: SafeTaskRun;
  open: boolean;
  onToggle: () => void;
}) {
  const now = useNow(1_000, run.status === "running");
  const duration = runDurationMs(run, now);
  const report = runReport(run.metadata);
  const summary = summaryOf(run, report);
  const started = run.startedAt ?? run.createdAt;
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          ROW,
          "-mx-2 px-2 py-1.5 text-left transition-colors hover:bg-surface/60",
        )}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="flex min-w-0 items-center gap-2 text-[13px]">
          <Dot tone={RUN_TONE[run.status]} pulse={run.status === "running"} />
          <span className={TONE_TEXT[RUN_TONE[run.status]]}>
            {RUN_OUTCOME_LABELS[run.status]}
          </span>
        </span>
        <span className="hidden min-w-0 flex-col md:flex">
          <span className="text-xs text-accent-strong">
            {new Date(started).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            })}
          </span>
          <Ago
            value={started}
            suffix
            className="text-[11px] text-muted-foreground"
          />
        </span>
        <span className="text-right font-mono text-xs tabular-nums text-muted-foreground md:text-left">
          {duration === null ? "—" : formatDurationMs(duration)}
        </span>
        <span
          className={cn(
            "hidden truncate font-mono text-[11px] md:block",
            run.error ? "text-status-critical" : "text-muted-foreground",
          )}
        >
          {summary ?? ""}
        </span>
      </button>
      {open ? <RunDetail run={run} report={report} /> : null}
    </li>
  );
}

function RunPage({
  taskId,
  page,
  open,
  onToggle,
  onLoaded,
}: {
  taskId: string;
  page: number;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onLoaded?: (state: { total: number; activeId: string | null }) => void;
}) {
  const [active, setActive] = useState(false);
  const runs = useQuery(taskRunsQuery, runsKey(taskId, page), {
    intervalMs: page === 1 ? (active ? 2_000 : 30_000) : undefined,
  });
  const items = runs.data?.items ?? [];
  const activeRun = page === 1 ? items.find((run) => isActive(run)) : undefined;
  if (page === 1 && Boolean(activeRun) !== active)
    setActive(Boolean(activeRun));
  const total = runs.data?.pagination.total ?? null;
  const activeId = activeRun?.id ?? null;
  const report = useRef(onLoaded);
  useEffect(() => {
    report.current = onLoaded;
  });
  useEffect(() => {
    if (total !== null) report.current?.({ total, activeId });
  }, [total, activeId]);

  if (!runs.data) {
    if (runs.loading) {
      return (
        <li>
          <Skeleton className="my-1 h-8 w-full" />
        </li>
      );
    }
    return (
      <li className="py-2 text-xs text-status-critical">
        {runs.error ?? "Request failed"}
      </li>
    );
  }
  return (
    <>
      {items.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          open={open.has(run.id)}
          onToggle={() => onToggle(run.id)}
        />
      ))}
    </>
  );
}

/**
 * A task's runs, newest first, a page at a time. The first page polls fast
 * while a run is pending or running; the newest run opens when one starts.
 */
export function RunList({
  taskId,
  onActiveChange,
}: {
  taskId: string;
  onActiveChange?: (active: boolean, total: number) => void;
}) {
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [total, setTotal] = useState<number | null>(null);
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const shown = Math.min(total ?? 0, pages * RUNS_PAGE_SIZE);

  return (
    <div className="flex flex-col">
      {total === 0 ? (
        <p className="text-[13px] text-muted-foreground">Never run</p>
      ) : (
        <div
          className={cn(
            ROW,
            "-mx-2 h-8 min-h-0 border-b px-2",
            total === null && "invisible",
          )}
        >
          <span />
          <span className={LABEL_CLASS}>Status</span>
          <span className={cn(LABEL_CLASS, "hidden md:block")}>Started</span>
          <span className={cn(LABEL_CLASS, "text-right md:text-left")}>
            Took
          </span>
          <span className={cn(LABEL_CLASS, "hidden md:block")}>Result</span>
        </div>
      )}
      <ul className="flex flex-col divide-y divide-border/60">
        {Array.from({ length: pages }, (_, index) => (
          <RunPage
            key={index + 1}
            taskId={taskId}
            page={index + 1}
            open={open}
            onToggle={toggle}
            onLoaded={
              index === 0
                ? ({ total: count, activeId }) => {
                    if (total !== null && count !== total) {
                      for (let page = 2; page <= pages; page++) {
                        taskRunsQuery.invalidate(runsKey(taskId, page));
                      }
                    }
                    setTotal(count);
                    onActiveChange?.(activeId !== null, count);
                    if (activeId) {
                      setOpen((current) =>
                        current.has(activeId)
                          ? current
                          : new Set([...current, activeId]),
                      );
                    }
                  }
                : undefined
            }
          />
        ))}
      </ul>
      {total !== null && shown < total ? (
        <button
          type="button"
          onClick={() => setPages((count) => count + 1)}
          className="mt-2 self-start text-xs text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          Show {Math.min(RUNS_PAGE_SIZE, total - shown)} more
          <span className="ml-1.5 tabular-nums opacity-70">
            {shown} of {total}
          </span>
        </button>
      ) : null}
    </div>
  );
}
