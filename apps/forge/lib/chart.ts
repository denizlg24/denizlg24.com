const SERIES_COLORS = [
  "var(--series-1)",
  "var(--series-2)",
  "var(--series-3)",
  "var(--series-4)",
] as const;
const SERIES_DASHES = ["", "5 3", "1.5 2.5"] as const;

/** A series' stroke: four colours, then the same four dashed, then dotted, then round again. */
export function seriesStyle(index: number): { color: string; dash: string } {
  const safe = Math.max(0, Math.floor(index));
  return {
    color: SERIES_COLORS[safe % SERIES_COLORS.length] ?? "var(--series-1)",
    dash:
      SERIES_DASHES[
        Math.floor(safe / SERIES_COLORS.length) % SERIES_DASHES.length
      ] ?? "",
  };
}

/**
 * About `count` round tick values covering [min, max] (steps of 1, 2, 2.5 or
 * 5 times a power of ten), the first at or below `min` and the last at or
 * above `max`. A flat range is widened around its value.
 */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  let low = Math.min(min, max);
  let high = Math.max(min, max);
  if (low === high) {
    const pad = Math.abs(low) * 0.1 || 1;
    low -= pad;
    high += pad;
    if (min >= 0 && low < 0) low = 0;
  }
  const raw = (high - low) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((s) => s >= raw) ??
    10 * power;
  const first = Math.floor(low / step) * step;
  const ticks: number[] = [];
  for (let value = first; value < high + step * 0.999; value += step) {
    ticks.push(Number(value.toPrecision(12)));
    if (ticks.length > 50) break;
  }
  return ticks;
}

const TIME_STEPS_MS = [
  60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000,
  10_800_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000,
];

/**
 * Round local-time instants for an x axis of about `count` ticks between
 * `start` and `end` (epoch ms), inclusive.
 */
export function timeTicks(start: number, end: number, count = 6): number[] {
  if (!(end > start)) return [];
  const raw = (end - start) / Math.max(1, count);
  const step =
    TIME_STEPS_MS.find((candidate) => candidate >= raw) ??
    Math.ceil(raw / 86_400_000) * 86_400_000;
  const offset = new Date(start).getTimezoneOffset() * 60_000;
  let tick = Math.ceil((start - offset) / step) * step + offset;
  const ticks: number[] = [];
  while (tick <= end && ticks.length < 50) {
    ticks.push(tick);
    tick += step;
  }
  return ticks;
}

/** `14:05`, or `Dec 17` / `Dec 17 14:00` once the span passes two days. */
export function formatTick(ts: number, spanMs: number): string {
  const date = new Date(ts);
  if (spanMs > 2 * 86_400_000) {
    const day = date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    if (date.getHours() === 0 && date.getMinutes() === 0) return day;
    return `${day} ${date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** Index of the point whose `ts` is closest to `ts`; -1 for no points. Points ascend. */
export function nearestIndex(
  points: readonly { ts: number }[],
  ts: number,
): number {
  if (points.length === 0) return -1;
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((points[mid]?.ts ?? 0) < ts) low = mid + 1;
    else high = mid;
  }
  const before = low > 0 ? low - 1 : low;
  const a = points[before]?.ts ?? 0;
  const b = points[low]?.ts ?? 0;
  return Math.abs(ts - a) <= Math.abs(b - ts) ? before : low;
}

/**
 * An SVG path through the points, lifting the pen where two neighbours are
 * more than `gapMs` apart (a series that stopped and restarted) and skipping
 * non-finite values.
 */
export function linePath(
  points: readonly { ts: number; value: number }[],
  x: (ts: number) => number,
  y: (value: number) => number,
  gapMs: number,
): string {
  let path = "";
  let previous: number | null = null;
  for (const point of points) {
    if (!Number.isFinite(point.value)) {
      previous = null;
      continue;
    }
    const move = previous === null || point.ts - previous > gapMs;
    path += `${move ? "M" : "L"}${x(point.ts).toFixed(1)},${y(point.value).toFixed(1)}`;
    previous = point.ts;
  }
  return path;
}
