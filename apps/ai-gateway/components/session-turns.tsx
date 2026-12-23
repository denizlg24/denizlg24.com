"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_LINK } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { LABEL_CLASS } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { count, duration, percent } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/labels";
import type { SessionTurn } from "@/lib/sessions";
import { StatusDot } from "./status";
import { head, row, TR } from "./table";
import { Moment } from "./time";

const COLUMNS =
  "grid-cols-[2.25rem_minmax(0,1fr)_4rem] md:grid-cols-[2.25rem_minmax(0,1fr)_4.5rem_4.5rem_3.5rem_3.5rem_4.5rem_4.5rem]";
const MD = "hidden md:block";

export function SessionTurns({
  sessionId,
  turns,
  from,
}: {
  sessionId: string;
  turns: readonly SessionTurn[];
  /** The number of the first of them in the session. */
  from: number;
}) {
  const url = useUrlState();
  const query = url.get("q");
  const statuses = url.getAll("status");
  const tools = url.getAll("tool");
  const shown = turns
    .map((turn, index) => ({ turn, number: from + index }))
    .filter(
      ({ turn }) =>
        (statuses.length === 0 || statuses.includes(turn.status)) &&
        (tools.length === 0 ||
          turn.toolNames.some((name) => tools.includes(name))) &&
        matchesQuery(query, [
          turn.inputPreview,
          turn.outputPreview,
          turn.id,
          turn.errorType,
        ]),
    );
  const distinct = (values: string[]) => [...new Set(values)].sort();
  return (
    <div className="flex flex-col gap-2">
      {turns.length > 10 ? (
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Search turns"
          shown={shown.length}
          total={turns.length}
          facets={[
            {
              key: "status",
              label: "Status",
              options: distinct(turns.map((turn) => turn.status)).map(
                (value) => ({ value, label: value }),
              ),
              selected: statuses,
              onChange: (value) => url.set({ status: value }),
            },
            {
              key: "tool",
              label: "Tool",
              options: distinct(turns.flatMap((turn) => turn.toolNames)).map(
                (value) => ({ value, label: value }),
              ),
              selected: tools,
              onChange: (value) => url.set({ tool: value }),
            },
          ]}
        />
      ) : null}
      {shown.length === 0 ? (
        <EmptyLine label="No matches" />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            <span className={LABEL_CLASS}>#</span>
            <span className={LABEL_CLASS}>Turn</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>In</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Cached</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Out</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>TTFT</span>
            <span className={cn(LABEL_CLASS, "text-right")}>Time</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>At</span>
          </div>
          <ol>
            {shown.map(({ turn, number }) => (
              <li key={turn.id} className={TR}>
                <div
                  className={row(COLUMNS, "h-11 text-xs text-muted-foreground")}
                >
                  <span className="tabular-nums">{number}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusDot status={turn.status} />
                      <Link
                        href={`/traces/${turn.id}?range=30d&session=${encodeURIComponent(sessionId)}`}
                        className={cn(ROW_LINK, "font-normal")}
                      >
                        {turn.inputPreview || turn.id}
                      </Link>
                    </span>
                    <span className="truncate pl-3.5">
                      {turn.errorType ? (
                        <span className="text-status-critical">
                          {turn.errorType}
                        </span>
                      ) : turn.toolNames.length > 0 ? (
                        <span className="font-mono text-[11px]">
                          → {turn.toolNames.join(", ")}
                        </span>
                      ) : (
                        turn.outputPreview || STATUS_LABEL[turn.status]
                      )}
                    </span>
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {count(turn.promptTokens)}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {percent(
                      turn.promptTokens
                        ? (turn.cachedTokens ?? 0) / turn.promptTokens
                        : null,
                    )}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {count(turn.completionTokens)}
                  </span>
                  <span
                    className={cn(
                      MD,
                      "text-right whitespace-nowrap tabular-nums",
                    )}
                  >
                    {duration(turn.ttftMs)}
                  </span>
                  <span className="text-right tabular-nums text-accent-strong">
                    {duration(turn.durationMs)}
                  </span>
                  <span className={cn(MD, "text-right")}>
                    <Moment at={turn.startedAt} style="clock" />
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
