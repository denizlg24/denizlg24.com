import { describe, expect, test } from "bun:test";
import type { ChartPoint, Trade } from "./models";
import { buildPortfolioHistory } from "./portfolio-history";
import { parseDay } from "./portfolio-risk";

const dates = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"];

const bars = (closes: number[]): ChartPoint[] =>
  closes.map((close, index) => ({
    time: parseDay(dates[index]) * 86_400 + 9 * 3600,
    open: close,
    high: close,
    low: close,
    close,
    volume: null,
  }));

const trade = (overrides: Partial<Trade>): Trade => ({
  id: crypto.randomUUID(),
  bookId: "book",
  symbol: "AAA",
  side: "buy",
  quantity: 10,
  price: 100,
  fees: 0,
  currency: "USD",
  date: "2026-11-02",
  ...overrides,
});

const history = (
  trades: Trade[],
  closes: Record<string, number[]>,
  to = "2026-11-03",
  fx: Record<string, number[]> = {},
) =>
  buildPortfolioHistory({
    base: "USD",
    trades,
    prices: new Map(
      Object.entries(closes).map(([key, values]) => [key, bars(values)]),
    ),
    fx: new Map(Object.entries(fx).map(([key, values]) => [key, bars(values)])),
    from: parseDay("2026-11-03"),
    to: parseDay(to),
    focus: parseDay(to),
  });

const legSum = (result: ReturnType<typeof history>) =>
  (result.legs.long?.pnl ?? 0) + (result.legs.short?.pnl ?? 0);

describe("a book holding only a short", () => {
  const short = trade({ side: "short" });

  test("gains when the price falls 10%", () => {
    const result = history([short], { "AAA:USD": [100, 90] });
    expect(result.days[0].change).toBeCloseTo(100, 2);
    expect(result.period.pnl).toBeCloseTo(100, 2);
    // 100 gained on 1,000 gross
    expect(result.days[0].changePercent).toBeCloseTo(10, 2);
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(10, 2);
  });

  test("loses when the price rises 10%", () => {
    const result = history([short], { "AAA:USD": [100, 110] });
    expect(result.period.pnl).toBeCloseTo(-100, 2);
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(-10, 2);
  });

  test("chains each day on that day's gross exposure", () => {
    const result = history([short], { "AAA:USD": [100, 90, 99] }, "2026-11-04");
    expect(result.period.pnl).toBeCloseTo(100 - 90, 2);
    // 1.10 × 0.90 − 1
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(-1, 2);
  });

  test("reports the short as its only leg and a positive contributor", () => {
    const result = history([short], { "AAA:USD": [100, 90] });
    expect(result.legs.short?.pnl).toBeCloseTo(100, 2);
    expect(result.legs.short?.timeWeightedReturnPercent).toBeCloseTo(10, 2);
    expect(result.legs.long?.pnl ?? 0).toBeCloseTo(0, 2);
    expect(result.positions).toHaveLength(1);
    expect(result.positions[0].side).toBe("short");
    expect(result.positions[0].pnl).toBeCloseTo(100, 2);
    expect(result.positions[0].contributionPercent).toBeGreaterThan(0);
  });

  test("the focus day credits the short with its gain", () => {
    const result = history([short], { "AAA:USD": [100, 90] });
    expect(result.focus?.change).toBeCloseTo(100, 2);
    expect(result.focus?.changePercent).toBeCloseTo(10, 2);
    expect(result.focus?.positions[0].change).toBeCloseTo(100, 2);
  });

  test("a short opened inside the window counts from its fill", () => {
    const result = history(
      [trade({ side: "short", price: 95, date: "2026-11-04" })],
      { "AAA:USD": [100, 100, 90, 80] },
      "2026-11-05",
    );
    // 10 × (95 − 90) + 10 × (90 − 80)
    expect(result.period.pnl).toBeCloseTo(150, 2);
    expect(legSum(result)).toBeCloseTo(150, 2);
  });

  test("a cover ends the P&L at the cover price", () => {
    const result = history(
      [short, trade({ side: "cover", price: 85, date: "2026-11-04" })],
      { "AAA:USD": [100, 90, 88, 150] },
      "2026-11-05",
    );
    // 10 × (100 − 90) + 10 × (90 − 85), then flat while the price jumps
    expect(result.period.pnl).toBeCloseTo(150, 2);
  });

  test("a foreign short converts both sides of the day", () => {
    const result = history(
      [trade({ side: "short", currency: "EUR" })],
      { "AAA:EUR": [100, 90] },
      "2026-11-03",
      { EUR: [1.1, 1.2] },
    );
    // liability of 1,000 × 1.1 becomes 900 × 1.2
    expect(result.period.pnl).toBeCloseTo(1100 - 1080, 2);
  });
});

