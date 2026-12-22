import { describe, expect, test } from "bun:test";
import {
  autoInterval,
  type BarSize,
  barMinutes,
  barSizes,
  historyLimit,
  inferBarSize,
  intervalIssue,
  isIntraday,
  rangeDays,
  refineAuto,
  resolveInterval,
} from "./chart-interval";
import { chartIntervals, rangeKeys } from "./universes";

const now = new Date("2026-12-22T15:00:00Z");

const symbols = [
  "AAPL",
  "ASML.AS",
  "7203.T",
  "^GSPC",
  "BTC-USD",
  "EURUSD=X",
  "ES=F",
  "SBER.ME",
];

const everyRange = symbols.flatMap((symbol) =>
  rangeKeys.map((range) => ({ symbol, range, days: rangeDays(range, now) })),
);

const minutesOf = (size: BarSize) => barMinutes[size];

describe("range lengths", () => {
  test("cover the calendar days they name", () => {
    expect(rangeDays("1D", now)).toBeGreaterThanOrEqual(1);
    const within = (days: number, low: number, high: number) => {
      expect(days).toBeGreaterThanOrEqual(low);
      expect(days).toBeLessThanOrEqual(high);
    };
    within(rangeDays("1M", now), 28, 32);
    within(rangeDays("3M", now), 89, 93);
    within(rangeDays("6M", now), 180, 185);
    within(rangeDays("1Y", now), 365, 367);
    within(rangeDays("5Y", now), 1_825, 1_828);
  });

  test("year to date runs from 1 January", () => {
    // 22 December is day 356 of 2026.
    const days = rangeDays("YTD", now);
    expect(days).toBeGreaterThanOrEqual(355);
    expect(days).toBeLessThanOrEqual(357);
  });

  test("MAX is unbounded", () => {
    expect(rangeDays("MAX", now)).toBeGreaterThan(rangeDays("10Y", now));
  });
});

describe("intervals per range", () => {
  test("the automatic choice is always allowed", () => {
    const refused = everyRange.filter(
      ({ symbol, days }) =>
        intervalIssue(autoInterval(days, symbol), days, symbol) !== null,
    );
    expect(refused).toEqual([]);
  });

  test("the automatic choice is allowed for windows of any length", () => {
    const refused: string[] = [];
    for (const symbol of symbols)
      for (let days = 1; days <= 4_000; days += 1) {
        const size = autoInterval(days, symbol);
        const issue = intervalIssue(size, days, symbol);
        if (issue !== null)
          refused.push(`${symbol} ${days}d ${size}: ${issue}`);
      }
    expect(refused).toEqual([]);
  });

  test("the automatic choice is allowed on the first days of a year to date", () => {
    for (const day of [
      "2027-01-01T00:00:00Z",
      "2027-01-01T15:00:00Z",
      "2027-01-02T12:00:00Z",
    ]) {
      const days = rangeDays("YTD", new Date(day));
      expect(Number.isFinite(days)).toBe(true);
      for (const symbol of symbols)
        expect(
          intervalIssue(autoInterval(days, symbol), days, symbol),
        ).toBeNull();
    }
  });

  test("an allowed interval is used as chosen", () => {
    for (const { symbol, days } of everyRange)
      for (const interval of chartIntervals) {
        if (interval === "auto") continue;
        if (intervalIssue(interval, days, symbol) !== null) continue;
        expect(resolveInterval(interval, days, symbol)).toBe(interval);
      }
  });

  test("an interval that is not allowed falls back to one that is", () => {
    let fallbacks = 0;
    for (const { symbol, days } of everyRange)
      for (const interval of chartIntervals) {
        const size = resolveInterval(interval, days, symbol);
        expect(barSizes).toContain(size);
        expect(intervalIssue(size, days, symbol)).toBeNull();
        if (interval !== "auto" && size !== interval) fallbacks += 1;
      }
    expect(fallbacks).toBeGreaterThan(0);
  });

  test("auto resolves to the automatic choice", () => {
    for (const { symbol, days } of everyRange)
      expect(resolveInterval("auto", days, symbol)).toBe(
        autoInterval(days, symbol),
      );
  });

  test("a bar size is refused beyond the history its source keeps", () => {
    for (const { symbol, days } of everyRange)
      for (const size of barSizes)
        if (days > historyLimit(size, symbol))
          expect(intervalIssue(size, days, symbol)).not.toBeNull();
  });

  // Yahoo serves 1m for the last 30 days, 5m to 30m for 60 and 1h for 730.
  test.each([
    ["1m", 31],
    ["5m", 61],
    ["15m", 61],
    ["30m", 61],
    ["1h", 731],
  ] as const)("%s cannot draw %d days of a Yahoo symbol", (size, days) => {
    for (const symbol of ["AAPL", "ASML.AS", "BTC-USD"])
      expect(intervalIssue(size, days, symbol)).not.toBeNull();
  });

  test("usual pairings are offered", () => {
    expect(intervalIssue("5m", rangeDays("1D", now), "AAPL")).toBeNull();
    expect(intervalIssue("30m", rangeDays("5D", now), "AAPL")).toBeNull();
    expect(intervalIssue("1h", rangeDays("1M", now), "AAPL")).toBeNull();
    expect(intervalIssue("1d", rangeDays("1Y", now), "AAPL")).toBeNull();
    expect(intervalIssue("1wk", rangeDays("10Y", now), "AAPL")).toBeNull();
    expect(intervalIssue("1mo", rangeDays("MAX", now), "AAPL")).toBeNull();
  });
});

