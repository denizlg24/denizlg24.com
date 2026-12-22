import { describe, expect, test } from "bun:test";
import { type BetaInterval, betaIntervalDays } from "./beta-config";
import {
  asynchronous,
  benchmarkStudy,
  blume,
  estimateBeta,
  type PairedReturn,
  pairedReturns,
  residualCurve,
  rollingEstimates,
  sessionBars,
  tQuantile95,
  yearsFor,
} from "./beta-study";
import type { ChartPoint } from "./models";

const DAY = 86_400;
const START = Date.UTC(2020, 0, 1) / 1000;
const TRADING_DAYS_A_YEAR = 252;

const bar = (time: number, close: number): ChartPoint => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: null,
});

const at = (iso: string) => Date.parse(iso) / 1000;

const bars = (closes: number[]) =>
  closes.map((close, i) => bar(START + i * DAY, close));

/** Closes that realise the given returns, one more than there are returns. */
const closesOf = (returns: number[], first = 100) => {
  const closes = [first];
  for (const move of returns)
    closes.push(closes[closes.length - 1] * (1 + move));
  return closes;
};

const wave = (length: number) =>
  Array.from(
    { length },
    (_, i) => 0.012 * Math.sin(i * 1.7) + 0.006 * Math.cos(i * 0.61),
  );

const pairs = (xs: number[], ys: number[]): PairedReturn[] =>
  xs.map((x, i) => ({ time: START + i * DAY, x, y: ys[i] }));

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The textbook regression, from its definition. */
const reference = (sample: PairedReturn[]) => {
  const n = sample.length;
  const mx = sum(sample.map((p) => p.x)) / n;
  const my = sum(sample.map((p) => p.y)) / n;
  const sxx = sum(sample.map((p) => (p.x - mx) ** 2));
  const sxy = sum(sample.map((p) => (p.x - mx) * (p.y - my)));
  const syy = sum(sample.map((p) => (p.y - my) ** 2));
  const beta = sxy / sxx;
  const alpha = my - beta * mx;
  const rss = sum(sample.map((p) => (p.y - alpha - beta * p.x) ** 2));
  return {
    beta,
    alpha,
    rss,
    correlation: sxy / Math.sqrt(sxx * syy),
    r2: 1 - rss / syy,
    slopeError: Math.sqrt(rss / (n - 2) / sxx),
  };
};

const noisy = (length: number) => {
  const xs = wave(length);
  return pairs(
    xs,
    xs.map((x, i) => 0.0003 + 1.2 * x + 0.004 * Math.sin(i * 2.9 + 1)),
  );
};

describe("session bars", () => {
  test("a bar stamped with New York's open sits on that date at midnight UTC", () => {
    const [only] = sessionBars([bar(at("2026-01-06T14:30:00Z"), 10)]);
    expect(only.time).toBe(at("2026-01-06T00:00:00Z"));
    expect(only.close).toBe(10);
  });

  test("Sydney's open the evening before belongs to its own next date", () => {
    // 10:00 AEDT on Tue 6 and Wed 7 January 2026
    const result = sessionBars([
      bar(at("2026-01-05T23:00:00Z"), 10),
      bar(at("2026-01-06T23:00:00Z"), 11),
    ]);
    expect(result.map((p) => [p.time, p.close])).toEqual([
      [at("2026-01-06T00:00:00Z"), 10],
      [at("2026-01-07T00:00:00Z"), 11],
    ]);
  });

  test("bars come out one per date, oldest first", () => {
    const result = sessionBars([
      bar(at("2026-01-08T14:30:00Z"), 12),
      bar(at("2026-01-06T14:30:00Z"), 10),
      bar(at("2026-01-07T14:30:00Z"), 11),
      bar(at("2026-01-08T14:30:00Z"), 12),
    ]);
    expect(result.map((p) => p.time)).toEqual([
      at("2026-01-06T00:00:00Z"),
      at("2026-01-07T00:00:00Z"),
      at("2026-01-08T00:00:00Z"),
    ]);
  });

  test("no bars give no bars", () => {
    expect(sessionBars([])).toEqual([]);
  });
});

