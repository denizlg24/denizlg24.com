"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { ConsolePage, ConsoleTitle, MetaDot } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import { OBSERVABILITY_DEFAULT_LOG_LINES } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  ArrowDownToLine,
  ChevronsDown,
  ChevronsUp,
  Loader2,
  Play,
} from "lucide-react";
import { type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import {
  GrafanaLink,
  isNotConfigured,
  LabelChips,
  NotConfigured,
  Segmented,
} from "@/components/observability";
import { QueryEditor } from "@/components/query-editor";
import { QueryHistoryList } from "@/components/query-history-list";
import { api, errorMessage, isApiError } from "@/lib/api";
import { logqlCompletions, withStreamMatcher } from "@/lib/logql";
import {
  DEFAULT_LOG_RANGE,
  defaultLogQuery,
  differingLabels,
  flattenStreams,
  grafanaExploreUrl,
  LOG_RANGES,
  type LogLevel,
  type LogRow,
  logLevel,
  logRange,
  logRangeSeconds,
  mergeLogRows,
  newerPageStart,
  olderPageEnd,
} from "@/lib/observability";
import { selectorPosition } from "@/lib/promql";
import {
  ALL,
  labelValuesKey,
  logLabelsQuery,
  logLabelValuesQuery,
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

const HISTORY_KEY = "deniz-forge-logql-history";
const FOLLOW_MS = 3_000;
const MAX_ROWS = 5_000;
const FACET_PREFIX = "l.";

type Direction = "backward" | "forward";

const LEVEL_TEXT: Record<Exclude<LogLevel, null>, string> = {
  error: "text-status-critical",
  warn: "text-status-warning",
  info: "text-accent-strong",
  debug: "text-muted-foreground",
};

function time(ts: number): string {
  const date = new Date(ts);
  const clock = date.toLocaleTimeString(undefined, { hour12: false });
  return `${clock}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function seconds(ms: number): string {
  return (ms / 1_000).toFixed(3);
}

interface Load {
  rows: LogRow[];
  error: string | null;
  status: number | null;
  loading: boolean;
  /** The last page toward the paging end came back short. */
  exhausted: boolean;
}

const IDLE: Load = {
  rows: [],
  error: null,
  status: null,
  loading: true,
  exhausted: false,
};

function LogLine({
  row,
  streamKeys,
  open,
  onToggle,
  onLabel,
}: {
  row: LogRow;
  streamKeys: readonly string[];
  open: boolean;
  onToggle: () => void;
  onLabel: (name: string, value: string) => void;
}) {
  const level = logLevel(row.line, row.labels);
  const stream = streamKeys
    .map((key) => row.labels[key])
    .filter((value) => value !== undefined)
    .join(" ");
  return (
    <div
      className={cn(
        "border-l-2",
        level === "error"
          ? "border-status-critical/70"
          : level === "warn"
            ? "border-status-warning/70"
            : "border-transparent",
        open && "bg-surface/70",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full gap-3 px-3 text-left hover:bg-surface/70"
      >
        <span className="shrink-0 tabular-nums text-muted-foreground/70 select-none">
          {time(row.ts)}
        </span>
        {stream ? (
          <span
            title={stream}
            className="hidden w-28 shrink-0 truncate text-muted-foreground md:block"
          >
            {stream}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 break-all whitespace-pre-wrap",
            level ? LEVEL_TEXT[level] : "text-accent-strong",
            !open && "line-clamp-3",
          )}
        >
          {row.line}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-1.5 px-3 pt-1 pb-2 md:pl-[6.5rem]">
          <LabelChips labels={row.labels} onSelect={onLabel} />
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {new Date(row.ts).toISOString()} · {row.tsNs}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function LogsExplorer() {
  const url = useUrlState();
  const range = logRange(url.get("range"));
  const direction: Direction =
    url.get("dir") === "forward" ? "forward" : "backward";
  const labels = useQuery(logLabelsQuery, ALL);
  const jobs = useQuery(logLabelValuesQuery, labelValuesKey("job", null));
  const fallback =
    labels.data && (jobs.data || jobs.error)
      ? defaultLogQuery(labels.data.names, jobs.data?.names ?? [])
      : null;
  const explicit = url.get("query") !== "";
  const committed = url.get("query") || fallback;

  const [text, setText] = useState(committed ?? "");
  const [caret, setCaret] = useState(0);
  const [load, setLoad] = useState<Load>(IDLE);
  const [follow, setFollow] = useState(false);
  const [paging, setPaging] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [nonce, setNonce] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const pinBottom = useRef(true);
  const rowsRef = useRef<LogRow[]>([]);
  useEffect(() => {
    rowsRef.current = load.rows;
  }, [load.rows]);

  const position = selectorPosition(text, caret);
  const valuesKey =
    position.kind === "labelValue" && position.label
      ? labelValuesKey(
          position.label,
          position.siblings.length > 0
            ? `{${position.siblings.join(",")}}`
            : null,
        )
      : null;
  const values = useQuery(logLabelValuesQuery, valuesKey);

  useEffect(() => {
    setHistory(readHistory(HISTORY_KEY));
  }, []);

  useEffect(() => {
    if (committed !== null) setText(committed);
  }, [committed]);

  useEffect(() => {
    if (committed === null) return;
    let live = true;
    setLoad((current) => ({ ...current, loading: true, error: null }));
    const end = Date.now();
    api.observability
      .logs({
        query: committed,
        start: seconds(end - logRangeSeconds(range) * 1_000),
        end: seconds(end),
        limit: OBSERVABILITY_DEFAULT_LOG_LINES,
        direction,
      })
      .then((result) => {
        if (!live) return;
        pinBottom.current = direction === "backward";
        setOpen(null);
        if (explicit) {
          setHistory((current) => {
            const next = pushHistory(current, committed);
            writeHistory(HISTORY_KEY, next);
            return next;
          });
        }
        setLoad({
          rows: flattenStreams(result.streams),
          error: null,
          status: null,
          loading: false,
          exhausted: result.count < OBSERVABILITY_DEFAULT_LOG_LINES,
        });
      })
      .catch((error: unknown) => {
        if (!live) return;
        setLoad({
          rows: [],
          error: errorMessage(error),
          status: isApiError(error) ? error.status : null,
          loading: false,
          exhausted: true,
        });
      });
    return () => {
      live = false;
    };
  }, [committed, range, direction, nonce, explicit]);

  useEffect(() => {
    if (!follow || committed === null) return;
    let live = true;
    const tick = async () => {
      const newest = rowsRef.current.at(-1);
      const end = Date.now();
      try {
        const result = await api.observability.logs({
          query: committed,
          start: newest
            ? newerPageStart(newest.tsNs)
            : seconds(end - logRangeSeconds(range) * 1_000),
          end: seconds(end),
          limit: OBSERVABILITY_DEFAULT_LOG_LINES,
          direction: "forward",
        });
        if (!live) return;
        const incoming = flattenStreams(result.streams);
        if (incoming.length === 0) return;
        pinBottom.current = true;
        setLoad((current) => ({
          ...current,
          rows: mergeLogRows(current.rows, incoming, MAX_ROWS, "newest"),
        }));
      } catch {}
    };
    const timer = setInterval(() => void tick(), FOLLOW_MS);
    void tick();
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [follow, committed, range]);

  useEffect(() => {
    if (!pinBottom.current || load.rows.length === 0) return;
    const element = viewport.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [load.rows]);

  const updateHistory = (next: HistoryEntry[]) => {
    setHistory(next);
    writeHistory(HISTORY_KEY, next);
  };

  const run = (query = text) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (trimmed === committed && explicit) setNonce((value) => value + 1);
    else url.set({ query: trimmed }, true);
  };

  const page = async (towards: "older" | "newer") => {
    if (committed === null || paging) return;
    const edge = towards === "older" ? load.rows[0] : load.rows.at(-1);
    if (!edge) return;
    setPaging(true);
    const span = logRangeSeconds(range) * 1_000;
    const window =
      towards === "older"
        ? {
            end: olderPageEnd(edge.tsNs),
            start: seconds(edge.ts - span),
            direction: "backward" as const,
          }
        : {
            start: newerPageStart(edge.tsNs),
            end: seconds(Math.min(Date.now(), edge.ts + span)),
            direction: "forward" as const,
          };
    try {
      const result = await api.observability.logs({
        query: committed,
        limit: OBSERVABILITY_DEFAULT_LOG_LINES,
        ...window,
      });
      const incoming = flattenStreams(result.streams);
      const element = viewport.current;
      const fromBottom = element ? element.scrollHeight - element.scrollTop : 0;
      pinBottom.current = false;
      setLoad((current) => ({
        ...current,
        rows: mergeLogRows(
          current.rows,
          incoming,
          MAX_ROWS,
          towards === "older" ? "oldest" : "newest",
        ),
        exhausted: result.count < OBSERVABILITY_DEFAULT_LOG_LINES,
      }));
      if (towards === "older") {
        requestAnimationFrame(() => {
          if (element) element.scrollTop = element.scrollHeight - fromBottom;
        });
      }
    } catch (error) {
      setLoad((current) => ({ ...current, error: errorMessage(error) }));
    } finally {
      setPaging(false);
    }
  };

  if (isNotConfigured(labels) || isNotConfigured(load)) {
    return (
      <ConsolePage className="gap-6">
        <ConsoleTitle title="Logs" />
        <NotConfigured service="Loki" message={labels.error ?? load.error} />
      </ConsolePage>
    );
  }

  const search = url.get("q");
  const rows = load.rows;
  const streamSets = [
    ...new Map(rows.map((row) => [row.stream, row.labels])).values(),
  ];
  const facetNames = differingLabels(streamSets).filter(
    (name) => !name.startsWith("__"),
  );
  const selected = (name: string) => url.getAll(`${FACET_PREFIX}${name}`);
  const shown = rows.filter(
    (row) =>
      facetNames.every((name) => {
        const chosen = selected(name);
        return chosen.length === 0 || chosen.includes(row.labels[name] ?? "");
      }) && matchesQuery(search, [row.line]),
  );
  const streamKeys = facetNames.filter((name) => name !== "detected_level");
  const failure = load.error && !isNotConfigured(load) ? load.error : null;
  const stale = committed !== null && text.trim() !== committed;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Logs"
        meta={
          <>
            <span>loki</span>
            <MetaDot />
            <span>
              {range} · {direction === "backward" ? "newest" : "oldest"}{" "}
              {OBSERVABILITY_DEFAULT_LOG_LINES}
            </span>
            {!load.loading || rows.length > 0 ? (
              <>
                <MetaDot />
                <span className="tabular-nums">
                  {rows.length} lines · {streamSets.length} streams
                </span>
              </>
            ) : null}
          </>
        }
        actions={
          committed ? (
            <GrafanaLink href={grafanaExploreUrl("loki", committed, range)} />
          ) : null
        }
      />

      <div className="flex flex-col gap-3">
        {committed === null ? (
          <Skeleton className="h-[68px] w-full" />
        ) : (
          <QueryEditor
            label="LogQL"
            value={text}
            onChange={setText}
            onCaret={setCaret}
            onRun={() => run()}
            invalid={failure !== null && !stale}
            complete={(value, at) =>
              logqlCompletions(value, at, {
                labels: labels.data?.names ?? [],
                values: valuesKey ? (values.data?.names ?? []) : [],
              })
            }
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Range"
            value={range}
            options={LOG_RANGES.map((entry) => ({
              value: entry.value,
              label: entry.value,
            }))}
            onChange={(next) =>
              url.set({ range: next === DEFAULT_LOG_RANGE ? null : next })
            }
          />
          <Segmented
            label="Direction"
            value={direction}
            options={[
              { value: "backward", label: "Newest" },
              { value: "forward", label: "Oldest" },
            ]}
            onChange={(next) =>
              url.set({ dir: next === "backward" ? null : next })
            }
          />
          <span className="flex-1" />
          <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex">
            <Kbd className="h-4 text-[10px]">Tab</Kbd> complete
            <Kbd className="ml-2 h-4 text-[10px]">↵</Kbd> run
          </span>
          <Button
            size="sm"
            variant={follow ? "secondary" : "ghost"}
            aria-pressed={follow}
            onClick={() => setFollow((value) => !value)}
          >
            <ArrowDownToLine />
            Follow
          </Button>
          <Button size="sm" onClick={() => run()} disabled={!text.trim()}>
            {load.loading ? <Loader2 className="animate-spin" /> : <Play />}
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

      <div className="flex flex-col gap-2">
        <FilterBar
          primary
          query={search}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Filter lines"
          shown={shown.length}
          total={rows.length}
          facets={facetNames.map((name) => {
            const counts = new Map<string, number>();
            for (const row of rows) {
              const value = row.labels[name] ?? "";
              counts.set(value, (counts.get(value) ?? 0) + 1);
            }
            return {
              key: name,
              label: name,
              options: [...counts.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([value, count]) => ({
                  value,
                  label: value || "∅",
                  hint: count,
                })),
              selected: selected(name),
              onChange: (value: string[]) =>
                url.set({ [`${FACET_PREFIX}${name}`]: value }),
            };
          })}
        />
        <div
          ref={viewport}
          onScroll={(event) => {
            const element = event.currentTarget;
            const atBottom =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              24;
            pinBottom.current = atBottom;
            if (!atBottom && follow) setFollow(false);
          }}
          className="h-[32rem] overflow-auto rounded-md border border-border/70 bg-surface/40 py-1 font-mono text-xs leading-5 [scrollbar-width:thin] dark:bg-surface/30"
        >
          {rows.length > 0 && !load.exhausted && direction === "backward" ? (
            <PageButton
              onClick={() => void page("older")}
              busy={paging}
              icon={<ChevronsUp />}
              label="Load older"
            />
          ) : null}
          {load.loading && rows.length === 0 ? (
            <p className="px-3 py-1 text-muted-foreground">Loading</p>
          ) : shown.length === 0 ? (
            <p className="px-3 py-1 text-muted-foreground">
              {rows.length > 0 ? "No matching lines" : "No lines"}
            </p>
          ) : (
            shown.map((row) => (
              <LogLine
                key={row.id}
                row={row}
                streamKeys={streamKeys}
                open={open === row.id}
                onToggle={() =>
                  setOpen((current) => (current === row.id ? null : row.id))
                }
                onLabel={(name, value) =>
                  committed !== null
                    ? run(withStreamMatcher(committed, name, value))
                    : undefined
                }
              />
            ))
          )}
          {rows.length > 0 && direction === "forward" && !load.exhausted ? (
            <PageButton
              onClick={() => void page("newer")}
              busy={paging}
              icon={<ChevronsDown />}
              label="Load newer"
            />
          ) : null}
        </div>
      </div>

      <QueryHistoryList
        entries={history}
        onPick={(query) => run(query)}
        onToggleSaved={(query) => updateHistory(toggleSaved(history, query))}
        onRemove={(query) => updateHistory(removeEntry(history, query))}
      />
    </ConsolePage>
  );
}

function PageButton({
  onClick,
  busy,
  icon,
  label,
}: {
  onClick: () => void;
  busy: boolean;
  icon: ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="flex h-7 w-full items-center justify-center gap-1.5 font-sans text-xs text-muted-foreground transition-colors hover:bg-surface/70 hover:text-accent-strong disabled:opacity-60 [&_svg]:size-3.5"
    >
      {busy ? <Loader2 className="animate-spin" /> : icon}
      {label}
    </button>
  );
}

export default function LogsPage() {
  return (
    <Suspense>
      <LogsExplorer />
    </Suspense>
  );
}
