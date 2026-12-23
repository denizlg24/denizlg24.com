"use client";

import { formatDurationMs } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import type { SafeScheduledTask, SafeTaskRun } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { Suspense, useState } from "react";
import { Ago, Dot, MetaList, RUN_TONE, TONE_TEXT } from "@/components/marks";
import { RunNowButton, updateTask } from "@/components/tasks/actions";
import { ALL, tasksQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { formatIn, scheduleText } from "@/lib/schedule";
import {
  isActive,
  isListedTask,
  latestRunByTask,
  ORDERED_TASK_TYPES,
  RUN_OUTCOME_LABELS,
  RUN_OUTCOMES,
  type RunOutcome,
  runDurationMs,
  runOutcome,
  TASK_SORTS,
  TASK_TYPE_META,
  type TaskSort,
  taskSortValue,
} from "@/lib/tasks";

const DEFAULT_SORT: SortState<TaskSort> = { key: "name", desc: false };

const ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_4.5rem_2rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.1fr)_8rem_4.5rem_2.5rem_2rem]";

const OUTCOME_TONE: Record<RunOutcome, "good" | "info" | "critical" | "muted"> =
  {
    completed: "good",
    running: "info",
    pending: "info",
    failed: "critical",
    never: "muted",
  };

function TasksSkeleton() {
  return (
    <ConsolePage className="gap-6">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-96 w-full" />
    </ConsolePage>
  );
}

function EnabledSwitch({ task }: { task: SafeScheduledTask }) {
  const [pending, setPending] = useState(false);
  return (
    <Switch
      size="sm"
      aria-label={`${task.name} enabled`}
      checked={task.enabled}
      disabled={pending}
      onCheckedChange={(enabled) => {
        setPending(true);
        void updateTask(task, { enabled })
          .catch(() => {})
          .finally(() => setPending(false));
      }}
    />
  );
}

function LastRun({ run }: { run: SafeTaskRun | undefined }) {
  if (!run) return <span className="text-xs text-muted-foreground">Never</span>;
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      <Dot tone={RUN_TONE[run.status]} pulse={run.status === "running"} />
      <span
        className={cn(
          "sr-only truncate md:not-sr-only",
          TONE_TEXT[RUN_TONE[run.status]],
        )}
      >
        {RUN_OUTCOME_LABELS[run.status]}
      </span>
      <Ago
        value={run.startedAt ?? run.createdAt}
        className="text-muted-foreground"
      />
    </span>
  );
}