describe("paired returns", () => {
  test("x is the benchmark's return and y the security's, as fractions", () => {
    const result = pairedReturns(bars([100, 110, 99]), bars([50, 51, 48.45]));
    expect(result.map((p) => p.time)).toEqual([START + DAY, START + 2 * DAY]);
    expect(result[0].y).toBeCloseTo(0.1, 12);
    expect(result[0].x).toBeCloseTo(0.02, 12);
    expect(result[1].y).toBeCloseTo(-0.1, 12);
    expect(result[1].x).toBeCloseTo(-0.05, 12);
  });

  test("a date only one side traded is spanned, never paired with another", () => {
    // Shared dates: 0, 1, 3, 5. The security skips 2, the benchmark skips 4.
    const security = bars([100, 110, 0, 121, 500, 60.5]).filter(
      (_, i) => i !== 2,
    );
    const benchmark = bars([200, 210, 999, 231, 0, 207.9]).filter(
      (_, i) => i !== 4,
    );
    const result = pairedReturns(security, benchmark);
    expect(result.map((p) => (p.time - START) / DAY)).toEqual([1, 3, 5]);
    const expected = [
      [0.05, 0.1],
      [0.1, 0.1],
      [-0.1, -0.5],
    ];
    expected.forEach(([x, y], i) => {
      expect(result[i].x).toBeCloseTo(x, 12);
      expect(result[i].y).toBeCloseTo(y, 12);
    });
  });

  test("history only one side has, at either end, is left out", () => {
    const benchmark = bars([10, 20, 100, 101, 102.01, 300]);
    const security = [
      bar(START + 2 * DAY, 50),
      bar(START + 3 * DAY, 51),
      bar(START + 4 * DAY, 52.02),
    ];
    const result = pairedReturns(security, benchmark);
    expect(result).toHaveLength(2);
    for (const pair of result) {
      expect(pair.x).toBeCloseTo(0.01, 12);
      expect(pair.y).toBeCloseTo(0.02, 12);
    }
  });

  test("exchanges opening at different hours still pair by date", () => {
    const london = [
      bar(at("2026-01-06T08:00:00Z"), 100),
      bar(at("2026-01-07T08:00:00Z"), 102),
      bar(at("2026-01-08T08:00:00Z"), 102),
    ];
    const newYork = [
      bar(at("2026-01-06T14:30:00Z"), 100),
      bar(at("2026-01-07T14:30:00Z"), 101),
      bar(at("2026-01-08T14:30:00Z"), 104.03),
    ];
    const result = pairedReturns(sessionBars(london), sessionBars(newYork));
    expect(result).toHaveLength(2);
    expect(result[0].y).toBeCloseTo(0.02, 12);
    expect(result[0].x).toBeCloseTo(0.01, 12);
    expect(result[1].y).toBeCloseTo(0, 12);
    expect(result[1].x).toBeCloseTo(0.03, 12);
  });

  test("a multi-day return compounds the closes instead of adding dailies", () => {
    // +10% twice is +21%, not +20%; -10% then +10% is -1%, not 0.
    const security = bars([100, 110, 121, 108.9, 119.79]);
    const benchmark = bars([100, 120, 144, 72, 108]);
    const result = pairedReturns(security, benchmark, 2);
    expect(result).toHaveLength(2);
    expect(result[0].y).toBeCloseTo(0.21, 12);
    expect(result[0].x).toBeCloseTo(0.44, 12);
    expect(result[1].y).toBeCloseTo(-0.01, 12);
    expect(result[1].x).toBeCloseTo(-0.25, 12);
  });

  test("periods end on the latest shared date and drop the remainder at the old end", () => {
    // Eight bars, step 3: period ends at 7 and 4, the first starting at 1.
    const closes = [1000, 100, 7, 9, 150, 3, 5, 300];
    const result = pairedReturns(bars(closes), bars(closes), 3);
    expect(result.map((p) => (p.time - START) / DAY)).toEqual([4, 7]);
    expect(result[0].y).toBeCloseTo(0.5, 12);
    expect(result[1].y).toBeCloseTo(1, 12);
  });

  test("no overlap, one shared date or nothing at all gives no returns", () => {
    const early = bars([1, 2, 3]);
    const late = early.map((p) => ({ ...p, time: p.time + 100 * DAY }));
    expect(pairedReturns(early, late)).toEqual([]);
    expect(pairedReturns([], early)).toEqual([]);
    expect(pairedReturns(early, [])).toEqual([]);
    expect(pairedReturns(early.slice(0, 1), early)).toEqual([]);
    expect(pairedReturns(early, early, 3)).toEqual([]);
  });
});

