import { describe, expect, test } from "bun:test";
import {
  activeWeights,
  attribution,
  catalysts,
  concentration,
  exposures,
  type Holding,
  type HoldingProfile,
  harmonicPE,
  performance,
  rebalance,
} from "./portfolio-analytics";

const holding = (
  symbol: string,
  quantity: number,
  price: number,
  dayChange = 0,
): Holding => ({
  symbol,
  quantity,
  price,
  marketValue: quantity * price,
  dayChange,
});

const profile = (
  symbol: string,
  extra: Partial<HoldingProfile>,
): HoldingProfile => ({
  symbol,
  name: null,
  assetType: "Equity",
  sector: null,
  industry: null,
  country: null,
  marketCap: null,
  beta: null,
  forwardPE: null,
  dividendYield: null,
  exDividendDate: null,
  high52: null,
  low52: null,
  average50: null,
  average200: null,
  shortPercentOfFloat: null,
  nextEarnings: null,
  lastSurprise: null,
  ...extra,
});

const book = [holding("A", 10, 60), holding("B", 10, 30), holding("C", 1, 100)];

describe("portfolio analytics", () => {
  test("groups exposure by sector and classifies funds", () => {
    const profiles = new Map([
      ["A", profile("A", { sector: "Technology" })],
      ["B", profile("B", { sector: "Technology" })],
      ["C", profile("C", { assetType: "ETF" })],
    ]);
    const sectors = exposures(book, profiles, "sector");
    expect(sectors.map((item) => [item.key, item.weight])).toEqual([
      ["Technology", 90],
      ["Funds & ETFs", 10],
    ]);
  });

  test("measures concentration", () => {
    const result = concentration(book);
    expect(result.largest).toEqual({ symbol: "A", weight: 60 });
    expect(result.effective).toBeCloseTo(1 / (0.36 + 0.09 + 0.01), 6);
  });

  test("attributes the day in basis points of the prior value", () => {
    const result = attribution([
      holding("A", 10, 110, 100),
      holding("B", 10, 90, -100),
    ]);
    expect(result.rows.map((row) => Math.round(row.bps))).toEqual([500, -500]);
    expect(result.totalBps).toBe(0);
  });

  test("takes the harmonic forward P/E and skips negative multiples", () => {
    const profiles = new Map([
      ["A", profile("A", { forwardPE: 10 })],
      ["B", profile("B", { forwardPE: -4 })],
      ["C", profile("C", { forwardPE: 40 })],
    ]);
    expect(
      harmonicPE(
        [holding("A", 1, 100), holding("B", 1, 100), holding("C", 1, 100)],
        profiles,
      ),
    ).toBe(16);
  });

  test("lists earnings and ex-dividend dates inside the window", () => {
    const profiles = new Map([
      [
        "A",
        profile("A", {
          nextEarnings: { date: "2026-12-03", epsEstimate: 1.5 },
        }),
      ],
      [
        "B",
        profile("B", { exDividendDate: "2026-12-01", dividendYield: 0.02 }),
      ],
      [
        "C",
        profile("C", {
          nextEarnings: { date: "2027-03-01", epsEstimate: null },
        }),
      ],
    ]);
    const events = catalysts(book, profiles, "2026-11-29", 30);
    expect(events.map((item) => [item.symbol, item.kind])).toEqual([
      ["B", "ex-dividend"],
      ["A", "earnings"],
    ]);
  });

  test("rebalances to targets in whole shares without overspending", () => {
    const plan = rebalance(
      [holding("A", 10, 50), holding("B", 10, 50)],
      { A: 25, B: 50, C: 25 },
      new Map([["C", 30]]),
      0,
      true,
    );
    const bySymbol = new Map(plan.orders.map((order) => [order.symbol, order]));
    expect(bySymbol.get("A")?.delta).toBe(-5);
    expect(bySymbol.get("B")?.delta).toBe(0);
    expect(bySymbol.get("C")?.delta).toBe(8);
    expect(plan.cashLeft).toBeCloseTo(10, 6);
    expect(plan.cashLeft).toBeGreaterThanOrEqual(0);
  });

  test("holds untargeted positions and closes zero targets fully", () => {
    const plan = rebalance(
      [holding("A", 3, 33), holding("B", 7, 10)],
      { A: 0 },
      new Map(),
      0,
      true,
    );
    const bySymbol = new Map(plan.orders.map((order) => [order.symbol, order]));
    expect(bySymbol.get("A")?.delta).toBe(-3);
    expect(bySymbol.get("B")?.delta).toBe(0);
  });

  test("trims buys when rounded sells leave the plan short of cash", () => {
    const plan = rebalance(
      [
        holding("A", 100, 170),
        holding("B", 60, 360),
        holding("C", 70, 185),
        holding("D", 110, 104),
      ],
      { A: 25, B: 25, C: 25, D: 25 },
      new Map(),
      0,
      true,
    );
    expect(plan.cashLeft).toBeGreaterThanOrEqual(0);
    expect(plan.orders.every((order) => Number.isInteger(order.delta))).toBe(
      true,
    );
  });

  test("chains daily returns against a benchmark", () => {
    const result = performance(
      [
        { date: "2026-01-02", changePercent: null },
        { date: "2026-01-03", changePercent: 10 },
        { date: "2026-01-04", changePercent: -10 },
      ],
      [
        { date: "2026-01-02", close: 100 },
        { date: "2026-01-03", close: 105 },
        { date: "2026-01-04", close: 105 },
      ],
    );
    expect(result.bookReturn).toBeCloseTo(-1, 6);
    expect(result.benchReturn).toBeCloseTo(5, 6);
    expect(result.excess).toBeCloseTo(-6, 6);
    expect(result.maxDrawdown).toBeCloseTo(-10, 6);
    expect(result.hitRate).toBe(50);
  });

  test("compares sector weights with the benchmark over both sides", () => {
    const rows = activeWeights(
      [
        { key: "Technology", value: 60, weight: 60, symbols: ["A"] },
        { key: "Funds & ETFs", value: 40, weight: 40, symbols: ["B"] },
      ],
      { Technology: 30, Healthcare: 10, Energy: 60 },
    );
    expect(rows.map((row) => [row.sector, row.active])).toEqual([
      ["Energy", -60],
      ["Funds & ETFs", 40],
      ["Technology", 30],
      ["Healthcare", -10],
    ]);
  });

  test("skips orders inside the no-trade band but always exits zero targets", () => {
    const plan = rebalance(
      [holding("A", 100, 10), holding("B", 100, 10), holding("C", 1, 10)],
      { A: 50.3, B: 49.7, C: 0 },
      new Map(),
      0,
      true,
      1,
    );
    const bySymbol = new Map(plan.orders.map((order) => [order.symbol, order]));
    expect(bySymbol.get("A")?.delta).toBe(0);
    expect(bySymbol.get("B")?.delta).toBe(0);
    expect(bySymbol.get("C")?.delta).toBe(-1);
  });

  test("keeps the first measured day of the window", () => {
    const result = performance(
      [
        { date: "2026-01-05", changePercent: 10 },
        { date: "2026-01-06", changePercent: 10 },
      ],
      [
        { date: "2026-01-02", close: 100 },
        { date: "2026-01-05", close: 101 },
        { date: "2026-01-06", close: 102 },
      ],
    );
    expect(result.bookReturn).toBeCloseTo(21, 6);
    expect(result.benchReturn).toBeCloseTo(2, 6);
    expect(result.series[0]).toEqual({ date: "2026-01-02", book: 0, bench: 0 });
  });

  test("never pairs a book day with a multi-day benchmark move", () => {
    const result = performance(
      [
        { date: "d1", changePercent: null },
        { date: "d2", changePercent: 1 },
        { date: "d3", changePercent: 1 },
      ],
      [
        { date: "d1", close: 100 },
        { date: "d3", close: 110 },
      ],
    );
    expect(result.hitRate).toBeNull();
  });

  test("funds a withdrawal that rounding left short by selling more", () => {
    const plan = rebalance(
      [holding("A", 1, 100)],
      { A: 100 },
      new Map(),
      -10,
      true,
    );
    expect(plan.cashLeft).toBeGreaterThanOrEqual(0);
    expect(plan.orders[0]?.delta).toBe(-1);
    expect(plan.unfunded).toBe(false);
  });

  test("refuses a withdrawal larger than the book", () => {
    const plan = rebalance(
      [holding("A", 10, 100)],
      { A: 100 },
      new Map(),
      -2000,
      true,
    );
    expect(plan.unfunded).toBe(true);
    expect(plan.orders.every((order) => order.delta === 0)).toBe(true);
  });

  test("trims huge share counts in bulk", () => {
    const started = Date.now();
    const plan = rebalance(
      [holding("BIG", 1, 1_000_000)],
      { NEW: 100 },
      new Map([["NEW", 0.01]]),
      0,
      true,
    );
    expect(plan.cashLeft).toBeGreaterThanOrEqual(-1e-6);
    expect(Date.now() - started).toBeLessThan(200);
  });
});