function Tasks() {
  const url = useUrlState();
  const now = useNow(5_000);
  const [polling, setPolling] = useState(false);
  const list = useQuery(tasksQuery, ALL, {
    intervalMs: polling ? 3_000 : 30_000,
  });

  if (!list.data) {
    if (list.loading) return <TasksSkeleton />;
    return (
      <ConsolePage>
        <LoadFailure error={list.error} onRetry={() => void list.reload()} />
      </ConsolePage>
    );
  }

  const latest = latestRunByTask(list.data.latestRuns);
  const tasks = list.data.tasks.filter((task) =>
    isListedTask(task, latest.get(task.id)),
  );
  const anyActive = tasks.some((task) => isActive(latest.get(task.id)));
  if (anyActive !== polling) setPolling(anyActive);

  const query = url.get("q");
  const types = url.getAll("type");
  const states = url.getAll("state");
  const outcomes = url.getAll("last");
  const sort = parseSort(url.get("sort"), TASK_SORTS, DEFAULT_SORT);
  const filtered = tasks.filter(
    (task) =>
      (types.length === 0 || types.includes(task.type)) &&
      (states.length === 0 ||
        states.includes(task.enabled ? "enabled" : "disabled")) &&
      (outcomes.length === 0 ||
        outcomes.includes(runOutcome(latest.get(task.id)))) &&
      matchesQuery(query, [
        task.name,
        task.type,
        TASK_TYPE_META[task.type].label,
        task.cronExpression,
        scheduleText(task),
      ]),
  );
  const sorted = sortRows(filtered, sort, (task, key) =>
    taskSortValue(task, latest.get(task.id), key, now),
  );
  const onSort = (column: TaskSort) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["last", "duration"])),
    });
  const count = (predicate: (task: SafeScheduledTask) => boolean) =>
    tasks.filter(predicate).length;
  const enabled = count((task) => task.enabled);
  const failing = count(
    (task) => task.enabled && latest.get(task.id)?.status === "failed",
  );
  const running = count((task) => isActive(latest.get(task.id)));
  const next = tasks
    .filter((task) => task.enabled && task.nextRunAt)
    .sort(
      (a, b) => Date.parse(a.nextRunAt ?? "") - Date.parse(b.nextRunAt ?? ""),
    )[0];

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Tasks"
        actions={
          <Button size="sm" asChild>
            <Link href="/operations/new">
              <Plus />
              New task
            </Link>
          </Button>
        }
        meta={
          <MetaList
            items={[
              <span key="count">
                {enabled}/{tasks.length} enabled
              </span>,
              failing > 0 ? (
                <span key="failing" className="text-status-critical">
                  {failing} failing
                </span>
              ) : null,
              running > 0 ? (
                <span key="running" className="text-status-info">
                  {running} running
                </span>
              ) : null,
              next ? (
                <span key="next">
                  next {next.name} in{" "}
                  {formatIn(Date.parse(next.nextRunAt ?? "") - now)}
                </span>
              ) : null,
            ]}
          />
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search names, types, schedules"
        shown={filtered.length}
        total={tasks.length}
        facets={[
          {
            key: "type",
            label: "Type",
            options: ORDERED_TASK_TYPES.filter((type) =>
              tasks.some((task) => task.type === type),
            ).map((type) => ({
              value: type,
              label: TASK_TYPE_META[type].label,
              group: TASK_TYPE_META[type].group,
              keywords: [type],
              hint: count((task) => task.type === type),
            })),
            selected: types,
            onChange: (value) => url.set({ type: value }),
          },
          {
            key: "state",
            label: "State",
            single: true,
            options: [
              { value: "enabled", label: "Enabled", hint: enabled },
              {
                value: "disabled",
                label: "Disabled",
                hint: tasks.length - enabled,
              },
            ],
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "last",
            label: "Last run",
            options: RUN_OUTCOMES.filter((outcome) =>
              tasks.some((task) => runOutcome(latest.get(task.id)) === outcome),
            ).map((outcome) => ({
              value: outcome,
              label: RUN_OUTCOME_LABELS[outcome],
              icon: <Dot tone={OUTCOME_TONE[outcome]} />,
              hint: count(
                (task) => runOutcome(latest.get(task.id)) === outcome,
              ),
            })),
            selected: outcomes,
            onChange: (value) => url.set({ last: value }),
          },
        ]}
      />
      {sorted.length === 0 ? (
        <EmptyLine
          label={tasks.length === 0 ? "No tasks" : "No matches"}
          action={
            tasks.length === 0 ? (
              <Button size="sm" variant="outline" asChild>
                <Link href="/operations/new">
                  <Plus />
                  New task
                </Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Task
            </SortHeader>
            <SortHeader
              column="next"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Schedule
            </SortHeader>
            <SortHeader column="last" sort={sort} onSort={onSort}>
              Last run
            </SortHeader>
            <SortHeader
              column="duration"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Took
            </SortHeader>
            <SortHeader
              column="enabled"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              On
            </SortHeader>
            <span className={cn(LABEL_CLASS, "sr-only")}>Run</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((task) => {
              const run = latest.get(task.id);
              const duration = run ? runDurationMs(run, now) : null;
              return (
                <li key={task.id} className={TABLE_ROW}>
                  <div className={cn(ROW, "py-1.5")}>
                    <span className="flex min-w-0 flex-col">
                      <Link
                        href={`/operations/${task.id}`}
                        className={cn(
                          ROW_LINK,
                          !task.enabled && "text-muted-foreground",
                        )}
                      >
                        {task.name}
                      </Link>
                      {task.name.toLowerCase() !==
                      TASK_TYPE_META[task.type].label.toLowerCase() ? (
                        <span className="truncate text-[11px] text-muted-foreground">
                          {TASK_TYPE_META[task.type].label}
                        </span>
                      ) : null}
                    </span>
                    <span className="hidden min-w-0 flex-col md:flex">
                      <span className="truncate text-xs text-accent-strong">
                        {scheduleText(task)}
                        {task.cronExpression ? (
                          <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                            UTC
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {task.enabled && task.nextRunAt ? (
                          <>
                            next in {formatIn(Date.parse(task.nextRunAt) - now)}
                          </>
                        ) : task.enabled ? (
                          "—"
                        ) : (
                          "paused"
                        )}
                      </span>
                    </span>
                    <LastRun run={run} />
                    <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                      {duration === null ? "—" : formatDurationMs(duration)}
                    </span>
                    <span className={cn(ROW_CONTROL, "hidden md:flex")}>
                      <EnabledSwitch task={task} />
                    </span>
                    <span className={cn(ROW_CONTROL, "flex justify-end")}>
                      <RunNowButton
                        task={task}
                        active={isActive(run)}
                        compact
                      />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsolePage>
  );
}

export default function TasksPage() {
  return (
    <Suspense fallback={<TasksSkeleton />}>
      <Tasks />
    </Suspense>
  );
}