describe("beta estimate", () => {
  test("a security moving 1.5 times its benchmark has beta 1.5, no alpha and a perfect fit", () => {
    const xs = wave(60);
    const estimate = estimateBeta(
      pairs(
        xs,
        xs.map((x) => 1.5 * x),
      ),
    );
    expect(estimate?.beta).toBeCloseTo(1.5, 9);
    expect(estimate?.alpha).toBeCloseTo(0, 6);
    expect(estimate?.r2).toBeCloseTo(1, 9);
    expect(estimate?.correlation).toBeCloseTo(1, 9);
    expect(estimate?.low).toBeCloseTo(1.5, 6);
    expect(estimate?.high).toBeCloseTo(1.5, 6);
    expect(estimate?.residualVolatility).toBeCloseTo(0, 5);
    expect(estimate?.observations).toBe(60);
    expect(estimate?.from).toBeLessThanOrEqual(START);
    expect(estimate?.to).toBe(START + 59 * DAY);
  });

  test("a security moving half as much the other way has beta -0.5 and correlation -1", () => {
    const xs = wave(60);
    const estimate = estimateBeta(
      pairs(
        xs,
        xs.map((x) => -0.5 * x),
      ),
    );
    expect(estimate?.beta).toBeCloseTo(-0.5, 9);
    expect(estimate?.correlation).toBeCloseTo(-1, 9);
    expect(estimate?.r2).toBeCloseTo(1, 9);
  });

  test("a noisy security matches the textbook regression", () => {
    const sample = noisy(80);
    const expected = reference(sample);
    const estimate = estimateBeta(sample);
    expect(estimate?.beta).toBeCloseTo(expected.beta, 9);
    expect(estimate?.correlation).toBeCloseTo(expected.correlation, 9);
    expect(estimate?.r2).toBeCloseTo(expected.r2, 9);
    expect(estimate?.standardError).toBeCloseTo(expected.slopeError, 9);
  });

  test("alpha is the intercept annualised over the interval, in percent", () => {
    const xs = wave(40);
    const sample = pairs(
      xs,
      xs.map((x) => 0.0002 + 1.2 * x),
    );
    // 0.02% a day over 252 days; 0.02% a 30-day period over 8.4 of them
    expect(estimateBeta(sample)?.alpha).toBeCloseTo(
      0.0002 * TRADING_DAYS_A_YEAR * 100,
      6,
    );
    expect(estimateBeta(sample, 30)?.alpha).toBeCloseTo(
      0.0002 * (TRADING_DAYS_A_YEAR / 30) * 100,
      6,
    );
  });

  test("residual volatility annualises what beta leaves unexplained", () => {
    // The spec leaves the divisor open between n and the unbiased n - 2.
    const sample = noisy(80);
    const { rss } = reference(sample);
    const annual = (divisor: number) =>
      Math.sqrt((rss / divisor) * TRADING_DAYS_A_YEAR) * 100;
    const volatility = estimateBeta(sample)?.residualVolatility;
    expect(volatility).toBeGreaterThanOrEqual(annual(80) - 1e-9);
    expect(volatility).toBeLessThanOrEqual(annual(78) + 1e-9);
  });

  test("the range is the slope's 95% Student-t interval", () => {
    // Twelve returns leave ten degrees of freedom: t = 2.228
    const sample = noisy(12);
    const { beta, slopeError } = reference(sample);
    const estimate = estimateBeta(sample);
    expect(estimate?.low).toBeCloseTo(beta - 2.228 * slopeError, 2);
    expect(estimate?.high).toBeCloseTo(beta + 2.228 * slopeError, 2);
  });

  test("the t quantile matches the published table", () => {
    const table: [number, number][] = [
      [10, 2.228],
      [20, 2.086],
      [30, 2.042],
      [60, 2.0],
      [120, 1.98],
      [100_000, 1.96],
    ];
    for (const [degrees, quantile] of table)
      expect(tQuantile95(degrees)).toBeCloseTo(quantile, 2);
  });

  test("the adjusted beta drifts a third of the way to 1", () => {
    expect(blume(1)).toBeCloseTo(1, 10);
    expect(blume(1.9)).toBeCloseTo(1.6, 1);
    expect(blume(0.1)).toBeCloseTo(0.4, 1);
    const sample = noisy(40);
    const estimate = estimateBeta(sample);
    expect(estimate?.adjustedBeta).toBeCloseTo(
      blume(reference(sample).beta),
      9,
    );
  });

  test("fewer than 12 returns give no estimate, 12 do", () => {
    expect(estimateBeta([])).toBeNull();
    expect(estimateBeta(noisy(11))).toBeNull();
    expect(estimateBeta(noisy(12))?.observations).toBe(12);
  });

  test("a benchmark that never varies gives no estimate", () => {
    const ys = wave(30);
    for (const flat of [0, 0.1, 0.001, -0.0123])
      expect(
        estimateBeta(
          pairs(
            ys.map(() => flat),
            ys,
          ),
        ),
      ).toBeNull();
  });
});

