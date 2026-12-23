"use client";

import { cn } from "@repo/ui/utils";
import { RANGES, type RangeKey } from "@/lib/range";
import { useServerUrl } from "./use-server-url";

/** The time range of a page, in its URL. */
export function RangePicker({
  value,
  resets = [],
  inactive = false,
}: {
  value: RangeKey;
  resets?: readonly string[];
  /** A brushed window is on, so none of these is the range. */
  inactive?: boolean;
}) {
  const url = useServerUrl(resets);
  return (
    <fieldset
      className={cn(
        "flex items-center transition-opacity",
        url.pending && "opacity-60",
      )}
    >
      <legend className="sr-only">Range</legend>
      {RANGES.map((range) => {
        const active = !inactive && range === value;
        return (
          <button
            key={range}
            type="button"
            aria-pressed={active}
            onClick={() => url.set({ range })}
            className={cn(
              "h-7 rounded-md px-2 text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              active
                ? "bg-surface font-medium text-accent-strong dark:bg-muted"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {range}
          </button>
        );
      })}
    </fieldset>
  );
}
