import { describe, expect, test } from "bun:test";
import { type FundKind, type FundRow, fundKind, searchFunds } from "./funds";

describe("what a fund holds, from its name", () => {
  const names: Record<FundKind, string[]> = {
    leveraged: [
      "WisdomTree Brent Crude Oil 3x Daily Short",
      "Leverage Shares -3x Short Gold Miners ETP Securities",
      "Amundi MSCI USA Daily (2x) Leveraged UCITS ETF Acc",
      "Xtrackers S&P 500 2x Leveraged Daily Swap UCITS ETF 1C",
      "Xtrackers ShortDAX Daily Swap UCITS ETF 1C",
      "Xtrackers II Eurozone Government Bond Short Daily Swap UCITS ETF",
      "WisdomTree Bund 10Y 3x Daily Short",
      "WisdomTree S&P 500 VIX Short-Term Futures 2.25x Daily Leveraged",
      "21Shares Short Bitcoin ETP",
    ],
    bond: [
      "iShares Core € Corp Bond UCITS ETF",
      "iShares € Govt Bond 1-3yr UCITS ETF EUR (Dist)",
      "iShares $ Short Duration Corp Bond UCITS ETF USD (Dist)",
      "PIMCO US Short-Term High Yield Corporate Bond Index UCITS ETF",
      "iShares € Ultrashort Bond UCITS ETF EUR (Dist)",
      "Invesco US Treasury 7-10 Year UCITS ETF Dist",
    ],
    commodity: [
      "iShares Physical Silver ETC",
      "Invesco Physical Gold ETC",
      "WisdomTree Brent Crude Oil",
      "iShares Diversified Commodity Swap UCITS ETF USD (Acc)",
    ],
    crypto: ["WisdomTree Physical Bitcoin", "CoinShares Physical Ethereum"],
    equity: [
      "iShares Core S&P 500 UCITS ETF USD (Acc)",
      "Vanguard FTSE All-World High Dividend Yield UCITS ETF",
      "VanEck Gold Miners UCITS ETF",
      "Global X Silver Miners UCITS ETF USD Acc",
      "iShares STOXX Europe 600 Oil & Gas UCITS ETF (DE)",
      "Goldman Sachs ActiveBeta US Large Cap Equity UCITS ETF",
      "Invesco CoinShares Global Blockchain UCITS ETF Acc",
    ],
  };

  for (const [kind, examples] of Object.entries(names))
    test.each(examples)(`${kind}: %s`, (name) => {
      expect<string>(fundKind(name)).toBe(kind);
    });
});

describe("searching funds", () => {
  const fund = (
    symbol: string,
    name: string,
    otherListings: string[] = [],
  ): FundRow => ({
    symbol,
    name,
    exchange: "XETRA",
    currency: "EUR",
    rate: 1.1,
    price: 100,
    change: null,
    volume: null,
    averageVolume: null,
    dividendYield: null,
    expenseRatio: null,
    turnover: 1_000_000,
    performance: {
      "1W": null,
      "1M": null,
      "3M": null,
      "6M": null,
      YTD: null,
      "1Y": null,
    },
    listings: [symbol, ...otherListings].map((listing) => ({
      symbol: listing,
      exchange: "XETRA",
      currency: "EUR",
    })),
  });
  const rows = [
    fund("VWCE.DE", "Vanguard FTSE All-World UCITS ETF", ["VWRA.L"]),
    fund("SXR8.DE", "iShares Core S&P 500 UCITS ETF USD (Acc)", ["CSPX.L"]),
    fund("EUNL.DE", "iShares Core MSCI World UCITS ETF", ["SWDA.AS", "IWDA.L"]),
    fund("VUAA.DE", "Vanguard S&P 500 UCITS ETF"),
  ];
  const found = (query: string) =>
    searchFunds(rows, query).map((row) => row.symbol);

  test("a blank query gives every fund, in order", () => {
    expect(searchFunds(rows, "")).toEqual(rows);
    expect(searchFunds(rows, "   ")).toEqual(rows);
  });

  test("matches words of the name in any order and case", () => {
    expect(found("world core ISHARES")).toEqual(["EUNL.DE"]);
    expect(found("500 s&p")).toEqual(["SXR8.DE", "VUAA.DE"]);
  });

  test("needs every word", () => {
    expect(found("vanguard")).toEqual(["VWCE.DE", "VUAA.DE"]);
    expect(found("vanguard 500")).toEqual(["VUAA.DE"]);
    expect(found("vanguard msci")).toEqual([]);
  });

  test("ignores extra spaces between words", () => {
    expect(found("  vanguard   500 ")).toEqual(["VUAA.DE"]);
  });

  test("matches the start of any listing's ticker, in any case", () => {
    expect(found("VWCE")).toEqual(["VWCE.DE"]);
    expect(found("cspx")).toEqual(["SXR8.DE"]);
    expect(found("iwda.l")).toEqual(["EUNL.DE"]);
  });

  test("does not match the middle of a ticker", () => {
    expect(found("WCE")).toEqual([]);
    expect(found("SPX")).toEqual([]);
  });

  test("a name match and a ticker match come in the order of the rows", () => {
    const both = [
      fund("CORE.L", "Amundi Prime Global UCITS ETF"),
      fund("SXR8.DE", "iShares Core S&P 500 UCITS ETF"),
      fund("XXXX.DE", "Something Else"),
      fund("ZZZZ.DE", "Another Fund", ["CORE.PA"]),
    ];
    expect(searchFunds(both, "core").map((row) => row.symbol)).toEqual([
      "CORE.L",
      "SXR8.DE",
      "ZZZZ.DE",
    ]);
  });

  test("nothing matching, or nothing to search, gives nothing", () => {
    expect(found("zzz")).toEqual([]);
    expect(searchFunds([], "world")).toEqual([]);
    expect(searchFunds([], "")).toEqual([]);
  });
});
