"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
  Facts,
  LoadFailure,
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
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import type { ObservabilityRule } from "@repo/schemas/cloud";
import { CopyButton } from "@repo/ui/copy-button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChartLine, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Suspense, useState } from "react";
import {
  Ago,
  Dot,
  formatLatency,
  TONE_TEXT,
  type Tone,
} from "@/components/marks";
import {
  isNotConfigured,
  LabelChips,
  NotConfigured,
} from "@/components/observability";
import { formatStep } from "@/lib/observability";
import { ALL, rulesQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORT_KEYS = ["name", "state", "alerts", "evaluated", "took"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "state", desc: false };

type RuleState =
  | "firing"
  | "pending"
  | "inactive"
  | "recording"
  | "heartbeat"
  | "error";

const STATE_LABEL: Record<RuleState, string> = {
  firing: "Firing",
  pending: "Pending",
  inactive: "OK",
  recording: "Recording",
  heartbeat: "Heartbeat",
  error: "Error",
};
const STATE_TONE: Record<RuleState, Tone> = {
  firing: "critical",
  pending: "warning",
  inactive: "good",
  recording: "muted",
  heartbeat: "muted",
  error: "critical",
};
const STATE_RANK: Record<RuleState, number> = {
  error: 0,
  firing: 1,
  pending: 2,
  inactive: 3,
  recording: 4,
  heartbeat: 5,
};

function stateOf(rule: ObservabilityRule): RuleState {
  if (rule.health === "err") return "error";
  if (rule.type === "recording") return "recording";
  if (rule.labels.heartbeat === "true") return "heartbeat";
  return rule.state ?? "inactive";
}

const ROW =
  "grid min-h-9 grid-cols-[1rem_minmax(0,1fr)_5.5rem] items-center gap-x-3 md:grid-cols-[1rem_minmax(0,1fr)_6rem_4rem_5rem_4.5rem]";

function RuleRow({ rule }: { rule: ObservabilityRule }) {
  const [open, setOpen] = useState(false);
  const state = stateOf(rule);
  const metricsQuery = rule.type === "recording" ? rule.name : rule.query;
  return (
    <li className={cn(TABLE_ROW, open && "bg-surface/40")}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(ROW, "w-full py-1.5 text-left")}
      >
        <ChevronRight
          className={cn(
            "size-3.5 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="flex min-w-0 items-center gap-2.5">
          <Dot tone={STATE_TONE[state]} pulse={state === "firing"} />
          <span className="truncate font-mono text-[13px] text-accent-strong">
            {rule.name}
          </span>
          {rule.duration > 0 ? (
            <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
              for {formatStep(rule.duration)}
            </span>
          ) : null}
          {rule.labels.severity ? (
            <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
              {rule.labels.severity}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "text-[13px]",
            state === "inactive"
              ? "text-muted-foreground"
              : TONE_TEXT[STATE_TONE[state]],
          )}
        >
          {STATE_LABEL[state]}
        </span>
        <span
          className={cn(
            "hidden text-right font-mono text-xs tabular-nums md:block",
            rule.activeAlerts > 0
              ? "text-accent-strong"
              : "text-muted-foreground",
          )}
        >
          {rule.type === "alerting" ? rule.activeAlerts : "—"}
        </span>
        <span className="hidden text-right text-xs text-muted-foreground md:block">
          <Ago value={rule.lastEvaluation} />
        </span>
        <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
          {formatLatency(rule.evaluationTime * 1_000)}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 pt-1 pb-4 md:pl-7">
          {rule.lastError ? (
            <p className="font-mono text-xs text-status-critical">
              {rule.lastError}
            </p>
          ) : null}
          <div className="flex items-start gap-1">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-surface/70 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-accent-strong dark:bg-surface">
              {rule.query}
            </pre>
            <CopyButton value={rule.query} label="Copy query" />
            <Link
              href={`/observability?query=${encodeURIComponent(metricsQuery)}`}
              aria-label="Open in Metrics"
              title="Open in Metrics"
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
            >
              <ChartLine className="size-3.5" />
            </Link>
          </div>
          <Facts
            items={[
              ...(Object.keys(rule.labels).length > 0
                ? [
                    {
                      label: "Labels",
                      value: <LabelChips labels={rule.labels} />,
                    },
                  ]
                : []),
              ...Object.entries(rule.annotations).map(([key, value]) => ({
                label: key,
                value: <span className="break-words">{value}</span>,
              })),
            ]}
          />
        </div>
      ) : null}
    </li>
  );
}

