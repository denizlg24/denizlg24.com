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
import { RUN_STATUSES } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import { Meter } from "@repo/ui/meter";
import { cn } from "@repo/ui/utils";
import { Columns2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { itemsDone, shareDone } from "@/lib/eval-progress";
import type { RunRow } from "@/lib/evals";
import { isLive, RUN_FILL, RUN_LABEL } from "@/lib/labels";
import { meanScore, scoreNames } from "@/lib/scorers";
import { ScoreCell } from "./score-cell";
import { Dot } from "./status";
import { head, row, TR } from "./table";
import { Ago } from "./time";

const SORTS = ["created", "name", "score"] as const;
type Sort = (typeof SORTS)[number];
const COLUMNS =
  "grid-cols-[1rem_minmax(0,1fr)_4.5rem_2.75rem] md:grid-cols-[1rem_minmax(0,1fr)_8rem_9rem_5rem_14rem_2.75rem]";
const MD = "hidden md:block";
const MOST = 4;

export function EvalsView({ runs }: { runs: RunRow[] }) {
  const url = useUrlState();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const query = url.get("q");
  const statuses = url.getAll("status");
  const models = url.getAll("model");
  const datasets = url.getAll("dataset");
  const prompts = url.getAll("prompt");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "created",
    desc: true,
  });
  const shown = sortRows(
    runs.filter(
      (run) =>
        (statuses.length === 0 || statuses.includes(run.status)) &&
        (models.length === 0 || models.includes(run.modelId)) &&
        (datasets.length === 0 || datasets.includes(run.datasetId)) &&
        (prompts.length === 0 || prompts.includes(run.promptId ?? "")) &&
        matchesQuery(query, [
          run.name,
          run.modelId,
          run.datasetName,
          run.promptName,
        ]),
    ),
    sort,
    (run, by) =>
      by === "created"
        ? run.createdAt
        : by === "name"
          ? run.name
          : meanScore(run.summary),
  );
  const chosen = runs.filter((run) => selected.includes(run.id));
  const dataset = chosen[0]?.datasetId;
  const onSort = (key: Sort) =>
    url.set({
      sort: formatSort(toggleSort(sort, key, ["created", "score"])),
    });
  const unique = <T extends string>(entries: [T, string][]) =>
    [...new Map(entries)].map(([value, label]) => ({ value, label }));
  return (
    <>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Name, model, dataset"
        shown={shown.length}
        total={runs.length}
        facets={[
          {
            key: "status",
            label: "Status",
            options: RUN_STATUSES.map((status) => ({
              value: status,
              label: RUN_LABEL[status],
              icon: <Dot fill={RUN_FILL[status]} />,
            })),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "dataset",
            label: "Dataset",
            options: unique(
              runs.map((run) => [run.datasetId, run.datasetName]),
            ),
            selected: datasets,
            onChange: (value) => url.set({ dataset: value }),
          },
          {
            key: "model",
            label: "Model",
            options: unique(runs.map((run) => [run.modelId, run.modelId])),
            selected: models,
            onChange: (value) => url.set({ model: value }),
          },
          {
            key: "prompt",
            label: "Prompt",
            options: unique(
              runs.flatMap((run) =>
                run.promptId
                  ? [[run.promptId, run.promptName ?? "Deleted"]]
                  : [],
              ),
            ),
            selected: prompts,
            onChange: (value) => url.set({ prompt: value }),
          },
        ]}
      >
        {selected.length > 0 ? (
          <Button
            asChild={selected.length > 1}
            size="sm"
            variant="outline"
            disabled={selected.length < 2}
          >
            {selected.length > 1 ? (
              <Link
                href={`/evals/compare?${new URLSearchParams(selected.map((id) => ["run", id]))}`}
              >
                <Columns2 />
                Compare {selected.length}
              </Link>
            ) : (
              <>
                <Columns2 />
                Compare
              </>
            )}
          </Button>
        ) : null}
      </FilterBar>
      {shown.length === 0 ? (
        <EmptyLine label={runs.length === 0 ? "No evals" : "No matches"} />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            <span />
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Eval
            </SortHeader>
            <span className={cn(LABEL_CLASS, MD)}>Model</span>
            <span className={cn(LABEL_CLASS, MD)}>Prompt</span>
            <span className={cn(LABEL_CLASS, "text-right")}>Items</span>
            <SortHeader
              column="score"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Scores
            </SortHeader>
            <SortHeader
              column="created"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Age
            </SortHeader>
          </div>
          <ul>
            {shown.map((run) => {
              const names = scoreNames([run.summary]);
              return (
                <li key={run.id} className={TR}>
                  <div
                    className={row(
                      COLUMNS,
                      "min-h-12 text-xs text-muted-foreground",
                    )}
                  >
                    <Checkbox
                      aria-label={`Select ${run.name}`}
                      className={ROW_CONTROL}
                      checked={selected.includes(run.id)}
                      disabled={
                        !selected.includes(run.id) &&
                        (selected.length >= MOST ||
                          (dataset !== undefined && dataset !== run.datasetId))
                      }
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked === true
                            ? [...current, run.id]
                            : current.filter((id) => id !== run.id),
                        )
                      }
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <Dot
                          fill={RUN_FILL[run.status]}
                          pulse={isLive(run.status)}
                          label={RUN_LABEL[run.status]}
                        />
                        <Link href={`/evals/${run.id}`} className={ROW_LINK}>
                          {run.name}
                        </Link>
                      </span>
                      <span className="truncate pl-3.5">
                        {run.error ? (
                          <span className="text-status-critical">
                            {run.error}
                          </span>
                        ) : (
                          run.datasetName
                        )}
                      </span>
                    </span>
                    <span className={cn(MD, "truncate font-mono text-[11px]")}>
                      {run.modelId}
                    </span>
                    <span className={cn(MD, "truncate")}>
                      {run.promptId
                        ? `${run.promptName ?? "Deleted"} v${run.promptVersion}`
                        : "—"}
                    </span>
                    <span className="flex flex-col items-end gap-1 tabular-nums">
                      <span>
                        {itemsDone(run) === run.total
                          ? run.total
                          : `${itemsDone(run)} / ${run.total}`}
                        {run.failed > 0 ? (
                          <span className="text-status-critical">
                            {" "}
                            −{run.failed}
                          </span>
                        ) : null}
                      </span>
                      {isLive(run.status) ? (
                        <Meter className="h-0.5" value={shareDone(run)} />
                      ) : null}
                    </span>
                    <span className="hidden grid-cols-3 gap-3 md:grid">
                      {names.slice(0, 3).map((name) => (
                        <span key={name} title={name} className="min-w-0">
                          <span className="block truncate text-[11px]">
                            {name.replace(/^judge: /, "")}
                          </span>
                          <ScoreCell value={run.summary[name]} />
                        </span>
                      ))}
                    </span>
                    <span className="text-right">
                      <Ago at={run.createdAt} />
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
