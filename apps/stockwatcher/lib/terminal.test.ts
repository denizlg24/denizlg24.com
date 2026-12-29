import { describe, expect, test } from "bun:test";
import {
  parseCommand,
  parseTrade,
  suggestFunctions,
  universeMonitors,
} from "./terminal";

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

  test.each(["STWT", "STOCKTWITS", "TWITS", "twits"])(
    "%s alone opens the StockTwits monitor",
    (code) => {
      expect(parseCommand(code)).toEqual({ kind: "monitor", fn: "STWT" });
    },
  );

  test.each(["STWT", "STOCKTWITS", "TWITS", "twits"])(
    "%s after a ticker opens that security's StockTwits page",
    (code) => {
      expect(parseCommand(`AAPL ${code}`)).toEqual({
        kind: "security",
        ticker: "AAPL",
        fn: "STWT",
      });
    },
  );

  test.each(["STWT", "STOCKTWITS", "TWITS"])(
    "typing %s suggests STWT first",
    (typed) => {
      expect(suggestFunctions(typed)[0]?.code).toBe("STWT");
    },
  );

  test.each(["ETFS", "etfs"])("%s opens the ETF screener", (code) => {
    expect(parseCommand(code)).toEqual({ kind: "monitor", fn: "ETFS" });
  });

  test("ETF after a ticker still opens that fund's holdings", () => {
    expect(parseCommand("SPY ETF")).toEqual({
      kind: "security",
      ticker: "SPY",
      fn: "ETF",
    });
  });

  test("the ETF screener follows the universe", () => {
    expect(universeMonitors).toContain("ETFS");
  });
});
