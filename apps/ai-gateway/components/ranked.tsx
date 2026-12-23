"use client";

import { EmptyLine, LABEL_CLASS, TABLE_ROW } from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import type { ReactNode } from "react";

export interface RankedRow {
  key: string;
  label: string;
  href: string;
  mono?: boolean;
  detail?: ReactNode;
  /** What the bar and the order are about. */
  weight: number;
  value: string;
  second?: string;
}

/** Rows with their share as a hairline under them. */
export function RankedList({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: [string, string?];
  rows: readonly RankedRow[];
}) {
  const top = Math.max(...rows.map((row) => row.weight), 1);
  return (
    <section className="flex min-w-0 flex-col">
      <h2
        className={cn(LABEL_CLASS, "flex h-8 items-center gap-4 border-b pb-1")}
      >
        <span className="flex-1">{label}</span>
        {columns.map((column) =>
          column ? (
            <span key={column} className="w-14 text-right">
              {column}
            </span>
          ) : null,
        )}
      </h2>
      {rows.length === 0 ? (
        <EmptyLine label="None" />
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.key} className={cn(TABLE_ROW, "flex flex-col py-1.5")}>
              <span className="flex items-baseline gap-4">
                <Link
                  href={row.href}
                  title={row.label}
                  className={cn(
                    "min-w-0 flex-1 truncate text-[13px] text-accent-strong after:absolute after:inset-0 focus-visible:outline-none",
                    row.mono && "font-mono text-xs",
                  )}
                >
                  {row.label}
                </Link>
                <span className="w-14 text-right text-xs tabular-nums text-accent-strong">
                  {row.value}
                </span>
                {row.second === undefined ? null : (
                  <span className="w-14 text-right text-xs tabular-nums text-muted-foreground">
                    {row.second}
                  </span>
                )}
              </span>
              {row.detail ? (
                <span className="truncate text-xs text-muted-foreground">
                  {row.detail}
                </span>
              ) : null}
              <span aria-hidden className="mt-1 block h-px bg-border/60">
                <span
                  className="block h-px bg-accent-strong/60"
                  style={{ width: `${(row.weight / top) * 100}%` }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
