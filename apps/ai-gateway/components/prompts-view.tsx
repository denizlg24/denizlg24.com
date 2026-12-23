"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_LINK } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { count, duration, score } from "@/lib/format";
import type { PromptRow } from "@/lib/prompts";
import { head, row, TR } from "./table";
import { Ago } from "./time";

const SORTS = ["name", "requests", "score", "updated"] as const;
type Sort = (typeof SORTS)[number];
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_3.5rem_4rem_2.75rem] md:grid-cols-[minmax(0,1fr)_4rem_4rem_5rem_4.5rem_4rem_4.5rem]";
const MD = "hidden md:block";

export interface PromptListRow extends PromptRow {
  requests: number;
  durationP50: number | null;
  score: number | null;
}

export function PromptsView({ prompts }: { prompts: PromptListRow[] }) {
  const url = useUrlState();
  const query = url.get("q");
  const states = url.getAll("state");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "name",
    desc: false,
  });
  const stateOf = (prompt: PromptRow) =>
    prompt.archivedAt !== null
      ? "archived"
      : prompt.productionVersion === null
        ? "draft"
        : "production";
  const shown = sortRows(
    prompts.filter(
      (prompt) =>
        (states.length === 0
          ? prompt.archivedAt === null
          : states.includes(stateOf(prompt))) &&
        matchesQuery(query, [prompt.name, prompt.description]),
    ),
    sort,
    (prompt, by) =>
      by === "name"
        ? prompt.name
        : by === "requests"
          ? prompt.requests
          : by === "score"
            ? prompt.score
            : prompt.updatedAt,
  );
  const header = (column: Sort, label: string, className?: string) => (
    <SortHeader
      column={column}
      sort={sort}
      align={column === "name" ? "start" : "end"}
      className={className}
      onSort={(key) =>
        url.set({
          sort: formatSort(
            toggleSort(sort, key, ["requests", "score", "updated"]),
          ),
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
        placeholder="Name or description"
        shown={shown.length}
        total={prompts.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: [
              { value: "production", label: "In production" },
              { value: "draft", label: "Draft" },
              { value: "archived", label: "Archived" },
            ],
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
        ]}
      />
      {shown.length === 0 ? (
        <EmptyLine label={prompts.length === 0 ? "No prompts" : "No matches"} />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            {header("name", "Prompt")}
            <span className={cn(LABEL_CLASS, "text-right")}>Prod</span>
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Latest</span>
            {header("requests", "Reqs 30d")}
            <span className={cn(LABEL_CLASS, MD, "text-right")}>Time</span>
            {header("score", "Score", "hidden md:inline-flex")}
            {header("updated", "Saved")}
          </div>
          <ul>
            {shown.map((prompt) => (
              <li key={prompt.id} className={TR}>
                <div
                  className={row(
                    COLUMNS,
                    "min-h-11 text-xs text-muted-foreground",
                    prompt.archivedAt !== null && "opacity-70",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <Link href={`/prompts/${prompt.id}`} className={ROW_LINK}>
                      {prompt.name}
                    </Link>
                    {prompt.description ? (
                      <span className="truncate">{prompt.description}</span>
                    ) : null}
                  </span>
                  <span className="text-right font-mono text-accent-strong">
                    {prompt.productionVersion
                      ? `v${prompt.productionVersion}`
                      : "—"}
                  </span>
                  <span className={cn(MD, "text-right font-mono")}>
                    v{prompt.latestVersion}
                  </span>
                  <span className="text-right tabular-nums">
                    {count(prompt.requests)}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {duration(prompt.durationP50)}
                  </span>
                  <span className={cn(MD, "text-right tabular-nums")}>
                    {score(prompt.score)}
                  </span>
                  <span className="text-right">
                    <Ago at={prompt.updatedAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