describe("rolling beta", () => {
  test("a constant beta is flat, one point per window end, oldest first", () => {
    const xs = wave(50);
    const returns = pairs(
      xs,
      xs.map((x) => 1.5 * x),
    );
    const series = rollingEstimates(returns, 20);
    expect(series.map((p) => p.time)).toEqual(
      returns.slice(19).map((p) => p.time),
    );
    for (const point of series) expect(point.beta).toBeCloseTo(1.5, 8);
  });

  test("each point equals the regression over just its own window", () => {
    const returns = noisy(70);
    // A crash that must leave no trace once it is out of the window
    returns[15] = { ...returns[15], x: -0.35, y: 0.6 };
    const series = rollingEstimates(returns, 12);
    expect(series).toHaveLength(59);
    series.forEach((point, i) => {
      const { beta, slopeError } = reference(returns.slice(i, i + 12));
      expect(point.beta).toBeCloseTo(beta, 8);
      const half = tQuantile95(10) * slopeError;
      expect(point.low).toBeCloseTo(beta - half, 8);
      expect(point.high).toBeCloseTo(beta + half, 8);
    });
  });

  test("the adjusted series is the raw one with Blume's adjustment", () => {
    const returns = noisy(30);
    const adjusted = rollingEstimates(returns, 15, true);
    expect(adjusted).toHaveLength(16);
    adjusted.forEach((point, i) => {
      expect(point.beta).toBeCloseTo(
        blume(reference(returns.slice(i, i + 15)).beta),
        8,
      );
      expect(point.low).toBeLessThan(point.beta);
      expect(point.high).toBeGreaterThan(point.beta);
    });
  });

  test("a window as long as the history gives one point, a longer one none", () => {
    const returns = noisy(24);
    expect(rollingEstimates(returns, 24)).toHaveLength(1);
    expect(rollingEstimates(returns, 25)).toEqual([]);
    expect(rollingEstimates([], 12)).toEqual([]);
  });

  test("windows of fewer than 12 returns show no beta", () => {
    expect(rollingEstimates(noisy(40), 11)).toEqual([]);
  });

  test("windows where the benchmark stood still show no beta", () => {
    const xs = [...wave(20), ...wave(20).map(() => 0)];
    const returns = pairs(xs, wave(41).slice(1));
    const series = rollingEstimates(returns, 12);
    for (const point of series) expect(Number.isFinite(point.beta)).toBe(true);
    // Windows ending at 31 or later see nothing but zero benchmark returns.
    const flatFrom = returns[31].time;
    expect(series.filter((p) => p.time >= flatFrom)).toEqual([]);
  });
});

describe("residual curve", () => {
  test("is the running sum of return less beta times the benchmark, in percent", () => {
    // 2% - 1%, then 1% - 2%, then 0% + 1%
    const curve = residualCurve(pairs([0.01, 0.02, -0.01], [0.02, 0.01, 0]), 1);
    expect(curve.map((p) => p.time)).toEqual([
      START,
      START + DAY,
      START + 2 * DAY,
    ]);
    [1, 0, 1].forEach((value, i) => {
      expect(curve[i].cumulative).toBeCloseTo(value, 10);
    });
  });

  test("stays at zero when beta explains everything", () => {
    const xs = wave(30);
    const curve = residualCurve(
      pairs(
        xs,
        xs.map((x) => 1.5 * x),
      ),
      1.5,
    );
    expect(curve).toHaveLength(30);
    for (const point of curve) expect(point.cumulative).toBeCloseTo(0, 10);
  });

  test("no returns give no curve", () => {
    expect(residualCurve([], 1)).toEqual([]);
  });
});

