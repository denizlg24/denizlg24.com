import { describe, expect, test } from "bun:test";
import {
  type FundFilter,
  type FundMetric,
  fundFilterSchema,
} from "./fund-filter";
import {
  applyFunds,
  type FundKind,
  type FundRow,
  fundKind,
  searchFunds,
} from "./funds";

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

describe("what a US fund holds, from its name", () => {
  const names: Record<FundKind, string[]> = {
    leveraged: [
      "ProShares UltraPro QQQ",
      "ProShares UltraPro Short QQQ",
      "ProShares Short S&P500",
      "Direxion Daily Semiconductor Bear 3X Shares",
    ],
    crypto: ["iShares Bitcoin Trust ETF"],
    bond: [
      "iShares 20+ Year Treasury Bond ETF",
      "Vanguard Total Bond Market Index Fund",
      "iShares National Muni Bond ETF",
      "PIMCO Enhanced Short Maturity Active ETF",
      "JPMorgan Ultra-Short Income ETF",
    ],
    commodity: [
      "SPDR Gold Shares",
      "iShares Silver Trust",
      "United States Oil Fund LP",
    ],
    equity: [
      "Vanguard S&P 500 ETF",
      "VanEck Gold Miners ETF",
      "Schwab US Dividend Equity ETF",
      "Amplify Transformational Data Sharing ETF",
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

  describe("a list of tickers", () => {
    const us = [
      fund("SPY", "SPDR S&P 500 ETF Trust"),
      fund("SPYG", "SPDR Portfolio S&P 500 Growth ETF"),
      fund("QQQ", "Invesco QQQ Trust"),
      fund("QQQM", "Invesco NASDAQ 100 ETF"),
      fund("SPYL.DE", "SPDR S&P 500 UCITS ETF", ["SPYL.L", "SPY5.L"]),
    ];
    const listed = (query: string) =>
      searchFunds(us, query)
        .map((row) => row.symbol)
        .toSorted();

    test("matches whole tickers in any case, never the start of one", () => {
      expect(listed("SPY, qqq")).toEqual(["QQQ", "SPY"]);
    });

    test("reads the same with or without spaces, in any order", () => {
      expect(listed("qqq,spy")).toEqual(["QQQ", "SPY"]);
      expect(listed("  QQQ ,   SPY  ")).toEqual(["QQQ", "SPY"]);
    });

    test("matches any listing, and gives its fund once", () => {
      expect(listed("spy5.l, QQQM")).toEqual(["QQQM", "SPYL.DE"]);
      expect(listed("SPYL.DE, SPYL.L, SPY5.L")).toEqual(["SPYL.DE"]);
    });

    test("one ticker and a comma is still exact", () => {
      expect(listed("SPY,")).toEqual(["SPY"]);
      expect(listed("SPY")).toEqual(["SPY", "SPYG", "SPYL.DE"]);
    });

    test("does not match names", () => {
      expect(listed("Invesco, SPDR")).toEqual([]);
      expect(listed("Invesco, SPY")).toEqual(["SPY"]);
    });

    test("skips tickers no fund has", () => {
      expect(listed("SPY, ZZZZ")).toEqual(["SPY"]);
      expect(listed("YYYY, ZZZZ")).toEqual([]);
    });
  });
});

describe("filtering funds", () => {
  const NOW = Date.UTC(2026, 11, 29, 12);
  const noPerformance: FundRow["performance"] = {
    "1W": null,
    "1M": null,
    "3M": null,
    "6M": null,
    YTD: null,
    "1Y": null,
  };
  /** Every figure unknown but the ones given; amounts convert at 1. */
  const etf = (symbol: string, figures: Partial<FundRow> = {}): FundRow => ({
    symbol,
    name: "Vanguard S&P 500 ETF",
    exchange: "NYSE Arca",
    currency: "USD",
    rate: 1,
    price: null,
    change: null,
    volume: null,
    averageVolume: null,
    dividendYield: null,
    expenseRatio: null,
    turnover: 1_000_000,
    performance: noPerformance,
    listings: [
      {
        symbol,
        exchange: figures.exchange ?? "NYSE Arca",
        currency: figures.currency ?? "USD",
      },
    ],
    ...figures,
  });
  const filterOf = (criteria: Partial<FundFilter>): FundFilter => ({
    ...fundFilterSchema.parse({}),
    ...criteria,
  });
  const kept = (rows: FundRow[], criteria: Partial<FundFilter>) =>
    applyFunds(rows, filterOf(criteria), NOW).map((row) => row.symbol);

  test("no criteria keep every fund, in order, one without figures too", () => {
    const rows = [etf("Z"), etf("A", { price: 1, assets: null }), etf("M")];
    expect(applyFunds(rows, filterOf({}), NOW)).toEqual(rows);
  });

  test("no funds give no funds", () => {
    expect(kept([], {})).toEqual([]);
    expect(kept([], { price: { min: 1, max: null } })).toEqual([]);
  });

  describe("bounds", () => {
    const over = (window: keyof FundRow["performance"]) => (value: number) => ({
      performance: { ...noPerformance, [window]: value },
    });
    /** Percent above a base of 4: exact in binary for multiples of 25. */
    const above =
      (base: "high52" | "low52" | "average50" | "average200") =>
      (value: number) => ({ [base]: 4, price: 4 + value / 25 });
    const figure: Record<
      Exclude<FundMetric, "age" | "turnover">,
      (value: number) => Partial<FundRow>
    > = {
      dividendYield: (value) => ({ dividendYield: value }),
      averageVolume: (value) => ({ averageVolume: value }),
      price: (value) => ({ price: value }),
      volume: (value) => ({ volume: value }),
      relativeVolume: (value) => ({ volume: value * 100, averageVolume: 100 }),
      change: (value) => ({ change: value }),
      week: over("1W"),
      month: over("1M"),
      quarter: over("3M"),
      half: over("6M"),
      ytd: over("YTD"),
      year: over("1Y"),
      fromHigh: above("high52"),
      fromLow: above("low52"),
      fromAverage50: above("average50"),
      fromAverage200: above("average200"),
      assets: (value) => ({ assets: value }),
      expenseRatio: (value) => ({ expenseRatio: value }),
      dividendGrowth: (value) => ({ dividendGrowth: value }),
      dividendGrowth3Y: (value) => ({ dividendGrowth3Y: value }),
      return3Y: (value) => ({ return3Y: value }),
      return5Y: (value) => ({ return5Y: value }),
      flow3M: (value) => ({ flow3M: value }),
      flow1Y: (value) => ({ flow1Y: value }),
    };

    for (const [key, at] of Object.entries(figure)) {
      const rows = [
        etf("P100", at(100)),
        etf("P25", at(25)),
        etf("NONE"),
        etf("P75", at(75)),
        etf("P50", at(50)),
      ];

      test(`${key}: a minimum is inclusive and drops an unknown figure`, () => {
        expect(kept(rows, { [key]: { min: 50, max: null } })).toEqual([
          "P100",
          "P75",
          "P50",
        ]);
      });

      test(`${key}: a maximum is inclusive and drops an unknown figure`, () => {
        expect(kept(rows, { [key]: { min: null, max: 75 } })).toEqual([
          "P25",
          "P75",
          "P50",
        ]);
      });

      test(`${key}: both bounds combine`, () => {
        expect(kept(rows, { [key]: { min: 50, max: 75 } })).toEqual([
          "P75",
          "P50",
        ]);
        expect(kept(rows, { [key]: { min: 75, max: 75 } })).toEqual(["P75"]);
      });
    }

    test("turnover is compared in USD as it is, whatever the fund's rate", () => {
      const rows = [
        etf("UNDER", { turnover: 999_999, rate: 2 }),
        etf("AT", { turnover: 1_000_000, rate: 0.5 }),
        etf("OVER", { turnover: 2_000_000 }),
      ];
      expect(kept(rows, { turnover: { min: 1_000_000, max: null } })).toEqual([
        "AT",
        "OVER",
      ]);
      expect(kept(rows, { turnover: { min: null, max: 1_000_000 } })).toEqual([
        "UNDER",
        "AT",
      ]);
    });

    test("assets are compared in USD as they are, whatever the fund's rate", () => {
      const rows = [
        etf("SMALL", { assets: 6e8, rate: 2 }),
        etf("LARGE", { assets: 1e9, rate: 0.5 }),
      ];
      expect(kept(rows, { assets: { min: 1e9, max: null } })).toEqual([
        "LARGE",
      ]);
    });

    test("a bound of 0 still filters", () => {
      const rows = [
        etf("DOWN", { change: -0.01 }),
        etf("FLAT", { change: 0 }),
        etf("UP", { change: 0.01 }),
        etf("NONE"),
      ];
      expect(kept(rows, { change: { min: 0, max: null } })).toEqual([
        "FLAT",
        "UP",
      ]);
      expect(kept(rows, { change: { min: null, max: 0 } })).toEqual([
        "DOWN",
        "FLAT",
      ]);
    });

    test("a figure that is null is as missing as one that is absent", () => {
      const absent = etf("ABSENT", { price: 90 });
      const empty = etf("NULL", {
        price: 90,
        assets: null,
        high52: null,
        low52: null,
        average50: null,
        average200: null,
        listed: null,
        dividendGrowth: null,
        dividendGrowth3Y: null,
        return3Y: null,
        return5Y: null,
        flow3M: null,
        flow1Y: null,
      });
      const wide = { min: -1e12, max: 1e12 };
      for (const key of [
        "assets",
        "fromHigh",
        "fromLow",
        "fromAverage50",
        "fromAverage200",
        "age",
        "dividendGrowth",
        "dividendGrowth3Y",
        "return3Y",
        "return5Y",
        "flow3M",
        "flow1Y",
      ] satisfies FundMetric[])
        expect([key, kept([absent, empty], { [key]: wide })]).toEqual([
          key,
          [],
        ]);
    });

    test("a missing figure only matters to its own bound", () => {
      expect(
        kept([etf("NEW", { price: 20 })], { price: { min: 10, max: null } }),
      ).toEqual(["NEW"]);
    });

    test("a price is converted to USD before it is compared", () => {
      const rows = [
        // 40, 50, 100 and 102 USD
        etf("LOW", { price: 20, rate: 2 }),
        etf("MIN", { price: 25, rate: 2 }),
        etf("MAX", { price: 800, rate: 0.125 }),
        etf("HIGH", { price: 51, rate: 2 }),
      ];
      expect(kept(rows, { price: { min: 50, max: 100 } })).toEqual([
        "MIN",
        "MAX",
      ]);
    });

    test("relative volume is unknown without a usual volume", () => {
      const rows = [
        etf("ZERO", { volume: 500, averageVolume: 0 }),
        etf("IDLE", { volume: 0, averageVolume: 0 }),
        etf("NULL", { volume: 500 }),
        etf("UNTRADED", { averageVolume: 100 }),
        etf("QUIET", { volume: 0, averageVolume: 100 }),
        etf("BUSY", { volume: 500, averageVolume: 100 }),
      ];
      expect(kept(rows, { relativeVolume: { min: 0, max: null } })).toEqual([
        "QUIET",
        "BUSY",
      ]);
    });

    test("a price of 90 under a high of 100 is 10% below it", () => {
      const rows = [etf("A", { price: 90, high52: 100 })];
      expect(kept(rows, { fromHigh: { min: -10.01, max: -9.99 } })).toEqual([
        "A",
      ]);
      expect(kept(rows, { fromHigh: { min: -9.99, max: null } })).toEqual([]);
      expect(kept(rows, { fromHigh: { min: null, max: -10.01 } })).toEqual([]);
    });

    test("exactly 10% below the high meets a bound of -10 either way", () => {
      const rows = [etf("A", { price: 90, high52: 100 })];
      expect(kept(rows, { fromHigh: { min: -10, max: null } })).toEqual(["A"]);
      expect(kept(rows, { fromHigh: { min: null, max: -10 } })).toEqual(["A"]);
    });

    test("distances compare prices of one currency, so the rate is not used", () => {
      const row = etf("EU", {
        rate: 2,
        price: 3,
        high52: 4,
        low52: 2,
        average50: 4,
        average200: 2,
      });
      expect(
        kept([row], {
          fromHigh: { min: -25, max: -25 },
          fromLow: { min: 50, max: 50 },
          fromAverage50: { min: -25, max: -25 },
          fromAverage200: { min: 50, max: 50 },
        }),
      ).toEqual(["EU"]);
    });

    test("each distance reads its own base", () => {
      const row = etf("A", {
        price: 10,
        high52: 20,
        low52: 5,
        average50: 8,
        average200: 16,
      });
      expect(
        kept([row], {
          fromHigh: { min: -50, max: -50 },
          fromLow: { min: 100, max: 100 },
          fromAverage50: { min: 25, max: 25 },
          fromAverage200: { min: -37.5, max: -37.5 },
        }),
      ).toEqual(["A"]);
    });

    test("a distance is unknown without a price", () => {
      expect(
        kept([etf("A", { high52: 100 })], {
          fromHigh: { min: -100, max: null },
        }),
      ).toEqual([]);
    });

    test("age is the years since listing", () => {
      const rows = [
        etf("OLD", { listed: "1993-01-22" }),
        etf("TWO", { listed: "2024-06-29" }),
        etf("NEW", { listed: "2026-06-29" }),
        etf("UNKNOWN"),
      ];
      expect(kept(rows, { age: { min: 2, max: null } })).toEqual([
        "OLD",
        "TWO",
      ]);
      expect(kept(rows, { age: { min: null, max: 3 } })).toEqual([
        "TWO",
        "NEW",
      ]);
      expect(kept(rows, { age: { min: null, max: 1 } })).toEqual(["NEW"]);
      expect(kept(rows, { age: { min: 33, max: 34 } })).toEqual(["OLD"]);
      expect(kept(rows, { age: { min: 34, max: null } })).toEqual([]);
    });

    test("age moves with the time given", () => {
      const rows = [etf("A", { listed: "2020-01-01" })];
      const old = filterOf({ age: { min: 5, max: null } });
      expect(applyFunds(rows, old, Date.UTC(2024, 0, 1))).toEqual([]);
      expect(applyFunds(rows, old, Date.UTC(2026, 0, 1))).toEqual(rows);
    });
  });

  describe("lists", () => {
    test("kinds go by the name, and any listed kind matches", () => {
      const rows = [
        etf("SHY", { name: "iShares 20+ Year Treasury Bond ETF" }),
        etf("VOO", { name: "Vanguard S&P 500 ETF" }),
        etf("GLD", { name: "SPDR Gold Shares" }),
        etf("IBIT", { name: "iShares Bitcoin Trust ETF" }),
        etf("TQQQ", { name: "ProShares UltraPro QQQ" }),
      ];
      expect(kept(rows, { kinds: ["bond"] })).toEqual(["SHY"]);
      expect(kept(rows, { kinds: ["equity"] })).toEqual(["VOO"]);
      expect(kept(rows, { kinds: ["leveraged", "commodity"] })).toEqual([
        "GLD",
        "TQQQ",
      ]);
      expect(kept(rows, { kinds: ["crypto"] })).toEqual(["IBIT"]);
    });

    test("an exchange matches any listing of the fund", () => {
      const listing = (symbol: string, exchange: string) => ({
        symbol,
        exchange,
        currency: "EUR",
      });
      const rows = [
        etf("VWCE.DE", {
          exchange: "XETRA",
          listings: [listing("VWCE.DE", "XETRA"), listing("VWRA.L", "London")],
        }),
        etf("SWDA.AS", {
          exchange: "Amsterdam",
          listings: [listing("SWDA.AS", "Amsterdam")],
        }),
        etf("SPY"),
      ];
      expect(kept(rows, { exchanges: ["London"] })).toEqual(["VWCE.DE"]);
      expect(kept(rows, { exchanges: ["XETRA"] })).toEqual(["VWCE.DE"]);
      expect(kept(rows, { exchanges: ["NYSE Arca", "Amsterdam"] })).toEqual([
        "SWDA.AS",
        "SPY",
      ]);
      expect(kept(rows, { exchanges: ["Milan"] })).toEqual([]);
    });

    test.each([
      ["categories", "category"],
      ["families", "family"],
    ] as const)(
      "%s keep any listed one and never a fund without",
      (key, of) => {
        const rows = [
          etf("A", { [of]: "Alpha" }),
          etf("B", { [of]: "Beta" }),
          etf("C", { [of]: "Gamma" }),
          etf("NULL", { [of]: null }),
          etf("ABSENT"),
        ];
        expect(kept(rows, { [key]: ["Alpha"] })).toEqual(["A"]);
        expect(kept(rows, { [key]: ["Gamma", "Alpha"] })).toEqual(["A", "C"]);
        expect(kept(rows, { [key]: ["Delta"] })).toEqual([]);
      },
    );
  });

  describe("what a fund does with its income", () => {
    const rows = [
      etf("DIST", { income: "distributing" }),
      etf("ACC", { income: "accumulating" }),
      etf("NULL", { income: null }),
      etf("ABSENT"),
      etf("DIST2", { income: "distributing" }),
    ];

    test("keeps the funds that treat it as asked", () => {
      expect(kept(rows, { income: ["distributing"] })).toEqual([
        "DIST",
        "DIST2",
      ]);
      expect(kept(rows, { income: ["accumulating"] })).toEqual(["ACC"]);
    });

    test("asking for both still drops a fund it is unknown for", () => {
      expect(kept(rows, { income: ["accumulating", "distributing"] })).toEqual([
        "DIST",
        "ACC",
        "DIST2",
      ]);
    });

    test("an empty list keeps the unknown ones", () => {
      expect(kept(rows, { income: [] })).toEqual([
        "DIST",
        "ACC",
        "NULL",
        "ABSENT",
        "DIST2",
      ]);
    });
  });

  describe("whether a fund has options", () => {
    const rows = [
      etf("YES", { optionable: true }),
      etf("NO", { optionable: false }),
      etf("NULL", { optionable: null }),
      etf("ABSENT"),
    ];

    test("listed keeps the funds that have them", () => {
      expect(kept(rows, { options: ["listed"] })).toEqual(["YES"]);
    });

    test("none keeps the funds known to have none, not the unknown", () => {
      expect(kept(rows, { options: ["none"] })).toEqual(["NO"]);
    });

    test("both keep every fund it is known for", () => {
      expect(kept(rows, { options: ["none", "listed"] })).toEqual([
        "YES",
        "NO",
      ]);
    });

    test("an empty list keeps the unknown ones", () => {
      expect(kept(rows, { options: [] })).toEqual([
        "YES",
        "NO",
        "NULL",
        "ABSENT",
      ]);
    });
  });

  test("a growing payer with options and inflows meets every criterion at once", () => {
    const payer: Partial<FundRow> = {
      income: "distributing",
      optionable: true,
      dividendGrowth3Y: 11,
      return5Y: 60,
      flow1Y: 0,
    };
    const rows = [
      etf("ALL", payer),
      etf("REINVESTS", { ...payer, income: "accumulating" }),
      etf("NOOPTIONS", { ...payer, optionable: false }),
      etf("SLOW", { ...payer, dividendGrowth3Y: 9.9 }),
      etf("YOUNG", { ...payer, return5Y: null }),
      etf("OUTFLOW", { ...payer, flow1Y: -0.1 }),
    ];
    expect(
      kept(rows, {
        income: ["distributing"],
        options: ["listed"],
        dividendGrowth3Y: { min: 10, max: null },
        return5Y: { min: 50, max: null },
        flow1Y: { min: 0, max: null },
      }),
    ).toEqual(["ALL"]);
  });

  describe("a cheap, large bond screen", () => {
    const bond = {
      name: "Vanguard Total Bond Market Index Fund",
      family: "Vanguard",
      category: "Intermediate Core Bond",
      expenseRatio: 0.03,
      assets: 1e11,
      listed: "2007-04-03",
      price: 73,
    };
    const rows = [
      etf("EDGE", { ...bond, expenseRatio: 0.2, assets: 1e9 }),
      etf("DEAR", { ...bond, expenseRatio: 0.21 }),
      etf("BND", bond),
      etf("SMALL", { ...bond, assets: 999_999_999 }),
      etf("OTHER", { ...bond, family: "iShares" }),
      etf("SHARES", { ...bond, name: "Vanguard S&P 500 ETF" }),
      etf("YOUNG", { ...bond, listed: "2025-12-01" }),
      etf("UNPRICED", { ...bond, expenseRatio: null }),
    ];
    const criteria: Partial<FundFilter> = {
      kinds: ["bond"],
      families: ["Vanguard"],
      expenseRatio: { min: null, max: 0.2 },
      assets: { min: 1e9, max: null },
      age: { min: 3, max: null },
    };

    test("keeps only the funds that meet every criterion, in order", () => {
      expect(kept(rows, criteria)).toEqual(["EDGE", "BND"]);
    });

    test("changes nothing when applied again", () => {
      const once = applyFunds(rows, filterOf(criteria), NOW);
      expect(applyFunds(once, filterOf(criteria), NOW)).toEqual(once);
    });

    test("leaves the rows and the filter untouched", () => {
      const filter = filterOf(criteria);
      const before = structuredClone({ rows, filter });
      applyFunds(rows, filter, NOW);
      expect({ rows, filter }).toEqual(before);
    });
  });
});
