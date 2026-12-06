import { describe, expect, test } from "bun:test";
import { parseCommand, parseTrade, suggestFunctions } from "./terminal";

describe("terminal commands", () => {
  test("parses trade tickets with and without a price", () => {
    expect(parseTrade("buy 100 aapl @ 180.5")).toEqual({
      side: "buy",
      quantity: 100,
      symbol: "AAPL",
      price: 180.5,
    });
    expect(parseTrade("SELL 1,200 ASML.AS")).toEqual({
      side: "sell",
      quantity: 1200,
      symbol: "ASML.AS",
      price: null,
    });
    expect(parseTrade("BUY")).toEqual({
      side: "buy",
      quantity: null,
      symbol: null,
      price: null,
    });
    expect(parseTrade("B")).toBeNull();
    expect(parseTrade("BUY AAPL DES")).toBeNull();
  });

  test("routes trades before tickers and functions", () => {
    expect(parseCommand("S 10 NVDA")).toEqual({
      kind: "trade",
      ticket: { side: "sell", quantity: 10, symbol: "NVDA", price: null },
    });
    expect(parseCommand("AAPL DES")).toEqual({
      kind: "security",
      ticker: "AAPL",
      fn: "DES",
    });
    expect(parseCommand("REBAL")).toEqual({
      kind: "portfolio",
      tab: "rebalance",
    });
  });

  test("finds functions by code, alias and label words", () => {
    expect(suggestFunctions("risk")[0]?.code).toBe("PRSK");
    expect(suggestFunctions("yield").map((item) => item.code)).toContain("GC");
    expect(suggestFunctions("buy")[0]?.code).toBe("BUY");
  });
});
