"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { InlineEdit } from "@repo/console/inline-edit";
import { EmptyLine } from "@repo/console/page";
import { formatSort, parseSort, toggleSort } from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { evalRunInputSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArrowUpRight, Columns2, MoreHorizontal, RotateCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cancelRun, deleteRun, renameRun } from "@/app/actions/evals";
import { RESULT_PAGE } from "@/lib/eval-query";
import type { ResultDetail, ResultRow } from "@/lib/evals";
import { duration } from "@/lib/format";
import { meanScore } from "@/lib/scorers";
import { Pager } from "./pager";
import { ScoreCell } from "./score-cell";
import { head, row } from "./table";
import { TextBlock } from "./text-block";
import { commit, useRun } from "./use-run";
import { useServerUrl } from "./use-server-url";

export function RunTitle({ id, name }: { id: string; name: string }) {
  return (
    <InlineEdit
      label="name"
      value={name}
      display={name}
      className="font-calistoga text-3xl leading-tight font-normal"
      validate={(draft) =>
        evalRunInputSchema.shape.name.safeParse(draft).error?.issues[0]
          ?.message ?? null
      }
      onCommit={(next) => commit(renameRun(id, next))}
    />
  );
}

export function RunActions({
  id,
  name,
  live,
  counterpart,
}: {
  id: string;
  name: string;
  live: boolean;
  /** The newest other run of the same dataset. */
  counterpart: string | null;
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [asking, setAsking] = useState(false);
  return (
    <>
      {live ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending !== null}
          onClick={() => void run("cancel", () => cancelRun(id), "Cancelled")}
        >
          Cancel
        </Button>
      ) : (
        <Button asChild size="sm" variant="outline">
          <Link href={`/evals/new?from=${id}`}>
            <RotateCw />
            <span className="max-sm:sr-only">Again</span>
          </Link>
        </Button>
      )}
      {counterpart ? (
        <Button asChild size="sm" variant="outline">
          <Link href={`/evals/compare?run=${counterpart}&run=${id}`}>
            <Columns2 />
            <span className="max-sm:sr-only">Compare</span>
          </Link>
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link href={`/traces?range=30d&source=eval&run=${id}`}>Traces</Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setAsking(true)}
          >
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TypedConfirm
        open={asking}
        onOpenChange={setAsking}
        title={`Delete ${name}`}
        keyword={name}
        actionLabel="Delete"
        pending={pending !== null}
        onConfirm={async () => {
          const result = await run("delete", () => deleteRun(id), "Deleted");
          if (result !== undefined) router.push("/evals");
        }}
      />
    </>
  );
}

const MD = "hidden md:block";

