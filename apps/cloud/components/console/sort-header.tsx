"use client";

import { cn } from "@repo/ui/utils";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import type { SortState } from "@/lib/console/sort";

export const LABEL_CLASS =
  "text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground";

/** A column header that sorts; the arrow shows only on the sorted column. */
export function SortHeader<K extends string>({
  column,
  sort,
  onSort,
  align = "start",
  children,
  className,
}: {
  column: K;
  sort: SortState<K>;
  onSort: (column: K) => void;
  align?: "start" | "end";
  children: ReactNode;
  className?: string;
}) {
  const active = sort.key === column;
  const Arrow = sort.desc ? ArrowDown : ArrowUp;
  return (
    <button
      type="button"
      onClick={() => onSort(column)}
      className={cn(
        LABEL_CLASS,
        "group/sort inline-flex min-w-0 items-center gap-1 rounded-sm transition-colors hover:text-accent-strong focus-visible:text-accent-strong focus-visible:outline-none",
        align === "end" && "flex-row-reverse justify-self-end",
        active && "text-accent-strong",
        className,
      )}
    >
      <span className="truncate">{children}</span>
      {active ? (
        <span className="sr-only">
          {sort.desc ? ", sorted descending" : ", sorted ascending"}
        </span>
      ) : null}
      <Arrow
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-40",
        )}
      />
    </button>
  );
}
