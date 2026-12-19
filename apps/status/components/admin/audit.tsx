"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { ConsolePage, ConsoleTitle, EmptyLine } from "@repo/console/page";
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
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { useState } from "react";
import type { AuditOutcome, AuditRow } from "@/lib/admin-rows";
import { Ago } from "./ago";

const PAGE_SIZE = 50;
const SORT_KEYS = ["at", "actor", "action", "target", "outcome"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "at", desc: true };
const OUTCOMES: readonly AuditOutcome[] = ["completed", "failed", "started"];
const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  completed: "Completed",
  failed: "Failed",
  started: "Unfinished",
};

const ROW =
  "grid grid-cols-[4.5rem_minmax(0,1fr)_5.5rem] items-start gap-x-4 md:grid-cols-[4.5rem_8rem_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1.4fr)]";

export function AuditOutcomeText({ entry }: { entry: AuditRow }) {
  return (
    <span
      className={cn(
        entry.result === "failed"
          ? "text-status-critical"
          : entry.result === "started"
            ? "text-status-warning"
            : "text-muted-foreground",
      )}
    >
      {OUTCOME_LABEL[entry.result]}
    </span>
  );
}

function sortValue(entry: AuditRow, key: SortKey): string | number {
  switch (key) {
    case "at":
      return Date.parse(entry.at);
    case "actor":
      return entry.actor;
    case "action":
      return entry.action;
    case "target":
      return entry.target;
    case "outcome":
      return entry.result;
  }
}

export function AuditView({ entries }: { entries: AuditRow[] }) {
  const url = useUrlState();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const query = url.get("q");
  const actors = url.getAll("actor");
  const actions = url.getAll("action");
  const outcomes = url.getAll("outcome");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  const filtered = entries.filter(
    (entry) =>
      (actors.length === 0 || actors.includes(entry.actor)) &&
      (actions.length === 0 || actions.includes(entry.action)) &&
      (outcomes.length === 0 || outcomes.includes(entry.result)) &&
      matchesQuery(query, [
        entry.actor,
        entry.action,
        entry.target,
        entry.outcome,
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const shown = sorted.slice(0, limit);
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["at"])) });
  const distinct = (pick: (entry: AuditRow) => string) =>
    [...new Set(entries.map(pick))].sort().map((value) => ({
      value,
      label: value,
      hint: entries.filter((entry) => pick(entry) === value).length,
    }));

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Audit"
        meta={<span>{entries.length.toLocaleString()} latest entries</span>}
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search audit"
        shown={filtered.length}
        total={entries.length}
        facets={[
          {
            key: "actor",
            label: "Actor",
            options: distinct((entry) => entry.actor),
            selected: actors,
            onChange: (value) => url.set({ actor: value }),
          },
          {
            key: "action",
            label: "Action",
            options: distinct((entry) => entry.action),
            selected: actions,
            onChange: (value) => url.set({ action: value }),
          },
          {
            key: "outcome",
            label: "Outcome",
            options: OUTCOMES.filter((outcome) =>
              entries.some((entry) => entry.result === outcome),
            ).map((outcome) => ({
              value: outcome,
              label: OUTCOME_LABEL[outcome],
              hint: entries.filter((entry) => entry.result === outcome).length,
            })),
            selected: outcomes,
            onChange: (value) => url.set({ outcome: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label={entries.length === 0 ? "No entries" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 items-center border-b")}>
            <SortHeader column="at" sort={sort} onSort={onSort}>
              When
            </SortHeader>
            <SortHeader
              column="actor"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Actor
            </SortHeader>
            <SortHeader column="action" sort={sort} onSort={onSort}>
              Action
            </SortHeader>
            <SortHeader
              column="target"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Target
            </SortHeader>
            <SortHeader column="outcome" sort={sort} onSort={onSort}>
              Outcome
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((entry) => (
              <li key={entry.id} className={cn(ROW, "py-2")}>
                <span className="text-xs text-muted-foreground">
                  <Ago value={entry.at} />
                </span>
                <span className="hidden truncate text-xs text-foreground md:block">
                  {entry.actor}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-mono text-xs text-accent-strong">
                    {entry.action}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground md:hidden">
                    {entry.target || "—"}
                  </span>
                </span>
                <span
                  className="hidden truncate font-mono text-[11px] text-muted-foreground md:block"
                  title={entry.target}
                >
                  {entry.target || "—"}
                </span>
                <span className="min-w-0 text-xs">
                  <AuditOutcomeText entry={entry} />
                  {entry.result === "failed" ? (
                    <span className="mt-0.5 hidden break-words text-muted-foreground md:block">
                      {entry.outcome.replace(/^failed:\s*/, "")}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          {sorted.length > shown.length ? (
            <div className="flex justify-center border-t pt-4">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show {Math.min(PAGE_SIZE, sorted.length - shown.length)} more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}