describe("long and short together", () => {
  const trades = [trade({}), trade({ symbol: "BBB", side: "short" })];

  test("offsetting legs are measured on gross exposure, not on zero net", () => {
    const result = history(trades, {
      "AAA:USD": [100, 110],
      "BBB:USD": [100, 95],
    });
    expect(result.period.pnl).toBeCloseTo(150, 2);
    // 150 on 1,000 long + 1,000 short
    expect(result.days[0].changePercent).toBeCloseTo(7.5, 2);
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(7.5, 2);
  });

  test("each leg reports its own P&L and return", () => {
    const { legs } = history(trades, {
      "AAA:USD": [100, 110],
      "BBB:USD": [100, 95],
    });
    expect(legs.long?.pnl).toBeCloseTo(100, 2);
    expect(legs.long?.timeWeightedReturnPercent).toBeCloseTo(10, 2);
    expect(legs.short?.pnl).toBeCloseTo(50, 2);
    expect(legs.short?.timeWeightedReturnPercent).toBeCloseTo(5, 2);
  });

  test("a hedged market move cancels out", () => {
    const result = history(trades, {
      "AAA:USD": [100, 120],
      "BBB:USD": [100, 120],
    });
    expect(result.period.pnl).toBeCloseTo(0, 2);
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(0, 2);
    expect(result.legs.long?.pnl).toBeCloseTo(200, 2);
    expect(result.legs.short?.pnl).toBeCloseTo(-200, 2);
  });

  test("one symbol long in one book and short in another keeps both legs", () => {
    const result = history(
      [
        trade({ bookId: "a" }),
        trade({ bookId: "b", side: "short", quantity: 4 }),
      ],
      { "AAA:USD": [100, 90] },
    );
    expect(result.legs.long?.pnl).toBeCloseTo(-100, 2);
    expect(result.legs.short?.pnl).toBeCloseTo(40, 2);
    expect(result.period.pnl).toBeCloseTo(-60, 2);
    // −60 on 1,400 gross
    expect(result.period.timeWeightedReturnPercent).toBeCloseTo(
      (-60 / 1400) * 100,
      1,
    );
  });

  test("legs and positions add up to the total over trades, fees and days", () => {
    const result = history(
      [
        ...trades,
        trade({
          symbol: "BBB",
          side: "cover",
          quantity: 4,
          price: 92,
          fees: 1,
          date: "2026-11-04",
        }),
        trade({
          symbol: "CCC",
          side: "short",
          quantity: 6,
          price: 50,
          fees: 2,
          date: "2026-11-04",
        }),
        trade({ side: "sell", quantity: 5, price: 108, date: "2026-11-05" }),
      ],
      {
        "AAA:USD": [100, 104, 103, 109],
        "BBB:USD": [100, 95, 91, 97],
        "CCC:USD": [52, 51, 48, 47],
      },
      "2026-11-05",
    );
    // AAA: 5 × (109 − 100) + 5 × (108 − 100) = 85
    // BBB: 6 × (100 − 97) + 4 × (100 − 92) − 1 = 49
    // CCC: 6 × (50 − 47) − 2 = 16
    expect(result.legs.long?.pnl).toBeCloseTo(85, 2);
    expect(result.legs.short?.pnl).toBeCloseTo(65, 2);
    expect(result.period.pnl).toBeCloseTo(150, 2);
    expect(legSum(result)).toBeCloseTo(result.period.pnl, 2);
    expect(result.positions.reduce((sum, p) => sum + p.pnl, 0)).toBeCloseTo(
      result.period.pnl,
      2,
    );
    expect(
      result.days.reduce((sum, day) => sum + (day.change ?? 0), 0),
    ).toBeCloseTo(result.period.pnl, 2);
  });
});

test("a long-only history has the long leg as its whole", () => {
  const result = history([trade({})], { "AAA:USD": [100, 110] });
  expect(result.period.pnl).toBeCloseTo(100, 2);
  expect(result.period.timeWeightedReturnPercent).toBeCloseTo(10, 2);
  expect(result.legs.long?.pnl).toBeCloseTo(100, 2);
  expect(result.legs.long?.timeWeightedReturnPercent).toBeCloseTo(10, 2);
  expect(result.legs.short?.pnl ?? 0).toBeCloseTo(0, 2);
});
