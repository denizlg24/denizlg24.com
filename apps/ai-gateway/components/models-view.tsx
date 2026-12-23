"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_CONTROL, ROW_LINK } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { setModelEnabled } from "@/app/actions/models";
import { count, duration, percent, rate, usd } from "@/lib/format";
import type { ModelActivity, ModelRow } from "@/lib/models";
import { Dot } from "./status";
import { head, row, TR } from "./table";
import { useRun } from "./use-run";

const SORTS = ["id", "requests", "ttft", "speed"] as const;
type Sort = (typeof SORTS)[number];
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_3.5rem_3.5rem_2rem] md:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_7rem_4.5rem_4.5rem_4.5rem_4.5rem_2rem]";
const MD = "hidden md:block";

export interface ModelHealth {
  healthy: boolean;
  error: string | null;
  running: number;
  queued: number;
}

export function ModelsView({
  models,
  activity,
  health,
}: {
  models: ModelRow[];
  activity: Record<string, ModelActivity>;
  health: Record<string, ModelHealth>;
}) {
  const url = useUrlState();
  const { run, pending } = useRun();
  const query = url.get("q");
  const states = url.getAll("state");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "id",
    desc: false,
  });
  const shown = sortRows(
    models.filter(
      (model) =>
        (states.length === 0 ||
          states.includes(model.enabled ? "enabled" : "disabled")) &&
        matchesQuery(query, [
          model.id,
          model.description,
          model.upstreamModel,
          ...model.aliases,
        ]),
    ),
    sort,
    (model, by) => {
      const seen = activity[model.id];
      return by === "id"
        ? model.id
        : by === "requests"
          ? (seen?.requests ?? 0)
          : by === "ttft"
            ? (seen?.ttftP50 ?? null)
            : (seen?.tokensPerSecond ?? null);
    },
  );
  const header = (column: Sort, label: string, className?: string) => (
    <SortHeader
      column={column}
      sort={sort}
      align="end"
      className={className}
      onSort={(key) =>
        url.set({
          sort: formatSort(toggleSort(sort, key, ["requests", "speed"])),
        })
      }
    >
      {label}
    </SortHeader>
  );
  return (
    <>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Model or alias"
        shown={shown.length}
        total={models.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: [
              { value: "enabled", label: "Enabled" },
              { value: "disabled", label: "Disabled" },
            ],
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
        ]}
      />
      {shown.length === 0 ? (
        <EmptyLine label={models.length === 0 ? "No models" : "No matches"} />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            <SortHeader
              column="id"
              sort={sort}
              onSort={(key) =>
                url.set({ sort: formatSort(toggleSort(sort, key)) })
              }
            >
              Model
            </SortHeader>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Context</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Slots</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>
              $/M in out
            </span>
            {header("requests", "Reqs 7d", "hidden md:inline-flex")}
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Errors</span>
            {header("ttft", "TTFT")}
            {header("speed", "Tok/s")}
            <span className="sr-only">Enabled</span>
          </div>
          <ul>
            {shown.map((model) => {
              const seen = activity[model.id];
              const state = health[model.id];
              return (
                <li key={model.id} className={TR}>
                  <div
                    className={row(
                      COLUMNS,
                      "min-h-12 text-xs text-muted-foreground",
                      !model.enabled && "opacity-70",
                    )}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <Dot
                          fill={
                            !model.enabled || !state
                              ? "bg-muted-foreground/40"
                              : state.healthy
                                ? "bg-status-good"
                                : "bg-status-critical"
                          }
                          pulse={(state?.running ?? 0) > 0}
                          label={
                            state?.error ??
                            (state?.healthy ? "Healthy" : "Unknown")
                          }
                        />
                        <Link
                          href={`/models/${encodeURIComponent(model.id)}`}
                          className={cn(ROW_LINK, "font-mono text-xs")}
                        >
                          {model.id}
                        </Link>
                        <span className="shrink-0">r{model.revision}</span>
                        {state && state.running + state.queued > 0 ? (
                          <span className="shrink-0">
                            {state.running} running
                            {state.queued ? ` · ${state.queued} queued` : ""}
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate pl-3.5">
                        {state && !state.healthy && model.enabled ? (
                          <span className="text-status-critical">
                            {state.error ?? "Down"}
                          </span>
                        ) : (
                          model.aliases.join(", ") || model.description
                        )}
                      </span>
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {count(model.contextWindow)}
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {model.concurrency}
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {usd(model.inputPrice)} {usd(model.outputPrice)}
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {count(seen?.requests ?? 0)}
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {percent(
                        seen?.requests ? seen.errors / seen.requests : null,
                      )}
                    </span>
                    <span className="text-right tabular-nums">
                      {duration(seen?.ttftP50)}
                    </span>
                    <span className="text-right tabular-nums text-accent-strong">
                      {rate(seen?.tokensPerSecond)}
                    </span>
                    <span className={cn(ROW_CONTROL, "flex justify-end")}>
                      <Switch
                        size="sm"
                        aria-label={`${model.id} enabled`}
                        checked={model.enabled}
                        disabled={pending !== null}
                        onCheckedChange={(enabled) =>
                          void run(model.id, () =>
                            setModelEnabled(model.id, enabled),
                          )
                        }
                      />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
