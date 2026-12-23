"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_CONTROL, ROW_LINK } from "@repo/console/page";
import { formatSort, toggleSort } from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import {
  ENDPOINTS,
  TRACE_SOURCES,
  TRACE_STATUSES,
} from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { cn } from "@repo/ui/utils";
import { ArrowLeft, ArrowRight, Download, Pause, Play, X } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { addTraces } from "@/app/actions/datasets";
import {
  filterQuery,
  parseTraceFilter,
  parseTraceSort,
  type TraceSort,
} from "@/lib/filters";
import { count, duration, usd } from "@/lib/format";
import {
  ENDPOINT_LABEL,
  isLive,
  SOURCE_LABEL,
  STATUS_FILL,
  STATUS_LABEL,
} from "@/lib/labels";
import type { TraceFacets, TracePage, TraceRow } from "@/lib/traces";
import { ChoiceInput } from "./form";
import { Dot, StatusDot } from "./status";
import { head, row, TR } from "./table";
import { Ago } from "./time";
import { useRefresh } from "./use-refresh";
import { useRun } from "./use-run";
import { useServerUrl } from "./use-server-url";

const LIVE_MS = 4_000;
const COLUMNS =
  "grid-cols-[1rem_minmax(0,1fr)_3.5rem_2.5rem] gap-x-3 md:grid-cols-[1rem_minmax(0,1fr)_7.5rem_7rem_4.5rem_4.5rem_4.5rem_2.75rem] xl:grid-cols-[1rem_minmax(0,1fr)_7.5rem_7rem_5.5rem_4rem_3.5rem_3.5rem_4rem_2.75rem]";
const MD = "hidden md:block";
const XL = "hidden xl:block";

function TraceLine({
  trace,
  query,
  selected,
  onSelect,
}: {
  trace: TraceRow;
  query: string;
  selected: boolean;
  onSelect: (selected: boolean) => void;
}) {
  const failed = trace.status === "error" || trace.status === "rejected";
  return (
    <li className={cn(TR, "group/row", selected && "bg-surface/60")}>
      <div className={row(COLUMNS, "h-11 text-xs text-muted-foreground")}>
        <span
          className={cn(
            ROW_CONTROL,
            "relative flex size-4 items-center justify-center",
          )}
        >
          <span
            className={cn(
              "group-focus-within/row:opacity-0 group-hover/row:opacity-0",
              selected && "opacity-0",
            )}
          >
            <StatusDot status={trace.status} />
          </span>
          <Checkbox
            aria-label={`Select ${trace.id}`}
            checked={selected}
            onCheckedChange={(checked) => onSelect(checked === true)}
            className={cn(
              "absolute inset-0 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100",
              selected && "opacity-100",
            )}
          />
        </span>
        <span className="flex min-w-0 flex-col">
          <Link
            href={`/traces/${trace.id}${query}`}
            className={cn(ROW_LINK, "font-normal")}
          >
            {trace.inputPreview || (
              <span className="font-mono text-xs">{trace.id}</span>
            )}
          </Link>
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            {failed ? (
              <span className="truncate text-status-critical">
                {trace.errorType ?? STATUS_LABEL[trace.status]}
              </span>
            ) : trace.toolNames.length > 0 ? (
              <span className="truncate font-mono text-[11px]">
                → {trace.toolNames.join(", ")}
              </span>
            ) : (
              <span className="truncate">
                {trace.outputPreview ||
                  (isLive(trace.status) ? STATUS_LABEL[trace.status] : "—")}
              </span>
            )}
          </span>
        </span>
        <span className={cn(MD, "truncate")}>{trace.keyName}</span>
        <span className={cn(MD, "truncate font-mono text-[11px]")}>
          {trace.modelId}
        </span>
        <span className={cn(XL, "truncate")}>
          {ENDPOINT_LABEL[trace.endpoint]}
        </span>
        <span className={cn(MD, "text-right tabular-nums")}>
          {duration(trace.ttftMs)}
        </span>
        <span
          className={cn(XL, "text-right tabular-nums")}
          title={
            trace.cachedTokens
              ? `${count(trace.cachedTokens)} cached`
              : undefined
          }
        >
          {count(trace.promptTokens)}
        </span>
        <span className={cn(XL, "text-right tabular-nums")}>
          {count(trace.completionTokens)}
        </span>
        <span className={cn(MD, "text-right tabular-nums xl:hidden")}>
          {usd(trace.cost)}
        </span>
        <span className="text-right tabular-nums text-accent-strong">
          {duration(trace.durationMs)}
        </span>
        <span className="text-right">
          <Ago at={trace.startedAt} />
        </span>
      </div>
    </li>
  );
}