describe("benchmark study", () => {
  const study = (
    benchmarkReturns: number[],
    securityReturns: number[],
    windows: number[],
    interval: BetaInterval = "1d",
  ) =>
    benchmarkStudy(
      bars(closesOf(securityReturns, 40)),
      { symbol: "^GSPC", points: bars(closesOf(benchmarkReturns, 4000)) },
      { interval, windows },
    );

  test("a constant 1.5 beta shows in the full history, every window, up and down", () => {
    const xs = wave(120);
    const result = study(
      xs,
      xs.map((x) => 1.5 * x),
      [60, 20],
    );
    expect(result.symbol).toBe("^GSPC");
    expect(result.returns).toHaveLength(120);
    expect(result.full?.beta).toBeCloseTo(1.5, 8);
    expect(result.windows).toHaveLength(2);
    for (const { window, estimate } of result.windows) {
      expect(estimate?.beta).toBeCloseTo(1.5, 8);
      expect(estimate?.observations).toBe(window);
    }
    expect(result.up?.beta).toBeCloseTo(1.5, 8);
    expect(result.down?.beta).toBeCloseTo(1.5, 8);
  });

  test("windows come back shortest first, however they were configured", () => {
    const xs = wave(120);
    const ys = xs.map((x) => 1.5 * x);
    for (const windows of [
      [60, 20, 100],
      [100, 60, 20],
      [20, 60, 100],
    ]) {
      const result = study(xs, ys, windows);
      expect(result.windows.map((w) => w.window)).toEqual([20, 60, 100]);
      expect(result.windows.map((w) => w.estimate?.observations)).toEqual([
        20, 60, 100,
      ]);
    }
  });

  test("a window reads the latest returns, not the oldest", () => {
    const xs = wave(90);
    const result = study(
      xs,
      xs.map((x, i) => (i < 60 ? 0.5 : 2) * x),
      [30],
    );
    expect(result.windows[0].estimate?.beta).toBeCloseTo(2, 8);
  });

  test("a window longer than the history has no estimate", () => {
    const xs = wave(30);
    const result = study(
      xs,
      xs.map((x) => 1.5 * x),
      [31],
    );
    expect(result.windows).toEqual([{ window: 31, estimate: null }]);
    expect(result.full?.beta).toBeCloseTo(1.5, 8);
  });

  test("up beta uses only rising periods, down beta only falling ones", () => {
    // Doubles the benchmark's gains, halves its losses, jumps when it is flat.
    const cycle = [0.01, -0.02, 0, 0.03, -0.005, 0.004];
    const xs = Array.from({ length: 90 }, (_, i) => cycle[i % 6]);
    const result = study(
      xs,
      xs.map((x) => (x > 0 ? 2 * x : x < 0 ? 0.5 * x : 0.05)),
      [30],
    );
    expect(result.upObservations).toBe(45);
    expect(result.downObservations).toBe(30);
    expect(result.up?.beta).toBeCloseTo(2, 8);
    expect(result.up?.observations).toBe(45);
    expect(result.down?.beta).toBeCloseTo(0.5, 8);
    expect(result.down?.observations).toBe(30);
  });

  test("too few falling periods give no down beta but still count", () => {
    const xs = Array.from({ length: 40 }, (_, i) =>
      i % 4 === 0 && i < 40 ? -0.01 - i / 10_000 : 0.01 + i / 10_000,
    );
    const result = study(
      xs,
      xs.map((x) => 1.5 * x),
      [20],
    );
    expect(result.downObservations).toBe(10);
    expect(result.down).toBeNull();
    expect(result.upObservations).toBe(30);
    expect(result.up?.beta).toBeCloseTo(1.5, 8);
  });

  test("every interval is measured on the same history", () => {
    const xs = wave(200);
    const result = study(
      xs,
      xs.map((x) => 0.8 * x),
      [20],
    );
    expect(
      result.byInterval.map((cell) => [cell.interval, cell.observations]),
    ).toEqual([
      ["1d", 200],
      ["1wk", 40],
      ["15d", 13],
      ["30d", 6],
      ["60d", 3],
    ]);
    const estimated = result.byInterval
      .filter((cell) => cell.estimate !== null)
      .map((cell) => cell.interval);
    expect(estimated).toEqual(["1d", "1wk", "15d"]);
  });

  test("a weekly study regresses five-day compounded returns", () => {
    const xs = wave(150);
    const ys = xs.map((x, i) => 1.1 * x + 0.003 * Math.sin(i * 2.3));
    const compounded = (moves: number[]) =>
      Array.from(
        { length: 30 },
        (_, k) =>
          moves.slice(k * 5, k * 5 + 5).reduce((a, r) => a * (1 + r), 1) - 1,
      );
    const expected = reference(pairs(compounded(xs), compounded(ys)));
    const result = study(xs, ys, [12], "1wk");
    expect(result.returns).toHaveLength(30);
    expect(result.full?.beta).toBeCloseTo(expected.beta, 8);
    expect(result.full?.r2).toBeCloseTo(expected.r2, 8);
  });

  test("a benchmark that never moves gives no beta anywhere", () => {
    const result = study(
      wave(60).map(() => 0),
      wave(60),
      [20],
    );
    expect(result.full).toBeNull();
    expect(result.windows[0].estimate).toBeNull();
    expect(result.up).toBeNull();
    expect(result.down).toBeNull();
    expect(result.upObservations).toBe(0);
    expect(result.downObservations).toBe(0);
  });

  test("holidays on either side leave the beta of the shared dates intact", () => {
    const xs = wave(100);
    const security = bars(
      closesOf(
        xs.map((x) => 1.5 * x),
        40,
      ),
    );
    const benchmark = bars(closesOf(xs, 4000));
    const thinnedSecurity = security.filter((_, i) => i % 11 !== 5);
    const thinnedBenchmark = benchmark.filter((_, i) => i % 13 !== 7);
    const shared = security
      .map((point, i) => ({ y: point.close, x: benchmark[i].close, i }))
      .filter(({ i }) => i % 11 !== 5 && i % 13 !== 7);
    const expected = reference(
      shared.slice(1).map((point, k) => ({
        time: START + point.i * DAY,
        x: point.x / shared[k].x - 1,
        y: point.y / shared[k].y - 1,
      })),
    );
    const result = benchmarkStudy(
      thinnedSecurity,
      { symbol: "^GSPC", points: thinnedBenchmark },
      { interval: "1d", windows: [20] },
    );
    expect(result.returns).toHaveLength(shared.length - 1);
    expect(result.full?.beta).toBeCloseTo(expected.beta, 8);
    expect(result.full?.r2).toBeCloseTo(expected.r2, 8);
  });

  test("a Sydney listing pairs with New York by session date", () => {
    // The same daily moves, 1.5 times as large, on each exchange's own dates.
    const xs = wave(60);
    const midnight = at("2026-01-06T00:00:00Z");
    const newYork = closesOf(xs, 4000).map((close, i) =>
      bar(midnight + i * DAY + 14.5 * 3600, close),
    );
    const sydney = closesOf(
      xs.map((x) => 1.5 * x),
      40,
    ).map((close, i) => bar(midnight + i * DAY - 3600, close));
    const result = benchmarkStudy(
      sessionBars(sydney),
      { symbol: "^GSPC", points: sessionBars(newYork) },
      { interval: "1d", windows: [20] },
    );
    expect(result.full?.observations).toBe(60);
    expect(result.full?.beta).toBeCloseTo(1.5, 8);
    expect(result.full?.r2).toBeCloseTo(1, 8);
  });

  test("no history gives an empty study", () => {
    const result = benchmarkStudy(
      [],
      { symbol: "^GSPC", points: [] },
      { interval: "1d", windows: [20] },
    );
    expect(result.returns).toEqual([]);
    expect(result.full).toBeNull();
    expect(result.byInterval.every((c) => c.estimate === null)).toBe(true);
  });
});

