"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  MetaDot,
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
import type { ObservabilityRangeResult } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Loader2, Play, TriangleAlert } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { MetricChart, SeriesSwatch } from "@/components/metric-chart";
import {
  GrafanaLink,
  isNotConfigured,
  LabelChips,
  NotConfigured,
  Segmented,
} from "@/components/observability";
import { QueryEditor } from "@/components/query-editor";
import { QueryHistoryList } from "@/components/query-history-list";
import { seriesStyle } from "@/lib/chart";
import {
  DEFAULT_METRIC_QUERY,
  differingLabels,
  formatStep,
  formatValue,
  grafanaExploreUrl,
  inferUnit,
  labelKey,
  METRIC_RANGES,
  type MetricRange,
  metricRange,
  rangeSeconds,
  STARTER_QUERIES,
  seriesName,
  stepFor,
  type ValueUnit,
} from "@/lib/observability";
import {
  metricInFocus,
  promqlCompletions,
  selectorPosition,
} from "@/lib/promql";
import {
  ALL,
  labelValuesKey,
  metricInstantQuery,
  metricNamesQuery,
  metricRangeQuery,
  promLabelsQuery,
  promLabelValuesQuery,
  rangeQueryKey,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  type HistoryEntry,
  pushHistory,
  readHistory,
  removeEntry,
  toggleSaved,
  writeHistory,
} from "@/lib/query-history";

const HISTORY_KEY = "deniz-forge-promql-history";
const REFRESH_MS = 30_000;

type View = "graph" | "table";

function useCompletionSources(text: string, caret: number) {
  const names = useQuery(metricNamesQuery, ALL);
  const metrics = names.data?.names ?? [];
  const position = selectorPosition(text, caret);
  const metric = metricInFocus(text, caret, new Set(metrics));
  const labels = useQuery(promLabelsQuery, metric ?? ALL);
  const valuesKey =
    position.kind === "labelValue" && position.label
      ? labelValuesKey(
          position.label,
          metric || position.siblings.length > 0
            ? `${metric ?? ""}{${position.siblings.join(",")}}`
            : null,
        )
      : null;
  const values = useQuery(promLabelValuesQuery, valuesKey);
  return {
    metrics,
    labels: labels.data?.names ?? [],
    values: valuesKey ? (values.data?.names ?? []) : [],
  };
}

