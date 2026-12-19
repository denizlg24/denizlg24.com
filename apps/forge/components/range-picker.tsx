"use client";

import { cn } from "@repo/ui/utils";

export const RANGES = [
  { hours: 1, label: "1h" },
  { hours: 6, label: "6h" },
  { hours: 24, label: "24h" },
  { hours: 168, label: "7d" },
] as const;

const DEFAULT_HOURS = 6;

export function rangeHours(raw: string): number {
  const hours = Number(raw);
  return RANGES.some((range) => range.hours === hours) ? hours : DEFAULT_HOURS;
}

/** A segmented time-range switch for history charts. */
export function RangePicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (hours: number) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="History range"
      className="flex items-center rounded-md bg-surface/70 p-0.5 dark:bg-surface"
    >
      {RANGES.map((range) => {
        const active = range.hours === value;
        return (
          <button
            key={range.hours}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(range.hours)}
            className={cn(
              "h-6 rounded px-2 font-mono text-[11px] tabular-nums transition-colors",
              active
                ? "bg-background text-accent-strong shadow-xs dark:bg-background/60"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {range.label}
          </button>
        );
      })}
    </div>
  );
}
