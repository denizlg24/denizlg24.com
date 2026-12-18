"use client";

import { ConsoleSection, TABLE_ROW } from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import { History, Star, X } from "lucide-react";
import type { HistoryEntry } from "@/lib/query-history";

/** Saved queries pinned on top, then recent ones; click loads, the star pins. */
export function QueryHistoryList({
  entries,
  onPick,
  onToggleSaved,
  onRemove,
}: {
  entries: readonly HistoryEntry[];
  onPick: (query: string) => void;
  onToggleSaved: (query: string) => void;
  onRemove: (query: string) => void;
}) {
  if (entries.length === 0) return null;
  const saved = entries.filter((entry) => entry.saved).length;
  return (
    <ConsoleSection
      label={saved > 0 ? "Saved and recent" : "Recent"}
      count={entries.length}
    >
      <ul className="flex flex-col divide-y divide-border/60">
        {entries.map((entry) => (
          <li
            key={entry.query}
            className={cn(TABLE_ROW, "group/row flex items-center gap-2")}
          >
            <button
              type="button"
              onClick={() => onPick(entry.query)}
              title={entry.query}
              className="flex min-w-0 flex-1 items-center gap-3 py-1.5 text-left"
            >
              {entry.saved ? (
                <Star className="size-3.5 shrink-0 fill-current text-accent-strong" />
              ) : (
                <History className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate font-mono text-xs text-accent-strong">
                {entry.query.replace(/\s+/g, " ")}
              </span>
            </button>
            <button
              type="button"
              aria-label={entry.saved ? "Unsave" : "Save"}
              aria-pressed={entry.saved}
              onClick={() => onToggleSaved(entry.query)}
              className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-accent-strong focus-visible:opacity-100"
            >
              <Star className={cn("size-3.5", entry.saved && "fill-current")} />
            </button>
            <button
              type="button"
              aria-label="Remove"
              onClick={() => onRemove(entry.query)}
              className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-accent-strong focus-visible:opacity-100"
            >
              <X className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </ConsoleSection>
  );
}