function Legend({
  series,
  hidden,
  unit,
  onToggle,
  onIsolate,
  onShowAll,
  onFocus,
}: {
  series: readonly {
    key: string;
    name: string;
    index: number;
    last: number | null;
  }[];
  hidden: ReadonlySet<string>;
  unit: ValueUnit;
  onToggle: (key: string) => void;
  onIsolate: (key: string) => void;
  onShowAll: () => void;
  onFocus: (key: string | null) => void;
}) {
  if (series.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {hidden.size > 0 ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {series.length - hidden.size}/{series.length} shown
          </span>
          <button
            type="button"
            onClick={onShowAll}
            className="underline-offset-4 hover:text-accent-strong hover:underline"
          >
            Show all
          </button>
        </div>
      ) : null}
      <ul
        className="grid max-h-56 grid-cols-1 gap-x-6 overflow-y-auto [scrollbar-width:thin] md:grid-cols-2"
        onPointerLeave={() => onFocus(null)}
      >
        {series.map((entry) => {
          const style = seriesStyle(entry.index);
          const off = hidden.has(entry.key);
          return (
            <li key={entry.key}>
              <button
                type="button"
                aria-pressed={!off}
                title={`${entry.name}\nClick to toggle, ⌥-click to isolate`}
                onClick={(event) =>
                  event.altKey || event.metaKey
                    ? onIsolate(entry.key)
                    : onToggle(entry.key)
                }
                onPointerEnter={() => onFocus(off ? null : entry.key)}
                onFocus={() => onFocus(off ? null : entry.key)}
                onBlur={() => onFocus(null)}
                className={cn(
                  "flex h-6 w-full items-center gap-2 rounded-sm px-1 text-left font-mono text-[11px] transition-colors hover:bg-surface/60",
                  off ? "text-muted-foreground/50" : "text-accent-strong",
                )}
              >
                <SeriesSwatch
                  color={style.color}
                  dash={style.dash}
                  muted={off}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    off && "line-through",
                  )}
                >
                  {entry.name}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {entry.last === null ? "—" : formatValue(entry.last, unit)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GraphView({
  result,
  range,
  unit,
}: {
  result: ObservabilityRangeResult;
  range: MetricRange;
  unit: ValueUnit;
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const keys = differingLabels(result.series.map((entry) => entry.metric));
  const all = result.series
    .map((entry) => ({
      key: labelKey(entry.metric),
      name: seriesName(entry.metric, keys),
      points: entry.points,
      last: entry.points.at(-1)?.value ?? null,
    }))
    .sort(
      (a, b) =>
        (b.last ?? Number.NEGATIVE_INFINITY) -
          (a.last ?? Number.NEGATIVE_INFINITY) || a.name.localeCompare(b.name),
    )
    .map((entry, index) => ({ ...entry, index }));
  const seconds = rangeSeconds(range);
  const stepMs = stepFor(seconds) * 1_000;
  const latest = Math.max(
    0,
    ...all.map((entry) => entry.points.at(-1)?.ts ?? 0),
  );
  const end = latest || Date.now();
  const start = end - seconds * 1_000;

  if (all.length === 0) {
    return <EmptyLine label="No series" />;
  }

  return (
    <div className="flex flex-col gap-3">
      <MetricChart
        series={all.filter((entry) => !hidden.has(entry.key))}
        start={start}
        end={end}
        stepMs={stepMs}
        unit={unit}
        focus={focus}
      />
      <Legend
        series={all}
        hidden={hidden}
        unit={unit}
        onFocus={setFocus}
        onToggle={(key) => {
          const next = new Set(hidden);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          setHidden(next.size === all.length ? new Set() : next);
        }}
        onIsolate={(key) => {
          const only = hidden.size === all.length - 1 && !hidden.has(key);
          setHidden(
            only
              ? new Set()
              : new Set(all.map((entry) => entry.key).filter((k) => k !== key)),
          );
        }}
        onShowAll={() => setHidden(new Set())}
      />
    </div>
  );
}

const TABLE_SORT_KEYS = ["series", "value"] as const;
type TableSort = (typeof TABLE_SORT_KEYS)[number];
const DEFAULT_TABLE_SORT: SortState<TableSort> = { key: "value", desc: true };

function TableView({ query, unit }: { query: string; unit: ValueUnit }) {
  const url = useUrlState();
  const instant = useQuery(metricInstantQuery, query, {
    intervalMs: REFRESH_MS,
  });
  if (!instant.data) {
    if (instant.loading) return <Skeleton className="h-40 w-full" />;
    return null;
  }
  const samples = instant.data.samples;
  const keys = differingLabels(samples.map((sample) => sample.metric));
  const common = Object.keys(samples[0]?.metric ?? {}).filter(
    (key) => !keys.includes(key),
  );
  const search = url.get("tq");
  const sort = parseSort(url.get("tsort"), TABLE_SORT_KEYS, DEFAULT_TABLE_SORT);
  const rows = sortRows(
    samples
      .map((sample) => ({ sample, name: seriesName(sample.metric, keys) }))
      .filter(({ sample }) =>
        matchesQuery(
          search,
          Object.entries(sample.metric).map(([k, v]) => `${k}=${v}`),
        ),
      ),
    sort,
    (row, key) => (key === "value" ? row.sample.value : row.name),
  );

  if (samples.length === 0) return <EmptyLine label="No samples" />;

  return (
    <div className="flex flex-col gap-3">
      {samples.length > 8 ? (
        <FilterBar
          query={search}
          onQueryChange={(value) => url.set({ tq: value })}
          placeholder="Filter labels"
          shown={rows.length}
          total={samples.length}
        />
      ) : null}
      {common.length > 0 ? (
        <LabelChips
          labels={Object.fromEntries(
            common.map((key) => [key, samples[0]?.metric[key] ?? ""]),
          )}
        />
      ) : null}
      <div className="flex flex-col">
        <div className="grid h-8 grid-cols-[minmax(0,1fr)_8rem] items-center gap-4 border-b">
          <SortHeader
            column="series"
            sort={sort}
            onSort={(column) =>
              url.set({
                tsort: formatSort(toggleSort(sort, column, ["value"])),
              })
            }
          >
            Series
          </SortHeader>
          <SortHeader
            column="value"
            sort={sort}
            align="end"
            onSort={(column) =>
              url.set({
                tsort: formatSort(toggleSort(sort, column, ["value"])),
              })
            }
          >
            Value
          </SortHeader>
        </div>
        <ul className="flex flex-col divide-y divide-border/60">
          {rows.map(({ sample, name }) => (
            <li
              key={labelKey(sample.metric)}
              className={cn(
                TABLE_ROW,
                "grid min-h-9 grid-cols-[minmax(0,1fr)_8rem] items-center gap-4 py-1.5",
              )}
            >
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {sample.metric.__name__ && keys.includes("__name__") ? (
                  <span className="font-mono text-xs text-accent-strong">
                    {sample.metric.__name__}
                  </span>
                ) : null}
                <LabelChips
                  labels={Object.fromEntries(
                    keys
                      .filter((key) => key !== "__name__")
                      .map((key) => [key, sample.metric[key] ?? ""]),
                  )}
                />
                {keys.length === 0 ? (
                  <span className="font-mono text-xs text-accent-strong">
                    {name}
                  </span>
                ) : null}
              </span>
              <span
                title={String(sample.value)}
                className="text-right font-mono text-[13px] tabular-nums text-accent-strong"
              >
                {formatValue(sample.value, unit)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function MetricsExplorer() {
  const url = useUrlState();
  const committed = url.get("query") || DEFAULT_METRIC_QUERY;
  const range = metricRange(url.get("range"));
  const view: View = url.get("view") === "table" ? "table" : "graph";
  const [text, setText] = useState(committed);
  const [caret, setCaret] = useState(committed.length);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const sources = useCompletionSources(text, caret);
  const key = rangeQueryKey(committed, range);
  const result = useQuery(metricRangeQuery, view === "graph" ? key : null, {
    intervalMs: REFRESH_MS,
  });
  const instantProbe = useQuery(
    metricInstantQuery,
    view === "table" ? committed : null,
  );
  const state = view === "graph" ? result : instantProbe;

  useEffect(() => {
    setHistory(readHistory(HISTORY_KEY));
  }, []);

  useEffect(() => {
    setText(committed);
  }, [committed]);

  const explicit = url.get("query") !== "";
  const succeeded =
    explicit && state.data !== undefined && state.error === null;
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!succeeded || recorded.current === committed) return;
    recorded.current = committed;
    setHistory((current) => {
      const next = pushHistory(current, committed);
      writeHistory(HISTORY_KEY, next);
      return next;
    });
  }, [succeeded, committed]);

  const updateHistory = (next: HistoryEntry[]) => {
    setHistory(next);
    writeHistory(HISTORY_KEY, next);
  };

  const run = (query = text) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (trimmed === committed && explicit) {
      if (view === "graph") void metricRangeQuery.load(key, true);
      else void metricInstantQuery.load(trimmed, true);
    } else {
      url.set({ query: trimmed }, true);
    }
  };

  const unit = inferUnit(committed);
  const seconds = rangeSeconds(range);
  const failure =
    state.error && !isNotConfigured(state) && !state.unreachable
      ? state.error
      : null;
  const stale = text.trim() !== committed;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Metrics"
        meta={
          <>
            <span>prometheus</span>
            <MetaDot />
            <span>
              {range} · step {formatStep(stepFor(seconds))}
            </span>
            {result.data && view === "graph" ? (
              <>
                <MetaDot />
                <span className="tabular-nums">
                  {result.data.series.length} series
                  {result.data.truncated ? " (capped)" : ""}
                </span>
              </>
            ) : null}
          </>
        }
        actions={
          <GrafanaLink
            href={grafanaExploreUrl("prometheus", committed, range)}
          />
        }
      />

      {isNotConfigured(state) ? (
        <NotConfigured service="Prometheus" message={state.error} />
      ) : (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5">
              {STARTER_QUERIES.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  title={starter.query}
                  onClick={() => run(starter.query)}
                  className={cn(
                    "h-6 rounded-md px-2 text-xs transition-colors",
                    committed === starter.query
                      ? "bg-accent-strong text-background"
                      : "bg-surface/70 text-muted-foreground hover:text-accent-strong dark:bg-surface",
                  )}
                >
                  {starter.label}
                </button>
              ))}
            </div>
            <QueryEditor
              label="PromQL"
              value={text}
              onChange={setText}
              onCaret={setCaret}
              onRun={() => run()}
              invalid={failure !== null && !stale}
              complete={(value, at) => promqlCompletions(value, at, sources)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Range"
                value={range}
                options={METRIC_RANGES.map((entry) => ({
                  value: entry.value,
                  label: entry.value,
                }))}
                onChange={(next) => url.set({ range: next })}
              />
              <Segmented
                label="View"
                value={view}
                options={[
                  { value: "graph", label: "Graph" },
                  { value: "table", label: "Table" },
                ]}
                onChange={(next) =>
                  url.set({ view: next === "graph" ? null : next })
                }
              />
              <span className="flex-1" />
              <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex">
                <Kbd className="h-4 text-[10px]">Tab</Kbd> complete
                <Kbd className="ml-2 h-4 text-[10px]">↵</Kbd> run
              </span>
              <Button size="sm" onClick={() => run()} disabled={!text.trim()}>
                {state.loading && !state.data && !state.error ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Play />
                )}
                Run
              </Button>
            </div>
          </div>

          {failure ? (
            <pre
              role="alert"
              className="overflow-x-auto border-l-2 border-status-critical bg-status-critical/5 py-2 pr-3 pl-3 font-mono text-xs whitespace-pre-wrap text-status-critical"
            >
              {failure}
            </pre>
          ) : null}

          {result.data &&
          view === "graph" &&
          result.data.warnings.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {result.data.warnings.map((warning) => (
                <li
                  key={warning}
                  className="flex items-start gap-2 font-mono text-[11px] text-status-warning"
                >
                  <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                  {warning}
                </li>
              ))}
            </ul>
          ) : null}

          {view === "graph" ? (
            result.data ? (
              <GraphView
                key={key}
                result={result.data}
                range={range}
                unit={unit}
              />
            ) : result.loading ? (
              <Skeleton className="h-[280px] w-full" />
            ) : null
          ) : (
            <TableView query={committed} unit={unit} />
          )}
        </>
      )}

      <QueryHistoryList
        entries={history}
        onPick={(query) => run(query)}
        onToggleSaved={(query) => updateHistory(toggleSaved(history, query))}
        onRemove={(query) => updateHistory(removeEntry(history, query))}
      />
    </ConsolePage>
  );
}

export default function MetricsPage() {
  return (
    <Suspense>
      <MetricsExplorer />
    </Suspense>
  );
}
