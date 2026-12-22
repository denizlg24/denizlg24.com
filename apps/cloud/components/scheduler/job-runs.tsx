"use client";

import {
  SCHEDULER_RUN_TRIGGERS,
  type SchedulerRun,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChevronRight, RotateCw } from "lucide-react";
import { useState } from "react";
import { CodeBlock } from "@/components/console/code-block";
import { FilterBar } from "@/components/console/filter-bar";
import { LABEL_CLASS } from "@/components/console/sort-header";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { shortAge, shortDuration } from "@/lib/console/format";
import {
  outcomeLabel,
  RUN_TONE_FILL,
  RUN_TONE_TEXT,
  runTone,
} from "@/lib/console/schedule";
import { matchesQuery } from "@/lib/console/search";
import { jobRunsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const GRID =
  "grid grid-cols-[1rem_minmax(0,1fr)_3.5rem_4rem] items-center gap-x-3 sm:grid-cols-[1rem_9rem_minmax(0,1fr)_5rem_3.5rem_4.5rem_4rem]";

function RunDetail({ run }: { run: SchedulerRun }) {
  return (
    <div className="flex flex-col gap-3 pt-1 pb-4 pl-7">
      <dl className="flex flex-wrap gap-x-8 gap-y-1 text-xs">
        <div className="flex gap-2">
          <dt className="text-muted-foreground">Attempts</dt>
          <dd className="font-mono text-accent-strong tabular-nums">
            {run.attempt}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">Started</dt>
          <dd className="font-mono text-accent-strong tabular-nums">
            {new Date(run.startedAt).toLocaleString()}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">Run</dt>
          <dd className="font-mono text-muted-foreground">{run.id}</dd>
        </div>
      </dl>
      {run.attempts.length > 0 ? (
        <ul className="flex flex-col border-t border-border/60">
          {run.attempts.map((attempt) => {
            const tone = runTone(attempt.status);
            return (
              <li
                key={attempt.attempt}
                className="flex flex-col gap-0.5 border-b border-border/60 py-1.5 text-xs"
              >
                <div className="flex items-center gap-3">
                  <span className="w-5 font-mono text-muted-foreground tabular-nums">
                    #{attempt.attempt}
                  </span>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        RUN_TONE_FILL[tone],
                      )}
                    />
                    <span className={cn("truncate", RUN_TONE_TEXT[tone])}>
                      {outcomeLabel(attempt.status)}
                    </span>
                  </span>
                  <time
                    dateTime={attempt.startedAt}
                    className="hidden font-mono text-foreground tabular-nums sm:block"
                  >
                    {new Date(attempt.startedAt).toLocaleTimeString()}
                  </time>
                  <span
                    className={cn(
                      "w-8 text-right font-mono tabular-nums",
                      attempt.httpStatus !== null && attempt.httpStatus >= 400
                        ? "text-status-critical"
                        : "text-foreground",
                    )}
                  >
                    {attempt.httpStatus ?? "—"}
                  </span>
                  <span className="w-14 text-right text-muted-foreground tabular-nums">
                    {attempt.durationMs === null
                      ? "—"
                      : shortDuration(attempt.durationMs)}
                  </span>
                </div>
                {attempt.error ? (
                  <p className="pl-8 break-words text-status-critical">
                    {attempt.error}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {run.error ? (
        <CodeBlock
          code={run.error}
          label="error"
          wrap
          maxHeight="max-h-40"
          copyLabel="Copy error"
        >
          <span className="text-status-critical">{run.error}</span>
        </CodeBlock>
      ) : null}
      {run.response ? (
        <CodeBlock
          code={run.response}
          label="response"
          wrap
          maxHeight="max-h-64"
          copyLabel="Copy response"
        />
      ) : (
        <p className="text-xs text-muted-foreground">No response body</p>
      )}
    </div>
  );
}

export function JobRunsTab({ jobId }: { jobId: string }) {
  const runs = useQuery(jobRunsQuery, jobId, { intervalMs: 15_000 });
  const url = useUrlState();
  const now = useNow(15_000);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const all = runs.data ?? [];
  const query = url.get("q");
  const outcomes = url.getAll("outcome");
  const triggers = url.getAll("trigger");

  const filtered = all.filter(
    (run) =>
      (outcomes.length === 0 || outcomes.includes(run.status)) &&
      (triggers.length === 0 || triggers.includes(run.trigger)) &&
      matchesQuery(query, [
        run.status,
        run.error,
        run.response,
        run.httpStatus === null ? null : String(run.httpStatus),
      ]),
  );
  const seen = [...new Set(all.map((run) => run.status))].sort();
  const count = (status: string) =>
    all.filter((run) => run.status === status).length;

  const toggle = (id: string) => {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpen(next);
  };

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search runs"
        shown={filtered.length}
        total={all.length}
        facets={[
          {
            key: "outcome",
            label: "Outcome",
            options: seen.map((status) => ({
              value: status,
              label: outcomeLabel(status),
              hint: count(status),
              icon: (
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    RUN_TONE_FILL[runTone(status)],
                  )}
                />
              ),
            })),
            selected: outcomes,
            onChange: (value) => url.set({ outcome: value }),
          },
          {
            key: "trigger",
            label: "Trigger",
            options: SCHEDULER_RUN_TRIGGERS.map((trigger) => ({
              value: trigger,
              label: trigger,
              hint: all.filter((run) => run.trigger === trigger).length,
            })),
            selected: triggers,
            onChange: (value) => url.set({ trigger: value }),
          },
        ]}
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh runs"
          className="text-muted-foreground"
          disabled={runs.loading}
          onClick={() => void runs.reload()}
        >
          <RotateCw />
        </Button>
      </FilterBar>

      <div className="flex flex-col">
        <div className={cn(GRID, "h-8 border-b")}>
          <span />
          <span className={cn(LABEL_CLASS, "hidden sm:block")}>Outcome</span>
          <span className={LABEL_CLASS}>Started</span>
          <span className={cn(LABEL_CLASS, "hidden sm:block")}>Trigger</span>
          <span className={cn(LABEL_CLASS, "text-right")}>HTTP</span>
          <span className={cn(LABEL_CLASS, "hidden text-right sm:block")}>
            Duration
          </span>
          <span className={cn(LABEL_CLASS, "text-right")}>Age</span>
        </div>
        {runs.data ? (
          filtered.length === 0 ? (
            <p className="py-6 text-xs text-muted-foreground">
              {all.length === 0 ? "—" : "No matches"}
            </p>
          ) : (
            <ul className="flex flex-col">
              {filtered.map((run) => {
                const tone = runTone(run.status);
                const expanded = open.has(run.id);
                return (
                  <li key={run.id} className="border-b border-border/60">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => toggle(run.id)}
                      className={cn(
                        GRID,
                        "-mx-2 min-h-9 w-[calc(100%+1rem)] px-2 text-left text-[13px] transition-colors hover:bg-surface/60 focus-visible:bg-surface/70 focus-visible:outline-none",
                        expanded && "bg-surface/40",
                      )}
                    >
                      <ChevronRight
                        aria-hidden
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none",
                          expanded && "rotate-90",
                        )}
                      />
                      <span className="hidden min-w-0 items-center gap-2 sm:flex">
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            RUN_TONE_FILL[tone],
                          )}
                        />
                        <span className={cn("truncate", RUN_TONE_TEXT[tone])}>
                          {outcomeLabel(run.status)}
                        </span>
                      </span>
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full sm:hidden",
                            RUN_TONE_FILL[tone],
                          )}
                        />
                        <time
                          dateTime={run.startedAt}
                          className="truncate font-mono text-xs text-foreground tabular-nums"
                        >
                          {new Date(run.startedAt).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                          })}
                        </time>
                        {run.error ? (
                          <span className="hidden min-w-0 truncate text-xs text-muted-foreground md:inline">
                            {run.error}
                          </span>
                        ) : null}
                      </span>
                      <span className="hidden text-xs text-muted-foreground sm:block">
                        {run.trigger}
                      </span>
                      <span
                        className={cn(
                          "text-right font-mono text-xs tabular-nums",
                          run.httpStatus !== null && run.httpStatus >= 400
                            ? "text-status-critical"
                            : "text-foreground",
                        )}
                      >
                        {run.httpStatus ?? "—"}
                      </span>
                      <span className="hidden text-right text-xs text-muted-foreground tabular-nums sm:block">
                        {run.durationMs === null
                          ? "—"
                          : shortDuration(run.durationMs)}
                      </span>
                      <span className="text-right text-xs text-muted-foreground tabular-nums">
                        {shortAge(run.startedAt, now)}
                      </span>
                    </button>
                    {expanded ? <RunDetail run={run} /> : null}
                  </li>
                );
              })}
            </ul>
          )
        ) : runs.error ? (
          <p
            role="alert"
            className="py-6 text-xs break-words text-status-critical"
          >
            {runs.error}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5 pt-2">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} className="h-7" />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
