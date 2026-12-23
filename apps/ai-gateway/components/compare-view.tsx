"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { ConsoleSection, EmptyLine } from "@repo/console/page";
import { LABEL_CLASS } from "@repo/console/sort-header";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { paramsSummary } from "@/lib/drafts";
import { RESULT_PAGE } from "@/lib/eval-query";
import type { ComparedItem, RunRow } from "@/lib/evals";
import { duration } from "@/lib/format";
import { meanScore, scoreNames } from "@/lib/scorers";
import { MultiChoiceInput } from "./form";
import { Pager } from "./pager";
import { ScoreCell } from "./score-cell";
import { useServerUrl } from "./use-server-url";

const MOST = 4;

const difference = (
  now: number | null | undefined,
  before: number | null | undefined,
) =>
  now === null || now === undefined || before === null || before === undefined
    ? null
    : now - before;

/** Runs of one dataset as columns; the first is what the others are held against. */
export function CompareView({
  runs,
  all,
  items,
  matches,
  total,
}: {
  runs: RunRow[];
  all: RunRow[];
  /** One page of them. */
  items: ComparedItem[];
  matches: number;
  total: number;
}) {
  const url = useServerUrl(["page"]);
  const [base] = runs;
  const names = scoreNames(runs.map((run) => run.summary));
  const query = url.get("q");
  const show = url.getAll("show");
  const template = {
    gridTemplateColumns: `minmax(5.5rem,1.2fr) repeat(${Math.max(runs.length, 1)}, minmax(7.4rem,1fr))`,
  };
  const page = Math.max(0, Number(url.get("page")) || 0);
  const dataset = base?.datasetId;
  const facts: [string, (run: RunRow) => string][] = [
    [
      "Model",
      (run) =>
        `${run.modelId}${run.modelRevision ? ` r${run.modelRevision}` : ""}`,
    ],
    [
      "Prompt",
      (run) =>
        run.promptId
          ? `${run.promptName ?? "Deleted"} v${run.promptVersion}`
          : "—",
    ],
    ["Params", (run) => paramsSummary(run.params) || "—"],
    [
      "Items",
      (run) =>
        `${run.completed} of ${run.total}${run.failed ? `, ${run.failed} failed` : ""}`,
    ],
  ];
  return (
    <>
      <div className="max-w-2xl">
        <MultiChoiceInput
          value={runs.map((run) => run.id)}
          placeholder="Runs"
          options={all.map((run) => ({
            value: run.id,
            label: run.name,
            group: run.datasetName,
            keywords: [run.name, run.modelId, run.datasetName],
            hint: run.modelId,
            disabled:
              !runs.some((chosen) => chosen.id === run.id) &&
              (runs.length >= MOST ||
                (dataset !== undefined && run.datasetId !== dataset)),
          }))}
          onChange={(next) => url.set({ run: next })}
        />
      </div>
      {runs.length === 0 ? (
        <EmptyLine label="No runs" />
      ) : (
        <div
          className={cn(
            "flex flex-col gap-8 overflow-x-auto transition-opacity",
            url.pending && "opacity-60",
          )}
        >
          <div className="min-w-fit text-xs">
            <div
              className="grid min-h-9 items-center gap-x-4 sm:gap-x-6 border-b"
              style={template}
            >
              <span className={LABEL_CLASS}>Run</span>
              {runs.map((run) => (
                <Link
                  key={run.id}
                  href={`/evals/${run.id}`}
                  className="truncate text-[13px] font-medium text-accent-strong underline-offset-4 hover:underline"
                >
                  {run.name}
                </Link>
              ))}
            </div>
            {facts.map(([label, value]) => (
              <div
                key={label}
                className="grid min-h-8 items-center gap-x-4 sm:gap-x-6 border-b border-border/60 py-1"
                style={template}
              >
                <span className="text-muted-foreground">{label}</span>
                {runs.map((run) => (
                  <span
                    key={run.id}
                    className={cn(
                      "break-words",
                      base && value(run) !== value(base)
                        ? "text-accent-strong"
                        : "text-muted-foreground",
                    )}
                  >
                    {value(run)}
                  </span>
                ))}
              </div>
            ))}
            {names.map((name) => (
              <div
                key={name}
                className="grid min-h-9 items-center gap-x-4 sm:gap-x-6 border-b border-border/60 py-1.5"
                style={template}
              >
                <span className="truncate text-muted-foreground" title={name}>
                  {name.replaceAll("_", " ")}
                </span>
                {runs.map((run) => (
                  <ScoreCell
                    key={run.id}
                    value={run.summary[name]}
                    delta={
                      run === base
                        ? null
                        : difference(run.summary[name], base?.summary[name])
                    }
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      {runs.length > 0 ? (
        <ConsoleSection label="Items" count={total}>
          <FilterBar
            primary
            query={query}
            onQueryChange={(value) => url.set({ q: value })}
            placeholder="Input or output"
            shown={matches}
            total={total}
            facets={[
              {
                key: "show",
                label: "Show",
                options: [
                  { value: "worse", label: "Worse than the first" },
                  { value: "better", label: "Better than the first" },
                  { value: "differs", label: "Different output" },
                ],
                selected: show,
                onChange: (value) => url.set({ show: value }),
              },
            ]}
          />
          {items.length === 0 ? (
            <EmptyLine label={total === 0 ? "No results yet" : "No matches"} />
          ) : (
            <div className="overflow-x-auto">
              <div
                aria-hidden
                className="grid min-h-9 min-w-fit items-center gap-x-4 border-b text-xs text-muted-foreground sm:gap-x-6"
                style={template}
              >
                <span className={LABEL_CLASS}>Input</span>
                {runs.map((run) => (
                  <span key={run.id} className="truncate">
                    {run.name}
                  </span>
                ))}
              </div>
              <ol className="min-w-fit text-xs">
                {items.map((item) => (
                  <li
                    key={item.itemId}
                    className="grid gap-x-4 sm:gap-x-6 border-b border-border/60 py-2.5"
                    style={template}
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="line-clamp-4 text-[13px] text-accent-strong">
                        {item.input}
                      </span>
                      {item.expected === null ? null : (
                        <span className="line-clamp-2 text-muted-foreground">
                          = {item.expected}
                        </span>
                      )}
                    </div>
                    {runs.map((run) => {
                      const result = item.results[run.id];
                      const mean = meanScore(result?.scores ?? {});
                      const first = base
                        ? meanScore(item.results[base.id]?.scores ?? {})
                        : null;
                      return (
                        <div
                          key={run.id}
                          className="flex min-w-0 flex-col gap-1.5"
                        >
                          <span
                            className={cn(
                              "line-clamp-4 text-[13px] break-words",
                              result?.error
                                ? "text-status-critical"
                                : "text-accent-strong",
                            )}
                          >
                            {result ? (result.error ?? result.output) : "—"}
                          </span>
                          {result ? (
                            <span className="flex items-end justify-between gap-3 whitespace-nowrap text-muted-foreground">
                              {result.traceId ? (
                                <Link
                                  href={`/traces/${result.traceId}`}
                                  className="tabular-nums hover:text-accent-strong"
                                >
                                  {duration(result.durationMs)}
                                </Link>
                              ) : (
                                duration(result.durationMs)
                              )}
                              <ScoreCell
                                className="w-14 sm:w-20"
                                value={mean}
                                delta={
                                  run === base ? null : difference(mean, first)
                                }
                              />
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <Pager
            page={page}
            size={RESULT_PAGE}
            total={matches}
            onChange={(next) => url.set({ page: next })}
          />
        </ConsoleSection>
      ) : null}
    </>
  );
}