describe("history needed", () => {
  test("whole years that cover the observations asked for", () => {
    const cases: [BetaInterval, number][] = [
      ["1d", 60],
      ["1d", 600],
      ["1wk", 104],
      ["15d", 24],
      ["30d", 24],
      ["60d", 12],
    ];
    for (const [interval, observations] of cases) {
      const years = yearsFor(interval, observations);
      expect(Number.isInteger(years)).toBe(true);
      expect(
        (years * TRADING_DAYS_A_YEAR) / betaIntervalDays[interval],
      ).toBeGreaterThanOrEqual(observations);
    }
  });
});

describe("asynchronous sessions", () => {
  const opening = (time: string) =>
    ["2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"].map((date, i) =>
      bar(at(`${date}T${time}:00Z`), 100 + i),
    );

  test("the same open is synchronous", () => {
    expect(asynchronous(opening("14:30"), opening("14:30"))).toBe(false);
  });

  test("three hours apart is asynchronous, just under is not", () => {
    expect(asynchronous(opening("11:30"), opening("14:30"))).toBe(true);
    expect(asynchronous(opening("14:30"), opening("11:30"))).toBe(true);
    expect(asynchronous(opening("11:31"), opening("14:30"))).toBe(false);
  });

  test("London and New York are asynchronous", () => {
    expect(asynchronous(opening("08:00"), opening("14:30"))).toBe(true);
  });

  test("Sydney at 23:00 and Tokyo at midnight UTC open an hour apart", () => {
    expect(asynchronous(opening("23:00"), opening("00:00"))).toBe(false);
    expect(asynchronous(opening("00:00"), opening("23:00"))).toBe(false);
  });
});
