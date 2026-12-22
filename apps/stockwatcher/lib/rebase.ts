import type { PerformanceWindow } from "./universe";

export type RebasedPoint = { time: number; value: number };

/** The day a window is measured from, UTC, as YYYY-MM-DD; the last close on or before it is the base. */
export function windowStart(
  window: Exclude<PerformanceWindow, "1D" | "1W">,
  now = new Date(),
) {
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  if (window === "YTD") return `${date.getUTCFullYear() - 1}-12-31`;
  const months = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12 }[window];
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const last = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.toISOString().slice(0, 10);
}

/**
 * Closes as percent from the last one on or before `since`, or from the first
 * point when the series starts later. Without `since` the whole series counts,
 * from `base` when given.
 */
export function rebase(
  points: { time: number; close: number }[],
  since?: string,
  base?: number | null,
): RebasedPoint[] {
  const end = since ? Date.parse(`${since}T23:59:59Z`) / 1000 : null;
  const at =
    end == null
      ? 0
      : Math.max(
          0,
          points.findLastIndex((point) => point.time <= end),
        );
  const kept = points.slice(at);
  const start = base ?? kept[0]?.close;
  if (!start) return [];
  return kept.map((point) => ({
    time: point.time,
    value: (point.close / start - 1) * 100,
  }));
}
