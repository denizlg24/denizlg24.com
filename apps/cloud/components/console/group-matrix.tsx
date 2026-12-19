"use client";

import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import type { CSSProperties } from "react";
import {
  composition,
  type GroupSummary,
  type Matrix,
} from "@/lib/console/estate";
import { KIND_LABEL } from "@/lib/console/kinds";
import { groupHref } from "@/lib/console/routes";
import { HealthDot, KindIcon } from "./glyphs";
import { GroupIcon } from "./group-icon";
import { LABEL_CLASS } from "./sort-header";

function describe(summary: GroupSummary): string {
  const parts = composition(summary.counts).map(
    ([kind, count]) => `${count} ${KIND_LABEL[kind].toLowerCase()}`,
  );
  return `${summary.group.name}: ${parts.join(", ") || "empty"}`;
}

function Composition({ summary }: { summary: GroupSummary }) {
  const kinds = composition(summary.counts);
  if (kinds.length === 0) {
    return <span className="text-xs text-muted-foreground">empty</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-2.5 overflow-hidden">
      {kinds.map(([kind, count]) => (
        <span
          key={kind}
          className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-accent-strong"
        >
          <KindIcon kind={kind} className="size-3 text-muted-foreground" />
          {count}
        </span>
      ))}
    </span>
  );
}

function Cell({ summary }: { summary: GroupSummary }) {
  return (
    <Link
      href={groupHref(summary.group.name)}
      title={summary.group.name}
      aria-label={describe(summary)}
      className="-mx-2 flex h-8 min-w-0 items-center gap-2 px-2 transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none"
    >
      <GroupIcon name={summary.group.name} size="sm" />
      <HealthDot health={summary.health} />
      <Composition summary={summary} />
    </Link>
  );
}

function gridStyle(stages: number): CSSProperties {
  return {
    gridTemplateColumns: `minmax(9rem, 13rem) repeat(${stages}, minmax(0, 1fr))`,
  };
}

/** Products down, stages across; every cell is a link to its group. */
export function GroupMatrix({ matrix }: { matrix: Matrix }) {
  const { stages, rows, other } = matrix;
  return (
    <div className="flex flex-col gap-8">
      <div className="hidden md:block">
        <div
          role="row"
          className="grid h-8 items-center gap-x-6 border-b"
          style={gridStyle(stages.length)}
        >
          <span className={LABEL_CLASS}>Product</span>
          {stages.map((stage) => (
            <span key={stage} className={LABEL_CLASS}>
              {stage}
            </span>
          ))}
        </div>
        <div className="flex flex-col divide-y divide-border/60">
          {rows.map((row) => (
            <div
              key={row.product}
              className="grid min-h-10 items-center gap-x-6 py-1"
              style={gridStyle(stages.length)}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[13px] font-medium text-accent-strong">
                  {row.product}
                </span>
                {row.system ? (
                  <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    system
                  </span>
                ) : null}
              </span>
              {stages.map((stage) => {
                const cell = row.cells[stage] ?? [];
                return (
                  <div key={stage} className="flex min-w-0 flex-col">
                    {cell.length === 0 ? (
                      <span aria-hidden className="h-px w-3 bg-border" />
                    ) : (
                      cell.map((summary) => (
                        <Cell key={summary.group.name} summary={summary} />
                      ))
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <ul className="flex flex-col divide-y divide-border/60 md:hidden">
        {rows.map((row) => (
          <li key={row.product} className="flex flex-col gap-0.5 py-2">
            <span className="flex items-center gap-2 text-[13px] font-medium text-accent-strong">
              {row.product}
              {row.system ? (
                <span className="text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                  system
                </span>
              ) : null}
            </span>
            {stages.flatMap((stage) =>
              (row.cells[stage] ?? []).map((summary) => (
                <Link
                  key={summary.group.name}
                  href={groupHref(summary.group.name)}
                  aria-label={describe(summary)}
                  className="-mx-2 grid h-8 grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2 px-2 hover:bg-surface/70"
                >
                  <span className="text-xs text-muted-foreground">{stage}</span>
                  <span className="flex min-w-0 items-center gap-2">
                    <GroupIcon name={summary.group.name} size="sm" />
                    <HealthDot health={summary.health} />
                    <Composition summary={summary} />
                  </span>
                </Link>
              )),
            )}
          </li>
        ))}
      </ul>

      {other.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className={cn(LABEL_CLASS, "flex items-center gap-3")}>
            Other
            <span className="h-px flex-1 bg-border" />
          </h3>
          <ul className="flex flex-col divide-y divide-border/60">
            {other.map((summary) => (
              <li
                key={summary.group.name}
                className="grid min-h-9 grid-cols-[minmax(9rem,13rem)_minmax(0,1fr)] items-center gap-x-6"
              >
                <Link
                  href={groupHref(summary.group.name)}
                  className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-accent-strong hover:underline"
                >
                  <GroupIcon name={summary.group.name} size="sm" />
                  <span className="truncate">{summary.group.name}</span>
                </Link>
                <span className="flex items-center gap-2">
                  <HealthDot health={summary.health} />
                  <Composition summary={summary} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function MatrixSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="flex flex-col">
      <div className="grid h-8 grid-cols-[13rem_repeat(3,minmax(0,1fr))] items-center gap-x-6 border-b">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-2.5 w-12" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="grid h-10 grid-cols-[13rem_repeat(3,minmax(0,1fr))] items-center gap-x-6 border-b border-border/60 last:border-0"
        >
          <Skeleton
            className="h-3.5"
            style={{ width: `${50 + ((index * 23) % 40)}%` }}
          />
          <Skeleton className="h-3 w-24" />
          {index % 3 === 0 ? <Skeleton className="h-3 w-16" /> : <span />}
          {index % 4 === 1 ? <Skeleton className="h-3 w-16" /> : <span />}
        </div>
      ))}
    </div>
  );
}
