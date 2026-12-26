import { describe, expect, test } from "bun:test";
import { type Metrics, screenFundamentals } from "./fundamentals";
import type { StockFundamentals } from "./universe";

const metrics: Metrics = {
  currency: "USD",
  asOf: "2026-09-30",
  basis: "TTM",
  revenue: 80_000_000_000,
  revenueGrowth: 11,
  revenueGrowthQuarter: 12,
  revenueCagr3y: 13,
  epsGrowth: -14,
  grossMargin: 45,
  operatingMargin: 26,
  operatingMarginChange: 1.7,
  netMargin: 18,
  fcf: 10_000_000_000,
  fcfMargin: 12.5,
  netIncome: 14_400_000_000,
  returnOnEquity: 41,
  returnOnAssets: 19,
  returnOnCapital: 22,
  researchToRevenue: 7,
  stockCompToRevenue: 3,
  netDebt: -5_000_000_000,
  debtToEquity: 0.6,
  currentRatio: 1.4,
  interestCoverage: 30,
  shareCountChange: -2.1,
  shareholderReturns: 9_000_000_000,
};

const copied = {
  revenueGrowth: 11,
  revenueCagr3y: 13,
  epsGrowth: -14,
  grossMargin: 45,
  operatingMargin: 26,
  netMargin: 18,
  fcfMargin: 12.5,
  returnOnEquity: 41,
  returnOnCapital: 22,
  debtToEquity: 0.6,
  currentRatio: 1.4,
  shareCountChange: -2.1,
};

const unknown: StockFundamentals = {
  revenueGrowth: null,
  revenueCagr3y: null,
  epsGrowth: null,
  grossMargin: null,
  operatingMargin: null,
  netMargin: null,
  fcfMargin: null,
  fcfYield: null,
  priceToSales: null,
  returnOnEquity: null,
  returnOnCapital: null,
  debtToEquity: null,
  currentRatio: null,
  shareCountChange: null,
};

const marketCap = 200_000_000_000;
const screen = (
  changes: Partial<Metrics> = {},
  cap: number | null = marketCap,
) => screenFundamentals({ ...metrics, ...changes }, { marketCap: cap });

describe("screenable ratios of a company", () => {
  test("copies twelve metrics and derives the two that need a market cap", () => {
    // 10B / 200B = 5%; 200B / 80B = 2.5 times.
    expect(screen()).toEqual({ ...copied, fcfYield: 5, priceToSales: 2.5 });
  });

  test("a company without metrics has all fourteen null", () => {
    expect(screenFundamentals(undefined, { marketCap })).toEqual(unknown);
  });

  test("a metric that is null stays null and leaves the rest alone", () => {
    expect(screen({ epsGrowth: null, debtToEquity: null })).toEqual({
      ...copied,
      epsGrowth: null,
      debtToEquity: null,
      fcfYield: 5,
      priceToSales: 2.5,
    });
  });

  test("a metric of 0 stays 0", () => {
    expect(screen({ shareCountChange: 0 }).shareCountChange).toBe(0);
  });
});

describe("ratios to market cap", () => {
  const withoutCapRatios = { ...copied, fcfYield: null, priceToSales: null };

  test("cash burned gives a negative yield", () => {
    // -4B / 200B = -2%.
    expect(screen({ fcf: -4_000_000_000 }).fcfYield).toBeCloseTo(-2, 10);
  });

  test("no free cash flow is a yield of 0, not unknown", () => {
    expect(screen({ fcf: 0 }).fcfYield).toBe(0);
  });

  for (const currency of ["EUR", "TWD", null])
    test(`a filer reporting in ${currency ?? "an unknown currency"} keeps only the copied metrics`, () => {
      expect(screen({ currency })).toEqual(withoutCapRatios);
    });

  for (const cap of [null, 0])
    test(`a market cap of ${cap} leaves only the copied metrics`, () => {
      expect(screen({}, cap)).toEqual(withoutCapRatios);
    });

  test("missing free cash flow only affects the yield", () => {
    expect(screen({ fcf: null })).toEqual({
      ...copied,
      fcfYield: null,
      priceToSales: 2.5,
    });
  });

  for (const revenue of [null, 0, -1_000_000])
    test(`revenue of ${revenue} only affects price to sales`, () => {
      expect(screen({ revenue })).toEqual({
        ...copied,
        fcfYield: 5,
        priceToSales: null,
      });
    });
});