export function RunResults({
  runId,
  names,
  results,
  matches,
  total,
}: {
  runId: string;
  names: string[];
  /** One page of them. */
  results: ResultRow[];
  matches: number;
  total: number;
}) {
  const url = useServerUrl(["page"]);
  const [open, setOpen] = useState<string | null>(null);
  const query = url.get("q");
  const page = Math.max(0, Number(url.get("page")) || 0);
  const sort = parseSort(url.get("sort"), ["item", "time", ...names], {
    key: "item",
    desc: false,
  });
  const onSort = (key: string) =>
    url.set({ sort: formatSort(toggleSort(sort, key)) });
  const columns = {
    gridTemplateColumns: `2rem minmax(0,3fr) minmax(0,2fr) ${names.map(() => "6rem").join(" ")} 4rem`,
  };
  const grid = "max-md:!grid-cols-[2rem_minmax(0,1fr)_4rem] md:grid";
  return (
    <div className="flex flex-col gap-3">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Input, output, comment"
        shown={matches}
        total={total}
        facets={[
          {
            key: "show",
            label: "Show",
            options: [
              { value: "low", label: "A score under 0.5" },
              { value: "error", label: "Failed" },
              { value: "good", label: "Passed" },
            ],
            selected: url.getAll("show"),
            onChange: (value) => url.set({ show: value }),
          },
        ]}
      />
      {results.length === 0 ? (
        <EmptyLine label={total === 0 ? "No results yet" : "No matches"} />
      ) : (
        <div className={cn("transition-opacity", url.pending && "opacity-60")}>
          <div className={cn(head(""), grid)} style={columns}>
            <SortHeader column="item" sort={sort} onSort={onSort}>
              #
            </SortHeader>
            <span className={LABEL_CLASS}>Input</span>
            <span className={cn(LABEL_CLASS, MD)}>Output</span>
            {names.map((name) => (
              <SortHeader
                key={name}
                column={name}
                sort={sort}
                onSort={onSort}
                align="end"
                className="hidden w-full min-w-0 overflow-hidden md:inline-flex"
              >
                <span className="min-w-0 truncate" title={name}>
                  {name.replace(/^judge: /, "").replaceAll("_", " ")}
                </span>
              </SortHeader>
            ))}
            <SortHeader column="time" sort={sort} onSort={onSort} align="end">
              Time
            </SortHeader>
          </div>
          <ul>
            {results.map((result) => {
              const expanded = open === result.itemId;
              return (
                <li key={result.itemId}>
                  <div
                    className={cn(
                      row("", "min-h-10 text-xs text-muted-foreground"),
                      grid,
                      "relative transition-colors hover:bg-surface/60",
                    )}
                    style={columns}
                  >
                    <span className="tabular-nums">{result.number}</span>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : result.itemId)}
                      className="min-w-0 truncate text-left text-[13px] text-accent-strong after:absolute after:inset-0 focus-visible:underline focus-visible:outline-none"
                    >
                      {result.input || "—"}
                    </button>
                    <span className={cn(MD, "truncate")}>
                      {result.error ? (
                        <span className="text-status-critical">
                          {result.error}
                        </span>
                      ) : (
                        result.output
                      )}
                    </span>
                    {names.map((name) => (
                      <ScoreCell
                        key={name}
                        className="hidden md:flex"
                        value={result.scores[name]}
                      />
                    ))}
                    <span className="flex flex-col items-end tabular-nums">
                      <span>{duration(result.durationMs)}</span>
                      <span className="text-accent-strong md:hidden">
                        {meanScore(result.scores)?.toFixed(2) ?? "—"}
                      </span>
                    </span>
                  </div>
                  {expanded ? (
                    <Result runId={runId} row={result} names={names} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <Pager
        page={page}
        size={RESULT_PAGE}
        total={matches}
        onChange={(next) => url.set({ page: next })}
      />
    </div>
  );
}

/** A result in full, read when its row opens. */
function Result({
  runId,
  row,
  names,
}: {
  runId: string;
  row: ResultRow;
  names: string[];
}) {
  const [result, setResult] = useState<ResultDetail | "failed" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/evals/${runId}/results/${row.itemId}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const detail: ResultDetail = await response.json();
        setResult(detail);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult("failed");
      });
    return () => controller.abort();
  }, [runId, row.itemId]);

  if (result === "failed")
    return (
      <p
        role="alert"
        className="border-b border-border/60 py-4 text-xs text-status-critical md:pl-12"
      >
        Did not load
      </p>
    );
  if (result === null)
    return (
      <div className="grid gap-x-10 gap-y-5 border-b border-border/60 py-4 md:grid-cols-2 md:pl-12">
        {["60%", "35%"].map((width) => (
          <div key={width} className="flex flex-col gap-2 py-1">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3" style={{ width }} />
          </div>
        ))}
      </div>
    );
  return (
    <div className="grid gap-x-10 gap-y-5 border-b border-border/60 py-4 md:grid-cols-2 md:pl-12">
      <Block label="Input">
        <TextBlock text={result.input} />
      </Block>
      <Block
        label="Output"
        aside={
          result.traceId ? (
            <Link
              href={`/traces/${result.traceId}`}
              className="flex items-center gap-1 hover:text-accent-strong"
            >
              Trace
              <ArrowUpRight className="size-3" />
            </Link>
          ) : null
        }
      >
        {result.error ? (
          <p className="text-[13px] text-status-critical">{result.error}</p>
        ) : (
          <TextBlock text={result.output} />
        )}
        {result.clipped ? (
          <p className="text-xs text-muted-foreground">Cut short</p>
        ) : null}
      </Block>
      {result.expected === null ? null : (
        <Block label="Expected">
          <TextBlock text={result.expected} />
        </Block>
      )}
      {names.length > 0 ? (
        <Block label="Scores">
          <ul className="flex flex-col">
            {names.map((name) => (
              <li
                key={name}
                className="grid grid-cols-[minmax(0,1fr)_4rem] gap-4 border-b border-border/60 py-1.5 text-xs"
              >
                <span className="min-w-0">
                  <span className="block text-accent-strong">{name}</span>
                  {result.comments[name] ? (
                    <span className="block text-muted-foreground">
                      {result.comments[name]}
                    </span>
                  ) : null}
                </span>
                <ScoreCell value={row.scores[name]} />
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
    </div>
  );
}

function Block({
  label,
  aside,
  children,
}: {
  label: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex justify-between text-xs text-muted-foreground">
        {label}
        {aside}
      </span>
      {children}
    </div>
  );
}