describe("automatic density", () => {
  test("one month of a stock is intraday, far more than 30 bars", () => {
    const size = autoInterval(rangeDays("1M", now), "AAPL");
    expect(isIntraday(size)).toBe(true);
    // About 21 sessions of 390 minutes.
    expect((21 * 390) / minutesOf(size)).toBeGreaterThan(100);
  });

  test("one month is intraday for every kind of symbol", () => {
    for (const symbol of symbols)
      expect(isIntraday(autoInterval(rangeDays("1M", now), symbol))).toBe(true);
  });

  test("one year of a stock is daily bars, about 250", () => {
    for (const symbol of ["AAPL", "ASML.AS", "7203.T", "SBER.ME"])
      expect(autoInterval(rangeDays("1Y", now), symbol)).toBe("1d");
  });

  test("one day is intraday", () => {
    for (const symbol of symbols)
      expect(isIntraday(autoInterval(rangeDays("1D", now), symbol))).toBe(true);
  });

  test("10m bars are chosen only for Moscow", () => {
    for (const { symbol, days } of everyRange)
      if (!symbol.endsWith(".ME"))
        expect(autoInterval(days, symbol)).not.toBe("10m");
  });

  test("a full history switches size only when very long or very short", () => {
    expect(refineAuto(520)).toBe("1wk");
    expect(refineAuto(10)).toBe("1d");
    expect(refineAuto(5_000)).toBe("1mo");
    expect(barSizes).toContain(refineAuto(0));
  });
});

describe("bar size read off a series", () => {
  const minute = 60;
  const day = 86_400;
  const monday = Date.parse("2026-03-02T14:30:00Z") / 1000;

  test("daily bars with weekend gaps are daily", () => {
    const times = Array.from({ length: 40 }, (_, index) => index)
      .filter((offset) => offset % 7 < 5)
      .map((offset) => monday + offset * day);
    expect(inferBarSize(times)).toBe("1d");
  });

  test.each(["1m", "5m", "15m", "30m", "1h"] as const)(
    "%s bars with overnight gaps keep their size",
    (size) => {
      const step = minutesOf(size) * minute;
      const times = [0, 1, 2].flatMap((session) =>
        Array.from(
          { length: Math.floor((390 * minute) / step) },
          (_, index) => monday + session * day + index * step,
        ),
      );
      expect(inferBarSize(times)).toBe(size);
    },
  );

  test("weekly and monthly bars are told apart", () => {
    expect(
      inferBarSize(
        Array.from({ length: 30 }, (_, index) => monday + index * 7 * day),
      ),
    ).toBe("1wk");
    expect(
      inferBarSize(
        Array.from(
          { length: 24 },
          (_, month) => Date.UTC(2024, month, 1) / 1000,
        ),
      ),
    ).toBe("1mo");
  });

  test("no bars or one bar still give a real size", () => {
    expect(barSizes).toContain(inferBarSize([]));
    expect(barSizes).toContain(inferBarSize([monday]));
  });
});
