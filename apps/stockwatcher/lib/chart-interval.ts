import type { ChartInterval, Range } from "./universes";

/** A concrete bar size. `10m` is only ever chosen by `auto`, for Moscow. */
export type BarSize = Exclude<ChartInterval, "auto"> | "10m";

export const barMinutes: Record<BarSize, number> = {
  "1m": 1,
  "5m": 5,
  "10m": 10,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "1d": 1440,
  "1wk": 10_080,
  "1mo": 43_200,
};
export const barSizes = Object.keys(barMinutes) as BarSize[];

export const barLabels: Record<BarSize, string> = {
  "1m": "1 minute",
  "5m": "5 minutes",
  "10m": "10 minutes",
  "15m": "15 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "1d": "1 day",
  "1wk": "1 week",
  "1mo": "1 month",
};

export const isIntraday = (size: BarSize) => barMinutes[size] < 1440;
const isMoscow = (symbol: string) => symbol.endsWith(".ME");
/** Crypto, currencies and futures trade (nearly) round the clock. */
export const isContinuous = (symbol: string) =>
  /(-[A-Z]{3,5}|=X|=F)$/.test(symbol);

/** Calendar days a range covers; MAX is unbounded. */
export function rangeDays(range: Range, now = new Date()): number {
  switch (range) {
    case "1D":
      return 1;
    case "5D":
      return 7;
    case "1M":
      return 31;
    case "3M":
      return 92;
    case "6M":
      return 184;
    case "YTD":
      return Math.max(
        1,
        Math.ceil(
          (now.getTime() - Date.UTC(now.getUTCFullYear(), 0, 1)) / 86_400_000,
        ),
      );
    case "1Y":
      return 366;
    case "2Y":
      return 731;
    case "5Y":
      return 1827;
    case "10Y":
      return 3653;
    case "MAX":
      return Number.POSITIVE_INFINITY;
  }
}

/**
 * Days of history each publisher keeps per bar size. Yahoo refuses a window
 * that reaches a minute past 60 or 730 days, hence one day less. Moscow has
 * no hard limit; its caps keep a chart to a few pages of 500 candles.
 */
const yahooDays: Partial<Record<BarSize, number>> = {
  "1m": 7,
  "5m": 59,
  "10m": 0,
  "15m": 59,
  "30m": 59,
  "1h": 729,
  "1d": 3660,
};
const moscowDays: Partial<Record<BarSize, number>> = {
  "1m": 2,
  "5m": 0,
  "10m": 31,
  "15m": 0,
  "30m": 31,
  "1h": 366,
  "1d": 3660,
};
/** Shortest window in which a bar size still draws a handful of bars. */
const minimumDays: Partial<Record<BarSize, number>> = {
  "1d": 5,
  "1wk": 84,
  "1mo": 360,
};

export const historyLimit = (size: BarSize, symbol: string): number =>
  (isMoscow(symbol) ? moscowDays : yahooDays)[size] ?? Number.POSITIVE_INFINITY;

/** Why a bar size cannot draw a window of `days`, or null when it can. */
export function intervalIssue(
  size: BarSize,
  days: number,
  symbol: string,
): string | null {
  const limit = historyLimit(size, symbol);
  if (limit === 0)
    return isMoscow(symbol)
      ? "Moscow Exchange does not publish this bar size"
      : "Yahoo Finance does not publish this bar size";
  if (days > limit) {
    if (size === "1d") return "Daily bars go back 10 years; use weekly";
    if (isMoscow(symbol))
      return `Offered for windows up to ${limit} days on Moscow Exchange`;
    return `Yahoo Finance keeps ${size} bars for ${limit === 7 ? 7 : limit + 1} days`;
  }
  if (days < (minimumDays[size] ?? 0)) return "Too few bars in this period";
  return null;
}

/** The densest readable bar size for a window of `days`. */
export function autoInterval(days: number, symbol: string): BarSize {
  if (isMoscow(symbol)) {
    if (days <= 7) return "10m";
    if (days <= 120) return "1h";
    return days <= 1100 ? "1d" : "1wk";
  }
  const continuous = isContinuous(symbol);
  if (days <= 1) return continuous ? "5m" : "1m";
  if (days <= 7) return continuous ? "15m" : "5m";
  if (days <= 45) return continuous ? "1h" : "30m";
  if (days <= 120) return "1h";
  return days <= 1100 ? "1d" : "1wk";
}

/**
 * `auto` on MAX cannot know how old a listing is: weekly bars are fetched
 * first, and a very long or very short history switches size.
 */
export function refineAuto(weeklyBars: number): BarSize {
  if (weeklyBars > 1040) return "1mo";
  return weeklyBars < 160 ? "1d" : "1wk";
}

/** The size to draw: the chosen one, or auto when it cannot draw the window. */
export function resolveInterval(
  interval: ChartInterval,
  days: number,
  symbol: string,
): BarSize {
  return interval !== "auto" && !intervalIssue(interval, days, symbol)
    ? interval
    : autoInterval(days, symbol);
}

const WARM_BARS = 1000;

/** Calendar days to load ahead of a window so long indicators are warm and there is history to pan into. */
export function warmupDays(size: BarSize, symbol: string): number {
  if (size === "1mo") return WARM_BARS * 31;
  if (size === "1wk") return WARM_BARS * 7;
  const continuous = isContinuous(symbol);
  if (size === "1d") return continuous ? WARM_BARS : WARM_BARS * 1.4;
  const moscow = isMoscow(symbol);
  const bars = moscow ? 300 : WARM_BARS;
  const hours = continuous ? 24 : ((moscow ? 15 : 6.5) * 5) / 7;
  // A long weekend must not leave a one-day chart without a session.
  const slack = continuous ? 1 : 4;
  return Math.ceil((bars * barMinutes[size]) / 60 / hours) + slack;
}

/** Bar size from the typical gap between bars, for series that do not say. */
export function inferBarSize(times: number[]): BarSize {
  const gaps = times
    .slice(1)
    .map((time, i) => time - times[i])
    .sort((a, b) => a - b);
  const minutes = (gaps[gaps.length >> 1] ?? 86_400) / 60;
  return barSizes.reduce((best, size) =>
    Math.abs(Math.log(barMinutes[size] / minutes)) <
    Math.abs(Math.log(barMinutes[best] / minutes))
      ? size
      : best,
  );
}
