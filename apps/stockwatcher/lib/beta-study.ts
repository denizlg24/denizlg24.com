import { align, leastSquares, stdev, TRADING_DAYS } from "./analytics";
import {
  type BetaConfig,
  type BetaInterval,
  betaIntervalDays,
  betaIntervals,
  MIN_BETA_OBSERVATIONS,
} from "./beta-config";
import type { ChartPoint } from "./models";

const DAY = 86_400;

/**
 * Daily bars on their exchange's own calendar date (time = that date at 00:00
 * UTC), one per date, oldest first. Yahoo stamps a bar with its session's
 * open, which for Sydney, Auckland or summer-time FX falls on the previous
 * UTC day; a series that opens that late is moved forward to its own date.
 */
export function sessionBars(points: ChartPoint[]): ChartPoint[] {
  // The last bar carries the latest trade's time while a session is open.
  const lateOpens = points
    .slice(0, -1)
    .map((point) => point.time % DAY)
    .filter((second) => second >= 20 * 3600);
  const shift = lateOpens.length
    ? DAY - lateOpens.reduce((a, b) => Math.min(a, b))
    : 0;
  const byDay = new Map<number, ChartPoint>();
  for (const point of points) {
    const day = Math.floor((point.time + shift) / DAY);
    byDay.set(day, { ...point, time: day * DAY });
  }
  return [...byDay.values()].sort((a, b) => a.time - b.time);
}

/** One pair of returns over the same dates, as fractions; `time` is the end date. */
export type PairedReturn = { time: number; x: number; y: number };

/**
 * Non-overlapping `step`-day returns on the dates both series traded. The
 * sampling is anchored on the latest shared date, so the newest move is
 * always in the study and any remainder is dropped at the old end.
 */
export function pairedReturns(
  security: ChartPoint[],
  benchmark: ChartPoint[],
  step = 1,
): PairedReturn[] {
  const pairs = align(sessionBars(security), sessionBars(benchmark));
  const out: PairedReturn[] = [];
  for (
    let i = ((pairs.length - 1) % step) + step;
    i < pairs.length;
    i += step
  ) {
    const now = pairs[i];
    const before = pairs[i - step];
    if (before.a > 0 && before.b > 0)
      out.push({
        time: now.time,
        x: now.b / before.b - 1,
        y: now.a / before.a - 1,
      });
  }
  return out;
}

/** Blume's adjustment: betas drift towards 1. */
export const blume = (beta: number) => 0.67 * beta + 0.33;

/** Two-sided 95% Student-t quantile (Cornish-Fisher expansion of the normal's). */
export function tQuantile95(degrees: number) {
  const z = 1.959964;
  return (
    z +
    (z ** 3 + z) / (4 * degrees) +
    (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * degrees ** 2) +
    (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * degrees ** 3)
  );
}

export type BetaEstimate = {
  beta: number;
  adjustedBeta: number;
  /** 95% confidence range of the raw beta. */
  low: number;
  high: number;
  r2: number;
  correlation: number;
  /** Intercept × periods a year, percent. */
  alpha: number;
  standardError: number;
  /** Annualised volatility of what beta does not explain, percent. */
  residualVolatility: number;
  observations: number;
  from: number;
  to: number;
};

/** OLS over the returns; null under `MIN_BETA_OBSERVATIONS`. */
export function estimateBeta(
  returns: PairedReturn[],
  step = 1,
): BetaEstimate | null {
  if (returns.length < MIN_BETA_OBSERVATIONS) return null;
  const xs = returns.map((item) => item.x);
  const ys = returns.map((item) => item.y);
  const fit = leastSquares(xs, ys);
  if (!fit) return null;
  const margin = tQuantile95(returns.length - 2) * fit.standardError;
  const periods = TRADING_DAYS / step;
  const residuals = ys.map((y, i) => y - fit.alpha - fit.beta * xs[i]);
  return {
    beta: fit.beta,
    adjustedBeta: blume(fit.beta),
    low: fit.beta - margin,
    high: fit.beta + margin,
    r2: fit.r2,
    correlation: fit.correlation,
    alpha: fit.alpha * periods * 100,
    standardError: fit.standardError,
    residualVolatility: stdev(residuals) * Math.sqrt(periods) * 100,
    observations: fit.observations,
    from: returns[0].time,
    to: returns[returns.length - 1].time,
  };
}

