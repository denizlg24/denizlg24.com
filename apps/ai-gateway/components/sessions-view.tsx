"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_LINK } from "@repo/console/page";
import { formatSort, parseSort, toggleSort } from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";
import { count, duration, percent, usd } from "@/lib/format";
import {
  DEFAULT_SESSION_SORT,
  SESSION_PAGE,
  SESSION_SORTS,
  type SessionSort,
} from "@/lib/session-query";
import type { SessionRow } from "@/lib/sessions";
import { Dot } from "./status";
import { head, row, TR } from "./table";
import { Ago } from "./time";
import { useServerUrl } from "./use-server-url";

const COLUMNS =
  "grid-cols-[minmax(0,1fr)_3rem_3.5rem_2.75rem] md:grid-cols-[minmax(0,1fr)_8rem_3rem_4.5rem_4rem_4.5rem_4.5rem_2.75rem]";
const MD = "hidden md:block";

export function SessionsView({
  sessions,
  total,
  keys,
  models,
}: {
  sessions: SessionRow[];
  total: number;
  keys: { value: string; label: string }[];
  models: string[];
}) {
  const url = useServerUrl(["page"]);
  const sort = parseSort(url.get("sort"), SESSION_SORTS, DEFAULT_SESSION_SORT);
  const page = Math.max(0, Number(url.get("page")) || 0);
  const onSort = (column: SessionSort) =>
    url.set({ sort: formatSort(toggleSort(sort, column, SESSION_SORTS)) });
  const header = (column: SessionSort, label: string, className?: string) => (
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
  const go = (next: number) =>
    url.set({ page: next > 0 ? String(next) : null });
  return (
    <>
      <FilterBar
        primary
        query={url.get("q")}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Session id or text"
        shown={total}
        facets={[
          {
            key: "key",
            label: "Key",
            options: keys,
            selected: url.getAll("key"),
            onChange: (value) => url.set({ key: value }),
          },
          {
            key: "model",
            label: "Model",
            options: models.map((model) => ({ value: model, label: model })),
            selected: url.getAll("model"),
            onChange: (value) => url.set({ model: value }),
          },
        ]}
      />
      {sessions.length === 0 ? (
        <EmptyLine label="No sessions" />
      ) : (
        <div className={cn("transition-opacity", url.pending && "opacity-60")}>
          <div className={head(COLUMNS)}>
            <span className={LABEL_CLASS}>Session</span>
            <span className={cn(LABEL_CLASS, MD)}>Key</span>
            {header("turns", "Turns")}
            {header("input", "In", "hidden md:inline-flex")}
            {header("output", "Out", "hidden md:inline-flex")}
            {header("cost", "Cost", "hidden md:inline-flex")}
            {header("span", "Span")}
            {header("last", "Last")}
          </div>
          <ul>
            {sessions.map((session) => (
              <li key={session.id} className={TR}>
                <div
                  className={row(COLUMNS, "h-11 text-xs text-muted-foreground")}
                >
                  <span className="flex min-w-0 flex-col">
                    <Link
                      href={`/sessions/${encodeURIComponent(session.id)}`}
                      className={cn(ROW_LINK, "font-normal")}
                    >
                      {session.preview || session.id}
                    </Link>
                    <span className="flex min-w-0 items-center gap-2">
                      {session.live > 0 ? (
                        <Dot fill="bg-status-info" pulse label="Live" />
                      ) : null}
                      <span className="truncate font-mono text-[11px]">
                        {session.id}
                      </span>
                      {session.errors > 0 ? (
                        <span className="shrink-0 text-status-critical">
                          {session.errors} failed
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className={cn(MD, "min-w-0")}>
                    <span className="block truncate">{session.keyName}</span>
                    <span className="block truncate font-mono text-[11px]">
                      {session.models.join(", ")}
                    </span>
                  </span>
                  <span className="text-right tabular-nums text-accent-strong">
                    {session.turns}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    <span className="block">{count(session.input)}</span>
                    <span className="block text-[11px]">
                      {percent(
                        session.input ? session.cached / session.input : null,
                      )}
                    </span>
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {count(session.output)}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {usd(session.cost)}
                  </span>
                  <span className="text-right whitespace-nowrap tabular-nums">
                    {session.turns > 1
                      ? duration(session.last - session.first)
                      : "—"}
                  </span>
                  <span className="text-right">
                    <Ago at={session.last} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {total > SESSION_PAGE ? (
        <nav
          aria-label="Pages"
          className="flex items-center justify-between text-xs tabular-nums text-muted-foreground"
        >
          <Button
            variant="ghost"
            size="sm"
            disabled={page === 0}
            onClick={() => go(page - 1)}
          >
            <ArrowLeft />
            Previous
          </Button>
          <span>
            {page * SESSION_PAGE + 1}–
            {Math.min(total, (page + 1) * SESSION_PAGE)} of {count(total)}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={(page + 1) * SESSION_PAGE >= total}
            onClick={() => go(page + 1)}
          >
            Next
            <ArrowRight />
          </Button>
        </nav>
      ) : null}
    </>
  );
}
