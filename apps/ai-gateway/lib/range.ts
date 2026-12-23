export const RANGES = ["1h", "24h", "7d", "30d"] as const;
export type RangeKey = (typeof RANGES)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const RANGE_MS: Record<RangeKey, number> = {
  "1h": HOUR,
  "24h": DAY,
  "7d": 7 * DAY,
  "30d": 30 * DAY,
};
const BUCKETS = [
  MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  4 * HOUR,
  12 * HOUR,
  DAY,
  7 * DAY,
  30 * DAY,
];

export function parseRange(
  value: string | null | undefined,
  fallback: RangeKey = "24h",
): RangeKey {
  return RANGES.find((range) => range === value) ?? fallback;
}

export interface Window {
  from: number;
  to: number;
  bucket: number;
}

/** The smallest bucket that keeps a chart at or under `limit` marks. */
export function windowOf(from: number, to: number, limit = 62): Window {
  const span = Math.max(to - from, MINUTE);
  // A window rarely starts on a boundary, so it touches one bucket more.
  const bucket =
    BUCKETS.find((size) => Math.ceil(span / size) + 1 <= limit) ??
    Math.ceil(span / Math.max(limit - 1, 1));
  return { from, to, bucket };
}

export function rangeWindow(range: RangeKey, now: number): Window {
  return windowOf(now - RANGE_MS[range], now);
}

/** Bucket starts covering the window, aligned to the epoch like `date_bin`. */
export function bucketStarts({ from, to, bucket }: Window): number[] {
  const starts: number[] = [];
  for (let at = Math.floor(from / bucket) * bucket; at <= to; at += bucket)
    starts.push(at);
  return starts;
}