export type RollingBetaPoint = {
  time: number;
  beta: number;
  low: number;
  high: number;
};

/** Beta over every trailing window of `window` returns, with its 95% range. */
export function rollingEstimates(
  returns: PairedReturn[],
  window: number,
  adjusted = false,
): RollingBetaPoint[] {
  if (window < MIN_BETA_OBSERVATIONS) return [];
  const xs = returns.map((item) => item.x);
  const ys = returns.map((item) => item.y);
  const t = tQuantile95(window - 2);
  const scale = adjusted ? blume : (value: number) => value;
  const out: RollingBetaPoint[] = [];
  for (let end = window; end <= returns.length; end++) {
    const fit = leastSquares(
      xs.slice(end - window, end),
      ys.slice(end - window, end),
    );
    if (!fit) continue;
    out.push({
      time: returns[end - 1].time,
      beta: scale(fit.beta),
      low: scale(fit.beta - t * fit.standardError),
      high: scale(fit.beta + t * fit.standardError),
    });
  }
  return out;
}

export type ResidualPoint = {
  time: number;
  /** Running sum of return less beta × benchmark return, percent. */
  cumulative: number;
};

/** What the security earned beyond its beta: alpha and noise, summed. */
export function residualCurve(
  returns: PairedReturn[],
  beta: number,
): ResidualPoint[] {
  let total = 0;
  return returns.map((item) => {
    total += (item.y - beta * item.x) * 100;
    return { time: item.time, cumulative: total };
  });
}

export type BetaCell = {
  interval: BetaInterval;
  observations: number;
  estimate: BetaEstimate | null;
};

export type BenchmarkStudy = {
  symbol: string;
  /** Returns of the configured interval, over the whole history. */
  returns: PairedReturn[];
  full: BetaEstimate | null;
  /** The latest window of each configured length. */
  windows: { window: number; estimate: BetaEstimate | null }[];
  /** Beta over the periods the benchmark rose, and over those it fell. */
  up: BetaEstimate | null;
  down: BetaEstimate | null;
  upObservations: number;
  downObservations: number;
  /** The same history at every return interval. */
  byInterval: BetaCell[];
};

export function benchmarkStudy(
  security: ChartPoint[],
  benchmark: { symbol: string; points: ChartPoint[] },
  config: Pick<BetaConfig, "interval" | "windows">,
): BenchmarkStudy {
  const step = betaIntervalDays[config.interval];
  const returns = pairedReturns(security, benchmark.points, step);
  const up = returns.filter((item) => item.x > 0);
  const down = returns.filter((item) => item.x < 0);
  return {
    symbol: benchmark.symbol,
    returns,
    full: estimateBeta(returns, step),
    windows: config.windows
      .toSorted((a, b) => a - b)
      .map((window) => ({
        window,
        estimate:
          returns.length >= window
            ? estimateBeta(returns.slice(-window), step)
            : null,
      })),
    up: estimateBeta(up, step),
    down: estimateBeta(down, step),
    upObservations: up.length,
    downObservations: down.length,
    byInterval: betaIntervals.map((interval) => {
      const days = betaIntervalDays[interval];
      const sample =
        interval === config.interval
          ? returns
          : pairedReturns(security, benchmark.points, days);
      return {
        interval,
        observations: sample.length,
        estimate: estimateBeta(sample, days),
      };
    }),
  };
}

/** Whole years of history that yield `observations` returns of the interval. */
export const yearsFor = (interval: BetaInterval, observations: number) =>
  Math.ceil((observations * betaIntervalDays[interval] + 1) / TRADING_DAYS);

const openingSecond = (points: ChartPoint[]) => {
  const seconds = points
    .slice(0, -1)
    .map((point) => point.time % DAY)
    .sort((a, b) => a - b);
  return seconds.length ? seconds[seconds.length >> 1] : null;
};

/**
 * True when the two series' daily bars open three or more hours apart, so a
 * "day" on one covers different news from a day on the other and daily beta
 * reads low.
 */
export function asynchronous(a: ChartPoint[], b: ChartPoint[]) {
  const left = openingSecond(a);
  const right = openingSecond(b);
  if (left == null || right == null) return false;
  const gap = Math.abs(left - right);
  return Math.min(gap, DAY - gap) >= 3 * 3600;
}