function SelectionBar({
  ids,
  datasets,
  onDone,
}: {
  ids: string[];
  datasets: { id: string; name: string; items: number }[];
  onDone: () => void;
}) {
  const [dataset, setDataset] = useState(datasets[0]?.id ?? "");
  const { run, pending } = useRun();
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2 text-[13px]">
      <span className="text-accent-strong tabular-nums">
        {ids.length} selected
      </span>
      <span className="flex-1" />
      <ChoiceInput
        label="Dataset"
        value={dataset}
        onChange={setDataset}
        placeholder="No datasets"
        className="h-7 w-52"
        options={datasets.map((entry) => ({
          value: entry.id,
          label: entry.name,
          hint: entry.items,
        }))}
      />
      <Button
        size="sm"
        disabled={!dataset || pending !== null}
        onClick={async () => {
          const result = await run("add", () => addTraces(dataset, ids));
          if (result) onDone();
        }}
      >
        Add to dataset
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Clear selection"
        onClick={onDone}
      >
        <X />
      </Button>
    </div>
  );
}

/** A filter that has no facet of its own: it came from a link. */
function Pinned({
  label,
  value,
  onClear,
}: {
  label: string;
  value: string;
  onClear: () => void;
}) {
  return (
    <span className="flex h-7 items-center gap-1.5 rounded-md bg-surface pr-1 pl-2 text-xs text-muted-foreground dark:bg-muted">
      {label}
      <span className="max-w-44 truncate font-mono text-[11px] text-accent-strong">
        {value}
      </span>
      <button
        type="button"
        aria-label={`Clear ${label.toLowerCase()}`}
        onClick={onClear}
        className="rounded-sm p-0.5 hover:text-accent-strong focus-visible:text-accent-strong focus-visible:outline-none"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

export function TracesView({
  page,
  facets,
  datasets,
  prompts,
  histogram,
}: {
  page: TracePage;
  facets: TraceFacets;
  datasets: { id: string; name: string; items: number }[];
  prompts: { id: string; name: string }[];
  histogram: ReactNode;
}) {
  const url = useServerUrl(["after", "before"]);
  const filter = parseTraceFilter(url.params);
  const sort = parseTraceSort(url.params);
  const query = filterQuery(url.params);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [paused, setPaused] = useState(false);
  const firstPage = !url.get("after") && !url.get("before");
  const live = firstPage && filter.to === null && !paused;
  useRefresh(LIVE_MS, live && selected.length === 0);

  const onSort = (column: TraceSort) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, [
          "started",
          "duration",
          "ttft",
          "input",
          "output",
          "cost",
        ]),
      ),
    });
  const header = (column: TraceSort, label: string, className?: string) => (
    <SortHeader
      column={column}
      sort={sort}
      onSort={onSort}
      align="end"
      className={className}
    >
      {label}
    </SortHeader>
  );
  const names = (values: readonly string[]) =>
    values.map((value) => ({ value, label: value }));
  const exportHref = (format: string) => {
    const params = new URLSearchParams(query);
    params.set("format", format);
    return `/api/traces/export?${params}`;
  };
  const pageHref = (cursor: "after" | "before", value: string) => {
    const params = new URLSearchParams(query);
    params.set(cursor, value);
    return `/traces?${params}`;
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <FilterBar
          primary
          query={filter.q}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Text, trace or session id"
          facets={[
            {
              key: "status",
              label: "Status",
              options: TRACE_STATUSES.map((status) => ({
                value: status,
                label: STATUS_LABEL[status],
                icon: <Dot fill={STATUS_FILL[status]} />,
              })),
              selected: filter.statuses,
              onChange: (value) => url.set({ status: value }),
            },
            {
              key: "key",
              label: "Key",
              options: facets.keys.map((key) => ({
                value: key.value,
                label: key.label,
                hint: key.gone ? "revoked" : undefined,
              })),
              selected: filter.keys,
              onChange: (value) => url.set({ key: value }),
            },
            {
              key: "model",
              label: "Model",
              options: names(facets.models),
              selected: filter.models,
              onChange: (value) => url.set({ model: value }),
            },
            {
              key: "endpoint",
              label: "Endpoint",
              options: ENDPOINTS.map((endpoint) => ({
                value: endpoint,
                label: ENDPOINT_LABEL[endpoint],
              })),
              selected: filter.endpoints,
              onChange: (value) => url.set({ endpoint: value }),
            },
            {
              key: "source",
              label: "Source",
              options: TRACE_SOURCES.map((source) => ({
                value: source,
                label: SOURCE_LABEL[source],
              })),
              selected: filter.sources,
              onChange: (value) => url.set({ source: value }),
            },
            {
              key: "error",
              label: "Error",
              options: names(facets.errors),
              selected: filter.errors,
              onChange: (value) => url.set({ error: value }),
            },
            {
              key: "tool",
              label: "Tool",
              options: names(facets.tools),
              selected: filter.tools,
              onChange: (value) => url.set({ tool: value }),
            },
            {
              key: "tag",
              label: "Tag",
              options: names(facets.tags),
              selected: filter.tags,
              onChange: (value) => url.set({ tag: value }),
            },
          ]}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={paused ? "Resume live updates" : "Pause live updates"}
            title={paused ? "Resume live updates" : "Pause live updates"}
            disabled={!firstPage || filter.to !== null}
            onClick={() => setPaused((current) => !current)}
          >
            {live ? <Pause /> : <Play />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Export">
                <Download />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <a href={exportHref("csv")} download>
                  CSV
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={exportHref("jsonl")} download>
                  JSONL
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={exportHref("full")} download>
                  JSONL with bodies
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </FilterBar>
        {filter.session || filter.user || filter.prompt || filter.run ? (
          <div className="flex flex-wrap gap-1.5">
            {filter.session ? (
              <Pinned
                label="Session"
                value={filter.session}
                onClear={() => url.set({ session: null })}
              />
            ) : null}
            {filter.user ? (
              <Pinned
                label="User"
                value={filter.user}
                onClear={() => url.set({ user: null })}
              />
            ) : null}
            {filter.prompt ? (
              <Pinned
                label="Prompt"
                value={`${prompts.find((prompt) => prompt.id === filter.prompt)?.name ?? filter.prompt}${filter.promptVersion === null ? "" : ` v${filter.promptVersion}`}`}
                onClear={() => url.set({ prompt: null, version: null })}
              />
            ) : null}
            {filter.run ? (
              <Pinned
                label="Eval"
                value={filter.run}
                onClear={() => url.set({ run: null })}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {histogram}
      {selected.length > 0 ? (
        <SelectionBar
          ids={[...selected]}
          datasets={datasets}
          onDone={() => setSelected([])}
        />
      ) : null}
      {page.rows.length === 0 ? (
        <EmptyLine label="No traces" />
      ) : (
        <div
          aria-busy={url.pending}
          className={cn("transition-opacity", url.pending && "opacity-60")}
        >
          <div className={head(COLUMNS)}>
            <span />
            <span className={LABEL_CLASS}>Request</span>
            <span className={cn(LABEL_CLASS, MD)}>Key</span>
            <span className={cn(LABEL_CLASS, MD)}>Model</span>
            <span className={cn(LABEL_CLASS, XL)}>Endpoint</span>
            {header("ttft", "TTFT", "hidden md:inline-flex")}
            {header("input", "In", "hidden xl:inline-flex")}
            {header("output", "Out", "hidden xl:inline-flex")}
            {header("cost", "Cost", "hidden md:inline-flex xl:hidden")}
            {header("duration", "Time")}
            {header("started", "Age")}
          </div>
          <ul>
            {page.rows.map((trace) => (
              <TraceLine
                key={trace.id}
                trace={trace}
                query={query}
                selected={selected.includes(trace.id)}
                onSelect={(on) =>
                  setSelected((current) =>
                    on
                      ? [...current, trace.id]
                      : current.filter((id) => id !== trace.id),
                  )
                }
              />
            ))}
          </ul>
        </div>
      )}
      {page.before || page.after ? (
        <nav aria-label="Pages" className="flex items-center gap-1">
          {page.before ? (
            <>
              <Button asChild variant="ghost" size="sm">
                <Link href={`/traces${query}`}>First</Link>
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link href={pageHref("before", page.before)}>
                  <ArrowLeft />
                  Previous
                </Link>
              </Button>
            </>
          ) : null}
          <span className="flex-1" />
          {page.after ? (
            <Button asChild variant="ghost" size="sm">
              <Link href={pageHref("after", page.after)}>
                Next
                <ArrowRight />
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
