"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine } from "@repo/console/page";
import { LABEL_CLASS } from "@repo/console/sort-header";
import type { JsonValue } from "@repo/llm-core/schema";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { AuditRow } from "@/lib/audit";
import { stableJson } from "@/lib/diff";
import { DiffView } from "./diff-view";
import { head, row } from "./table";
import { Ago, Moment } from "./time";
import { useServerUrl } from "./use-server-url";

const COLUMNS =
  "grid-cols-[minmax(0,1fr)_2.75rem] md:grid-cols-[11rem_minmax(0,14rem)_minmax(0,1fr)_6rem_2.75rem]";
const MD = "hidden md:block";

const PAGE: Record<string, string> = {
  key: "/keys",
  model: "/models",
  prompt: "/prompts",
  dataset: "/datasets",
  eval: "/evals",
  trace: "/traces",
};

type Change = { from: JsonValue; to: JsonValue };
const isChange = (value: JsonValue | undefined): value is Change =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  "from" in value &&
  "to" in value;

const text = (value: JsonValue): string =>
  value === null
    ? "—"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

/** The detail on one line: what changed, or what it was about. */
function summary({ detail, name }: AuditRow): string {
  return Object.entries(detail)
    .filter(([key, value]) => key !== "name" || value !== name)
    .map(([key, value]) =>
      isChange(value)
        ? `${key} ${text(value.from)} → ${text(value.to)}`
        : `${key} ${text(value)}`,
    )
    .join(" · ");
}

function Detail({ event }: { event: AuditRow }) {
  const changes = Object.entries(event.detail).filter(([, value]) =>
    isChange(value),
  );
  const side = (which: "from" | "to") =>
    stableJson(
      Object.fromEntries(
        changes.map(([key, value]) => [
          key,
          isChange(value) ? value[which] : null,
        ]),
      ),
    );
  const rest = Object.fromEntries(
    Object.entries(event.detail).filter(([, value]) => !isChange(value)),
  );
  const base = PAGE[event.targetType];
  return (
    <div className="flex flex-col gap-3 border-b border-border/60 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Moment at={event.at} style="full" />
        <span>{event.actor}</span>
        <span className="min-w-0 font-mono text-[11px] break-all">
          {event.targetId}
        </span>
        <span className="flex-1" />
        {base && event.exists ? (
          <Link
            href={`${base}/${encodeURIComponent(event.targetId)}`}
            className="flex items-center gap-1 hover:text-accent-strong"
          >
            Open
            <ArrowUpRight className="size-3" />
          </Link>
        ) : null}
      </div>
      {changes.length > 0 ? (
        <DiffView before={side("from")} after={side("to")} />
      ) : null}
      {Object.keys(rest).length > 0 ? (
        <pre className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-accent-strong">
          {JSON.stringify(rest, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

export function AuditView({
  events,
  next,
  facets,
}: {
  events: AuditRow[];
  next: number | null;
  facets: {
    actions: { value: string; n: number }[];
    types: { value: string; n: number }[];
  };
}) {
  const url = useServerUrl(["before"]);
  const [open, setOpen] = useState<number | null>(null);
  const options = (values: { value: string; n: number }[]) =>
    values.map(({ value, n }) => ({ value, label: value, hint: n }));
  const older = new URLSearchParams(url.params);
  if (next !== null) older.set("before", String(next));
  const first = new URLSearchParams(url.params);
  first.delete("before");
  return (
    <>
      <FilterBar
        primary
        query={url.get("q")}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Id, action, detail"
        facets={[
          {
            key: "type",
            label: "Record",
            options: options(facets.types),
            selected: url.getAll("type"),
            onChange: (value) => url.set({ type: value }),
          },
          {
            key: "action",
            label: "Action",
            options: options(facets.actions),
            selected: url.getAll("action"),
            onChange: (value) => url.set({ action: value }),
          },
        ]}
      />
      {events.length === 0 ? (
        <EmptyLine label="No events" />
      ) : (
        <div className={cn("transition-opacity", url.pending && "opacity-60")}>
          <div className={head(COLUMNS)}>
            <span className={LABEL_CLASS}>Action</span>
            <span className={cn(LABEL_CLASS, MD)}>Record</span>
            <span className={cn(LABEL_CLASS, MD)}>Detail</span>
            <span className={cn(LABEL_CLASS, MD)}>By</span>
            <span className={cn(LABEL_CLASS, "text-right")}>Age</span>
          </div>
          <ul>
            {events.map((event) => {
              const expanded = open === event.id;
              const target = event.name;
              return (
                <li key={event.id}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : event.id)}
                    className={cn(
                      row(COLUMNS, "text-xs text-muted-foreground"),
                      "min-h-9 w-full py-1 text-left transition-colors hover:bg-surface/60 focus-visible:bg-surface focus-visible:outline-none",
                    )}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-mono text-accent-strong">
                        {event.action}
                      </span>
                      <span className="truncate md:hidden">{target}</span>
                    </span>
                    <span
                      className={cn(
                        MD,
                        "truncate text-[13px] text-accent-strong",
                      )}
                    >
                      {target}
                    </span>
                    <span className={cn(MD, "truncate")}>{summary(event)}</span>
                    <span className={cn(MD, "truncate")}>{event.actor}</span>
                    <span className="text-right">
                      <Ago at={event.at} />
                    </span>
                  </button>
                  {expanded ? <Detail event={event} /> : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {next !== null || url.get("before") ? (
        <nav aria-label="Pages" className="flex justify-between">
          {url.get("before") ? (
            <Button asChild variant="ghost" size="sm">
              <Link href={`/audit?${first}`}>First</Link>
            </Button>
          ) : (
            <span />
          )}
          {next === null ? null : (
            <Button asChild variant="ghost" size="sm">
              <Link href={`/audit?${older}`}>
                Older
                <ArrowRight />
              </Link>
            </Button>
          )}
        </nav>
      ) : null}
    </>
  );
}