function RulesList() {
  const url = useUrlState();
  const rules = useQuery(rulesQuery, ALL, { intervalMs: 30_000 });

  if (!rules.data) {
    if (isNotConfigured(rules)) {
      return <NotConfigured service="Prometheus" message={rules.error} />;
    }
    if (rules.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure error={rules.error} onRetry={() => void rules.reload()} />
    );
  }

  const groups = rules.data.groups;
  const all = groups.flatMap((group) =>
    group.rules.map((rule) => ({ group: group.name, rule })),
  );
  const query = url.get("q");
  const types = url.getAll("type");
  const states = url.getAll("state");
  const groupFilter = url.getAll("group");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const keep = (entry: { group: string; rule: ObservabilityRule }) =>
    (types.length === 0 || types.includes(entry.rule.type)) &&
    (states.length === 0 || states.includes(stateOf(entry.rule))) &&
    (groupFilter.length === 0 || groupFilter.includes(entry.group)) &&
    matchesQuery(query, [
      entry.rule.name,
      entry.rule.query,
      entry.group,
      ...Object.entries(entry.rule.labels).map(([k, v]) => `${k}=${v}`),
      ...Object.values(entry.rule.annotations),
    ]);
  const shown = all.filter(keep);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, ["alerts", "evaluated", "took"]),
      ),
    });
  const count = (predicate: (rule: ObservabilityRule) => boolean) =>
    all.filter((entry) => predicate(entry.rule)).length;

  return (
    <div className="flex flex-col gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search rules, queries, labels"
        shown={shown.length}
        total={all.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: (Object.keys(STATE_LABEL) as RuleState[])
              .filter((state) =>
                all.some((entry) => stateOf(entry.rule) === state),
              )
              .map((state) => ({
                value: state,
                label: STATE_LABEL[state],
                icon: <Dot tone={STATE_TONE[state]} />,
                hint: count((rule) => stateOf(rule) === state),
              })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "type",
            label: "Type",
            options: (["alerting", "recording"] as const).map((type) => ({
              value: type,
              label: type === "alerting" ? "Alerting" : "Recording",
              hint: count((rule) => rule.type === type),
            })),
            selected: types,
            onChange: (value) => url.set({ type: value }),
          },
          {
            key: "group",
            label: "Group",
            options: groups.map((group) => ({
              value: group.name,
              label: group.name,
              hint: group.rules.length,
            })),
            selected: groupFilter,
            onChange: (value) => url.set({ group: value }),
          },
        ]}
      />

      {shown.length === 0 ? (
        <EmptyLine label={all.length === 0 ? "No rules" : "No matches"} />
      ) : (
        <>
          <div className={cn(ROW, "-mb-4 h-8 min-h-0 border-b")}>
            <span />
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Rule
            </SortHeader>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="alerts"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Alerts
            </SortHeader>
            <SortHeader
              column="evaluated"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Evaluated
            </SortHeader>
            <SortHeader
              column="took"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Took
            </SortHeader>
          </div>
          {groups.map((group) => {
            const members = sortRows(
              group.rules.filter((rule) => keep({ group: group.name, rule })),
              sort,
              (rule, key) => {
                switch (key) {
                  case "name":
                    return rule.name;
                  case "state":
                    return `${STATE_RANK[stateOf(rule)]}\u0000${rule.name}`;
                  case "alerts":
                    return rule.type === "alerting" ? rule.activeAlerts : null;
                  case "evaluated":
                    return rule.lastEvaluation
                      ? Date.parse(rule.lastEvaluation)
                      : null;
                  case "took":
                    return rule.evaluationTime;
                }
              },
            );
            if (members.length === 0) return null;
            return (
              <ConsoleSection
                key={`${group.file}:${group.name}`}
                label={group.name}
                count={members.length}
                actions={
                  <span className="font-mono text-[11px] text-muted-foreground">
                    every {formatStep(group.interval)} ·{" "}
                    <Ago value={group.lastEvaluation} suffix />
                  </span>
                }
              >
                <ul className="flex flex-col divide-y divide-border/60">
                  {members.map((rule) => (
                    <RuleRow
                      key={`${rule.type}:${rule.name}:${rule.query}`}
                      rule={rule}
                    />
                  ))}
                </ul>
              </ConsoleSection>
            );
          })}
        </>
      )}
    </div>
  );
}

export default function RulesPage() {
  return (
    <Suspense>
      <RulesList />
    </Suspense>
  );
}
