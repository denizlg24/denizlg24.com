import { describe, expect, test } from "bun:test";
import { resolveFxRates, unitFactor } from "./fx-rates";
import type { Quote } from "./models";
import { valuePosition } from "./portfolio";

const quote = (symbol: string, price: number, currency = "USD"): Quote => ({
  symbol,
  name: symbol,
  currency,
  exchange: "CCY",
  price,
  previous: price,
  change: 0,
  percent: 0,
  time: 1,
  open: null,
  high: null,
  low: null,
  yearHigh: null,
  yearLow: null,
  volume: null,
  cap: null,
});

describe("fx rates", () => {
  test("reads the precise direction when Yahoo rounds the small one", () => {
    const rates = resolveFxRates(
      [quote("JPYUSD=X", 0.0063), quote("USDJPY=X", 159.515, "JPY")],
      ["JPY"],
      "USD",
    );
    expect(rates.get("JPY")?.rate).toBeCloseTo(1 / 159.515, 10);
  });

  test("keeps the direct pair when it is the precise one", () => {
    const rates = resolveFxRates(
      [quote("EURUSD=X", 1.0939), quote("USDEUR=X", 0.9142, "EUR")],
      ["EUR"],
      "USD",
    );
    expect(rates.get("EUR")?.rate).toBe(1.0939);
  });

  test("converts pence to pounds and refuses different currencies", () => {
    expect(unitFactor("GBp", "GBP")).toBe(0.01);
    expect(unitFactor("GBP", "GBp")).toBe(100);
    expect(unitFactor("EUR", "USD")).toBeNull();
  });

  test("values a pound position from a pence quote", () => {
    const valued = valuePosition(
      {
        symbol: "VOD.L",
        currency: "GBP",
        quantity: 1000,
        cost: 700,
        realized: 0,
        fills: [
          {
            date: "2026-01-05",
            side: "buy",
            quantity: 1000,
            price: 0.7,
            fees: 0,
          },
        ],
      },
      {
        ...quote("VOD.L", 103.95, "GBp"),
        previous: 101.95,
        change: 2,
        session: "2026-12-02",
      },
    );
    expect(valued.marketValue).toBeCloseTo(1039.5, 6);
    expect(valued.dayChange).toBeCloseTo(20, 6);
  });
});
