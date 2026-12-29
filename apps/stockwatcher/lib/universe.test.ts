import { describe, expect, test } from "bun:test";
import {
  anyFund,
  type FundFilter,
  type FundMetric,
  fundChoices,
} from "./fund-filter";
import {
  activeUniverseOf,
  applyUniverse,
  clearCriterion,
  defaultUniverseFilter,
  defaultUniverseName,
  describeFilter,
  describeFunds,
  europeSectorFunds,
  type FilterMetric,
  type FundamentalKey,
  fundamentalKeys,
  isEuropean,
  performanceOf,
  relativeVolume,
  type SavedUniverse,
  type StockFundamentals,
  type StockRow,
  sectorFunds,
  stockRowSchema,
  summarize,
  turnoverOf,
  type UniverseFilter,
  universeFilterSchema,
  usdPrice,
  withoutSideListings,
} from "./universe";

const noPerformance: StockRow["performance"] = {
  "1W": null,
  "1M": null,
  "3M": null,
  "6M": null,
  YTD: null,
  "1Y": null,
};

const stock = (symbol: string, figures: Partial<StockRow> = {}): StockRow => ({
  symbol,
  name: `${symbol} Inc.`,
  exchange: "NASDAQ",
  sector: null,
  industry: null,
  price: null,
  change: null,
  volume: null,
  averageVolume: null,
  averageVolume10d: null,
  marketCap: null,
  trailingPE: null,
  forwardPE: null,
  priceToBook: null,
  dividendYield: null,
  high52: null,
  low52: null,
  average50: null,
  average200: null,
  earnings: null,
  performance: noPerformance,
  ...figures,
});

/** Rates are powers of two, so amounts in USD are exact. */
const european = (symbol: string, figures: Partial<StockRow> = {}): StockRow =>
  stock(symbol, {
    exchange: "Amsterdam",
    currency: "EUR",
    rate: 2,
    ...figures,
  });

const noFundamentals: StockFundamentals = {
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

const filed = (
  symbol: string,
  ratios: Partial<StockFundamentals> = {},
  figures: Partial<StockRow> = {},
): StockRow =>
  stock(symbol, {
    ...figures,
    fundamentals: { ...noFundamentals, ...ratios },
  });

const filterOf = (criteria: Partial<UniverseFilter> = {}): UniverseFilter => ({
  ...universeFilterSchema.parse({}),
  ...criteria,
});

const kept = (rows: StockRow[], criteria: Partial<UniverseFilter>) =>
  applyUniverse(rows, filterOf(criteria)).map((row) => row.symbol);

const open = { min: null, max: null };

describe("stock row schema", () => {
  test("accepts a row whose every nullable figure is missing", () => {
    const row = stock("BARE");
    expect(stockRowSchema.parse(row)).toEqual(row);
  });

  test("rejects a row without a symbol", () => {
    const { symbol: _symbol, ...rest } = stock("GONE");
    expect(stockRowSchema.safeParse(rest).success).toBe(false);
  });
});

describe("universe filter defaults", () => {
  test("an empty filter parses to US stocks, null bounds and empty lists", () => {
    expect(universeFilterSchema.parse({})).toEqual({
      region: "us",
      funds: true,
      marketCap: open,
      price: open,
      averageVolume: open,
      relativeVolume: open,
      change: open,
      trailingPE: open,
      forwardPE: open,
      priceToBook: open,
      dividendYield: open,
      revenueGrowth: open,
      revenueCagr3y: open,
      epsGrowth: open,
      grossMargin: open,
      operatingMargin: open,
      netMargin: open,
      fcfMargin: open,
      fcfYield: open,
      priceToSales: open,
      returnOnEquity: open,
      returnOnCapital: open,
      debtToEquity: open,
      currentRatio: open,
      shareCountChange: open,
      sectors: [],
      industries: [],
      exchanges: [],
      include: [],
      exclude: [],
      etf: {
        kinds: [],
        exchanges: [],
        categories: [],
        families: [],
        income: [],
        options: [],
        dividendYield: open,
        averageVolume: open,
        turnover: open,
        price: open,
        volume: open,
        relativeVolume: open,
        age: open,
        change: open,
        week: open,
        month: open,
        quarter: open,
        half: open,
        ytd: open,
        year: open,
        fromHigh: open,
        fromLow: open,
        fromAverage50: open,
        fromAverage200: open,
        assets: open,
        expenseRatio: open,
        dividendGrowth: open,
        dividendGrowth3Y: open,
        return3Y: open,
        return5Y: open,
        flow3M: open,
        flow1Y: open,
      },
    });
  });

  test("a filter saved before the ratios existed parses with them open", () => {
    const saved = {
      marketCap: { min: 2_000_000_000, max: null },
      price: { min: 5, max: 500 },
      averageVolume: open,
      relativeVolume: open,
      change: open,
      trailingPE: { min: null, max: 30 },
      forwardPE: open,
      priceToBook: open,
      dividendYield: open,
      sectors: ["Technology"],
      industries: [],
      exchanges: ["NASDAQ"],
      include: ["PICK"],
      exclude: ["BANNED"],
    };
    expect(universeFilterSchema.parse(saved)).toEqual({
      ...universeFilterSchema.parse({}),
      ...saved,
    });
  });

  test("a filter saved before regions existed parses to US stocks", () => {
    const { region: _region, ...saved } = filterOf({ sectors: ["Energy"] });
    expect(universeFilterSchema.parse(saved)).toEqual({
      ...saved,
      region: "us",
    });
  });

  test("a filter saved before the ETF switch existed keeps ETFs", () => {
    const { funds: _funds, ...saved } = filterOf({ sectors: ["Energy"] });
    expect(universeFilterSchema.parse(saved)).toEqual({
      ...saved,
      funds: true,
    });
  });

  test("a filter saved before the ETF criteria existed parses without any", () => {
    const { etf: _etf, ...saved } = filterOf({ sectors: ["Energy"] });
    expect(universeFilterSchema.parse(saved)).toEqual({
      ...saved,
      etf: anyFund,
    });
  });

  test("saved ETF criteria are kept, and missing ones stay open", () => {
    expect(
      universeFilterSchema.parse({
        etf: { kinds: ["bond"], expenseRatio: { max: 0.2 } },
      }).etf,
    ).toEqual({
      ...anyFund,
      kinds: ["bond"],
      expenseRatio: { min: null, max: 0.2 },
    });
  });

  test("a filter saved without ETFs stays without them", () => {
    expect(universeFilterSchema.parse({ funds: false }).funds).toBe(false);
  });

  test("each region parses to itself and an unknown one is refused", () => {
    for (const region of ["us", "europe", "all"] as const)
      expect(universeFilterSchema.parse({ region }).region).toBe(region);
    expect(universeFilterSchema.safeParse({ region: "asia" }).success).toBe(
      false,
    );
  });

  test("a half-given range leaves the other bound open", () => {
    expect(universeFilterSchema.parse({ price: { min: 5 } }).price).toEqual({
      min: 5,
      max: null,
    });
  });

  test("an empty filter keeps every row, including one with no figures", () => {
    const rows = [
      stock("BARE"),
      stock("FULL", { marketCap: 1, price: 0, change: -99 }),
    ];
    expect(applyUniverse(rows, universeFilterSchema.parse({}))).toEqual(rows);
  });

  test("the default universe only adds both regions and a $2B market cap floor", () => {
    expect(defaultUniverseFilter).toEqual({
      ...universeFilterSchema.parse({}),
      region: "all",
      marketCap: { min: 2_000_000_000, max: null },
    });
  });

  test("the default universe keeps exactly $2B and drops less or unknown", () => {
    const rows = [
      stock("AT", { marketCap: 2_000_000_000 }),
      stock("UNDER", { marketCap: 1_999_999_999 }),
      stock("OVER", { marketCap: 3_000_000_000_000 }),
      stock("UNKNOWN"),
      european("EDGE.PA", { name: "Edge", marketCap: 2_000_000_000 }),
      // Caps are in USD already: at its rate of 2 this one would pass.
      european("THIN.PA", { name: "Thin", marketCap: 1_999_999_999 }),
      european("LARGE.PA", { name: "Large", marketCap: 300_000_000_000 }),
      european("BLANK.PA", { name: "Blank" }),
    ];
    expect(
      applyUniverse(rows, defaultUniverseFilter).map((row) => row.symbol),
    ).toEqual(["AT", "OVER", "EDGE.PA", "LARGE.PA"]);
  });
});

describe("relative volume", () => {
  test("divides today's volume by the 3-month average, not the 10-day one", () => {
    expect(
      relativeVolume(
        stock("A", { volume: 300, averageVolume: 200, averageVolume10d: 100 }),
      ),
    ).toBeCloseTo(1.5, 10);
  });

  test("is 0, not unknown, when nothing traded", () => {
    expect(relativeVolume(stock("A", { volume: 0, averageVolume: 200 }))).toBe(
      0,
    );
  });

  test("is null without today's volume", () => {
    expect(relativeVolume(stock("A", { averageVolume: 200 }))).toBeNull();
  });

  test("is null without a 3-month average, even with a 10-day one", () => {
    expect(
      relativeVolume(stock("A", { volume: 300, averageVolume10d: 100 })),
    ).toBeNull();
  });

  test("is null when the average is 0", () => {
    expect(
      relativeVolume(stock("A", { volume: 300, averageVolume: 0 })),
    ).toBeNull();
    expect(
      relativeVolume(stock("A", { volume: 0, averageVolume: 0 })),
    ).toBeNull();
  });
});

describe("performance of a row", () => {
  const row = stock("A", {
    change: 1.5,
    performance: {
      "1W": 2,
      "1M": -3,
      "3M": 4,
      "6M": -5,
      YTD: 6,
      "1Y": 0,
    },
  });

  test("1D is the day change", () => {
    expect(performanceOf(row, "1D")).toBe(1.5);
  });

  test("every other window is its own performance figure", () => {
    expect(performanceOf(row, "1W")).toBe(2);
    expect(performanceOf(row, "1M")).toBe(-3);
    expect(performanceOf(row, "3M")).toBe(4);
    expect(performanceOf(row, "6M")).toBe(-5);
    expect(performanceOf(row, "YTD")).toBe(6);
    expect(performanceOf(row, "1Y")).toBe(0);
  });

  test("a missing figure is null", () => {
    expect(performanceOf(stock("B"), "1D")).toBeNull();
    expect(performanceOf(stock("B", { change: 1 }), "1W")).toBeNull();
  });
});

describe("filter bounds", () => {
  const ratio = (key: FundamentalKey) => (symbol: string, value: number) =>
    filed(symbol, { [key]: value });
  const withFigure: Record<
    FilterMetric,
    (symbol: string, value: number) => StockRow
  > = {
    marketCap: (symbol, value) => stock(symbol, { marketCap: value }),
    price: (symbol, value) => stock(symbol, { price: value }),
    averageVolume: (symbol, value) => stock(symbol, { averageVolume: value }),
    relativeVolume: (symbol, value) =>
      stock(symbol, { volume: value * 100, averageVolume: 100 }),
    change: (symbol, value) => stock(symbol, { change: value }),
    trailingPE: (symbol, value) => stock(symbol, { trailingPE: value }),
    forwardPE: (symbol, value) => stock(symbol, { forwardPE: value }),
    priceToBook: (symbol, value) => stock(symbol, { priceToBook: value }),
    dividendYield: (symbol, value) => stock(symbol, { dividendYield: value }),
    revenueGrowth: ratio("revenueGrowth"),
    revenueCagr3y: ratio("revenueCagr3y"),
    epsGrowth: ratio("epsGrowth"),
    grossMargin: ratio("grossMargin"),
    operatingMargin: ratio("operatingMargin"),
    netMargin: ratio("netMargin"),
    fcfMargin: ratio("fcfMargin"),
    fcfYield: ratio("fcfYield"),
    priceToSales: ratio("priceToSales"),
    returnOnEquity: ratio("returnOnEquity"),
    returnOnCapital: ratio("returnOnCapital"),
    debtToEquity: ratio("debtToEquity"),
    currentRatio: ratio("currentRatio"),
    shareCountChange: ratio("shareCountChange"),
  };
  const metrics: FilterMetric[] = [
    "marketCap",
    "price",
    "averageVolume",
    "relativeVolume",
    "change",
    "trailingPE",
    "forwardPE",
    "priceToBook",
    "dividendYield",
    ...fundamentalKeys,
  ];

  for (const metric of metrics) {
    const at = withFigure[metric];
    const rows = [
      at("ONE", 1),
      at("TWO", 2),
      at("THREE", 3),
      at("FOUR", 4),
      stock("NONE"),
    ];

    test(`${metric}: the minimum is inclusive and drops an unknown figure`, () => {
      expect(kept(rows, { [metric]: { min: 2, max: null } })).toEqual([
        "TWO",
        "THREE",
        "FOUR",
      ]);
    });

    test(`${metric}: the maximum is inclusive and drops an unknown figure`, () => {
      expect(kept(rows, { [metric]: { min: null, max: 3 } })).toEqual([
        "ONE",
        "TWO",
        "THREE",
      ]);
    });

    test(`${metric}: minimum and maximum combine`, () => {
      expect(kept(rows, { [metric]: { min: 2, max: 3 } })).toEqual([
        "TWO",
        "THREE",
      ]);
    });
  }

  test("a bound of 0 still filters", () => {
    const rows = [
      stock("DOWN", { change: -0.01 }),
      stock("FLAT", { change: 0 }),
      stock("UP", { change: 0.01 }),
      stock("NONE"),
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

  test("equal bounds keep only that value", () => {
    const rows = [
      stock("A", { price: 9.99 }),
      stock("B", { price: 10 }),
      stock("C", { price: 10.01 }),
    ];
    expect(kept(rows, { price: { min: 10, max: 10 } })).toEqual(["B"]);
  });

  test("an unknown figure passes when only other figures are bounded", () => {
    const rows = [stock("NOPE", { price: 20, trailingPE: null })];
    expect(kept(rows, { price: { min: 10, max: null } })).toEqual(["NOPE"]);
  });

  test("a relative volume bound drops a row whose average is 0", () => {
    const rows = [
      stock("ZERO", { volume: 500, averageVolume: 0 }),
      stock("BUSY", { volume: 500, averageVolume: 100 }),
    ];
    expect(kept(rows, { relativeVolume: { min: 1, max: null } })).toEqual([
      "BUSY",
    ]);
  });

  test("every criterion must hold", () => {
    const rows = [
      stock("BOTH", { price: 20, change: 2 }),
      stock("PRICE", { price: 20, change: -2 }),
      stock("CHANGE", { price: 5, change: 2 }),
      stock("NEITHER", { price: 5, change: -2 }),
    ];
    expect(
      kept(rows, {
        price: { min: 10, max: null },
        change: { min: 1, max: null },
      }),
    ).toEqual(["BOTH"]);
  });
});

describe("bounds on ratios from filings", () => {
  test("the ratios are the fourteen of the spec", () => {
    expect([...fundamentalKeys].sort()).toEqual([
      "currentRatio",
      "debtToEquity",
      "epsGrowth",
      "fcfMargin",
      "fcfYield",
      "grossMargin",
      "netMargin",
      "operatingMargin",
      "priceToSales",
      "returnOnCapital",
      "returnOnEquity",
      "revenueCagr3y",
      "revenueGrowth",
      "shareCountChange",
    ]);
  });

  for (const key of fundamentalKeys) {
    test(`${key}: a null ratio is left out even when every other ratio is known`, () => {
      const known: StockFundamentals = {
        revenueGrowth: 2,
        revenueCagr3y: 2,
        epsGrowth: 2,
        grossMargin: 2,
        operatingMargin: 2,
        netMargin: 2,
        fcfMargin: 2,
        fcfYield: 2,
        priceToSales: 2,
        returnOnEquity: 2,
        returnOnCapital: 2,
        debtToEquity: 2,
        currentRatio: 2,
        shareCountChange: 2,
      };
      const rows = [
        filed("KNOWN", known),
        filed("MISSING", { ...known, [key]: null }),
        stock("UNFILED"),
      ];
      expect(kept(rows, { [key]: { min: 1, max: 3 } })).toEqual(["KNOWN"]);
    });
  }

  test("a maximum of 0 keeps negatives and 0, not unknown ratios", () => {
    const rows = [
      filed("BUYBACK", { shareCountChange: -2.5 }),
      filed("FLAT", { shareCountChange: 0 }),
      filed("DILUTED", { shareCountChange: 0.1 }),
      filed("NULL"),
      stock("UNFILED"),
    ];
    expect(kept(rows, { shareCountChange: { min: null, max: 0 } })).toEqual([
      "BUYBACK",
      "FLAT",
    ]);
  });

  test("a row without ratios is unaffected by bounds on other figures", () => {
    const rows = [
      stock("UNFILED", { price: 20 }),
      filed("NULL", {}, { price: 20 }),
      filed("CHEAP", { grossMargin: 90 }, { price: 5 }),
    ];
    expect(kept(rows, { price: { min: 10, max: null } })).toEqual([
      "UNFILED",
      "NULL",
    ]);
  });

  test("include keeps a row that fails, lacks or never filed a ratio", () => {
    const rows = [
      filed("RICH", { operatingMargin: 60 }),
      filed("POOR", { operatingMargin: 10 }),
      filed("NULL"),
      stock("UNFILED"),
      filed("OTHER", { operatingMargin: 10 }),
    ];
    expect(
      kept(rows, {
        operatingMargin: { min: 50, max: null },
        include: ["POOR", "NULL", "UNFILED"],
      }),
    ).toEqual(["RICH", "POOR", "NULL", "UNFILED"]);
  });

  test("exclude removes a row that meets a ratio bound, even when included", () => {
    const rows = [
      filed("RICH", { operatingMargin: 60 }),
      filed("BANNED", { operatingMargin: 70 }),
    ];
    expect(
      kept(rows, {
        operatingMargin: { min: 50, max: null },
        include: ["BANNED"],
        exclude: ["BANNED"],
      }),
    ).toEqual(["RICH"]);
  });

  test("a quality screen combines ratios with quotes and lists", () => {
    const good = {
      revenueGrowth: 15,
      operatingMargin: 30,
      debtToEquity: 0.4,
      priceToSales: 8,
    };
    const tech = { sector: "Technology", marketCap: 5e9 };
    const rows = [
      filed("PASS", good, tech),
      filed("EDGE", { ...good, revenueGrowth: 10, debtToEquity: 1 }, tech),
      filed("SLOW", { ...good, revenueGrowth: 9.9 }, tech),
      filed("LEVERED", { ...good, debtToEquity: 1.01 }, tech),
      filed("DEAR", { ...good, priceToSales: 12.5 }, tech),
      filed("SMALL", good, { ...tech, marketCap: 1e9 }),
      filed("OIL", good, { ...tech, sector: "Energy" }),
      stock("UNFILED", tech),
    ];
    expect(
      kept(rows, {
        marketCap: { min: 2e9, max: null },
        revenueGrowth: { min: 10, max: null },
        operatingMargin: { min: 20, max: null },
        debtToEquity: { min: null, max: 1 },
        priceToSales: { min: null, max: 12 },
        sectors: ["Technology"],
      }),
    ).toEqual(["PASS", "EDGE"]);
  });
});

describe("describing a filter", () => {
  test("no criteria give no phrases", () => {
    expect(describeFilter(filterOf())).toEqual([]);
  });

  test("leaving ETFs out is a phrase, keeping them is not", () => {
    expect(describeFilter(filterOf({ funds: false }))).toEqual([
      { key: "funds", text: "No ETFs" },
    ]);
    expect(describeFilter(filterOf({ funds: true }))).toEqual([]);
  });

  test("clearing the ETF phrase brings ETFs back and leaves the rest", () => {
    const filter = filterOf({ funds: false, sectors: ["Energy"] });
    expect(clearCriterion(filter, "funds")).toEqual({ ...filter, funds: true });
  });

  test("a minimum operating margin reads as a percentage", () => {
    expect(
      describeFilter(filterOf({ operatingMargin: { min: 50, max: null } })),
    ).toEqual([{ key: "operatingMargin", text: "Operating margin ≥ 50%" }]);
  });

  const ratios: FundamentalKey[] = [
    "priceToSales",
    "debtToEquity",
    "currentRatio",
  ];
  for (const key of fundamentalKeys) {
    const isRatio = ratios.includes(key);
    test(`${key}: one phrase with its bound, ${isRatio ? "without" : "with"} a percent sign`, () => {
      const parts = describeFilter(filterOf({ [key]: { min: 3, max: null } }));
      expect(parts.map((part) => part.key)).toEqual([key]);
      expect(parts[0]?.text).toEndWith(isRatio ? "≥ 3" : "≥ 3%");
    });
  }

  test("several criteria give one phrase each, a two-sided range included", () => {
    const parts = describeFilter(
      filterOf({
        price: { min: 5, max: null },
        operatingMargin: { min: 10, max: 40 },
        debtToEquity: { min: null, max: 1 },
        sectors: ["Technology"],
      }),
    );
    expect(parts.map((part) => part.key).sort()).toEqual([
      "debtToEquity",
      "operatingMargin",
      "price",
      "sectors",
    ]);
  });
});

describe("filter lists", () => {
  const rows = [
    stock("CHIP", {
      sector: "Technology",
      industry: "Semiconductors",
      exchange: "NASDAQ",
    }),
    stock("SOFT", {
      sector: "Technology",
      industry: "Software",
      exchange: "NYSE",
    }),
    stock("BANK", {
      sector: "Financial Services",
      industry: "Banks",
      exchange: "NYSE",
    }),
    stock("BLANK", { exchange: "AMEX" }),
  ];

  test("a sector list keeps its sectors and never a row without one", () => {
    expect(kept(rows, { sectors: ["Technology"] })).toEqual(["CHIP", "SOFT"]);
    expect(
      kept(rows, { sectors: ["Technology", "Financial Services"] }),
    ).toEqual(["CHIP", "SOFT", "BANK"]);
  });

  test("an industry list keeps its industries and never a row without one", () => {
    expect(kept(rows, { industries: ["Banks", "Software"] })).toEqual([
      "SOFT",
      "BANK",
    ]);
  });

  test("an exchange list keeps its exchanges", () => {
    expect(kept(rows, { exchanges: ["AMEX", "NASDAQ"] })).toEqual([
      "CHIP",
      "BLANK",
    ]);
  });

  test("lists combine with each other", () => {
    expect(
      kept(rows, { sectors: ["Technology"], exchanges: ["NYSE"] }),
    ).toEqual(["SOFT"]);
  });

  test("a list nobody matches keeps nothing", () => {
    expect(kept(rows, { sectors: ["Utilities"] })).toEqual([]);
  });
});

describe("include and exclude", () => {
  const rows = [
    stock("A", { marketCap: 100, sector: "Energy" }),
    stock("B", { marketCap: 1, sector: "Utilities" }),
    stock("C", { marketCap: 300, sector: "Energy" }),
    stock("D"),
  ];
  const strict: Partial<UniverseFilter> = {
    marketCap: { min: 50, max: null },
    sectors: ["Energy"],
  };

  test("include keeps a symbol that fails the bounds and the lists", () => {
    expect(kept(rows, { ...strict, include: ["B"] })).toEqual(["A", "B", "C"]);
  });

  test("include keeps a symbol whose figures are unknown", () => {
    expect(kept(rows, { ...strict, include: ["D"] })).toEqual(["A", "C", "D"]);
  });

  test("include alone does not drop everything else", () => {
    expect(kept(rows, { include: ["B"] })).toEqual(["A", "B", "C", "D"]);
  });

  test("exclude removes a symbol that meets every criterion", () => {
    expect(kept(rows, { ...strict, exclude: ["A"] })).toEqual(["C"]);
  });

  test("exclude wins over include", () => {
    expect(kept(rows, { ...strict, include: ["B"], exclude: ["B"] })).toEqual([
      "A",
      "C",
    ]);
  });

  test("including a symbol that is not in the rows adds nothing", () => {
    expect(kept(rows, { ...strict, include: ["ZZZ"] })).toEqual(["A", "C"]);
  });
});

describe("applying a universe", () => {
  const rows = [
    stock("ZED", {
      sector: "Technology",
      marketCap: 5e9,
      price: 50,
      volume: 3e6,
      averageVolume: 1e6,
    }),
    stock("SMALL", {
      sector: "Technology",
      marketCap: 4e8,
      price: 50,
      volume: 3e6,
      averageVolume: 1e6,
    }),
    stock("QUIET", {
      sector: "Technology",
      marketCap: 9e9,
      price: 50,
      volume: 1e6,
      averageVolume: 1e6,
    }),
    stock("PICK", { marketCap: 1e8 }),
    stock("BANNED", {
      sector: "Technology",
      marketCap: 8e9,
      price: 50,
      volume: 9e6,
      averageVolume: 1e6,
    }),
    stock("OIL", {
      sector: "Energy",
      marketCap: 8e9,
      price: 50,
      volume: 9e6,
      averageVolume: 1e6,
    }),
    stock("ABLE", {
      sector: "Technology",
      marketCap: 2e9,
      price: 10,
      volume: 2e6,
      averageVolume: 1e6,
    }),
  ];
  const filter = filterOf({
    marketCap: { min: 2e9, max: null },
    price: { min: 10, max: 100 },
    relativeVolume: { min: 2, max: null },
    sectors: ["Technology"],
    include: ["PICK"],
    exclude: ["BANNED"],
  });

  test("combines bounds, lists and overrides, in the order of the rows", () => {
    expect(applyUniverse(rows, filter).map((row) => row.symbol)).toEqual([
      "ZED",
      "PICK",
      "ABLE",
    ]);
  });

  test("applying the same filter again changes nothing", () => {
    const once = applyUniverse(rows, filter);
    expect(applyUniverse(once, filter)).toEqual(once);
  });

  test("leaves the rows and the filter untouched", () => {
    const rowsBefore = structuredClone(rows);
    const filterBefore = structuredClone(filter);
    applyUniverse(rows, filter);
    expect(rows).toEqual(rowsBefore);
    expect(filter).toEqual(filterBefore);
  });

  test("no rows give no rows", () => {
    expect(applyUniverse([], filter)).toEqual([]);
  });
});

describe("group totals", () => {
  const rows = [
    stock("OIL", {
      sector: "Energy",
      industry: "Oil & Gas",
      marketCap: 100,
      volume: 10,
      change: -1,
    }),
    stock("CHIP", {
      sector: "Technology",
      industry: "Semiconductors",
      marketCap: 200,
      volume: 20,
      change: 2,
    }),
    stock("SOFT", {
      sector: "Technology",
      industry: "Software",
      marketCap: 50,
      volume: 5,
      change: 0,
    }),
    stock("FAB", {
      sector: "Technology",
      industry: "Semiconductors",
      marketCap: 30,
      volume: 3,
      change: -4,
    }),
    stock("NEW", { sector: "Technology" }),
    stock("BLANK", { marketCap: 9999, volume: 9999, change: 9 }),
  ];

  test("groups by sector, largest total market cap first", () => {
    expect(
      summarize(rows, "sector").map(({ name, count, marketCap, volume }) => ({
        name,
        count,
        marketCap,
        volume,
      })),
    ).toEqual([
      { name: "Technology", count: 4, marketCap: 280, volume: 28 },
      { name: "Energy", count: 1, marketCap: 100, volume: 10 },
    ]);
  });

  test("groups by industry, leaving out rows without one", () => {
    expect(
      summarize(rows, "industry").map(({ name, count, marketCap }) => ({
        name,
        count,
        marketCap,
      })),
    ).toEqual([
      { name: "Semiconductors", count: 2, marketCap: 230 },
      { name: "Oil & Gas", count: 1, marketCap: 100 },
      { name: "Software", count: 1, marketCap: 50 },
    ]);
  });

  test("a flat or unknown change is neither an advance nor a decline", () => {
    expect(
      summarize(rows, "sector").map(({ name, advancers, decliners }) => ({
        name,
        advancers,
        decliners,
      })),
    ).toEqual([
      { name: "Technology", advancers: 1, decliners: 1 },
      { name: "Energy", advancers: 0, decliners: 1 },
    ]);
  });

  test("the order of the rows does not matter", () => {
    expect(summarize([...rows].reverse(), "sector")).toEqual(
      summarize(rows, "sector"),
    );
  });

  test("no rows, or none with a group, give no groups", () => {
    expect(summarize([], "sector")).toEqual([]);
    expect(summarize([stock("BLANK")], "industry")).toEqual([]);
  });
});

describe("group returns", () => {
  const energy = (
    symbol: string,
    marketCap: number | null,
    change: number | null,
    performance: Partial<StockRow["performance"]> = {},
  ) =>
    stock(symbol, {
      sector: "Energy",
      marketCap,
      change,
      performance: { ...noPerformance, ...performance },
    });
  const returns = (rows: StockRow[]) =>
    summarize(rows, "sector")[0]?.performance;

  test("weights by market cap at the start of the window", () => {
    // Both started at 100: 200 -> 300 in total.
    const group = returns([
      energy("A", 200, 100, { "1Y": 100 }),
      energy("B", 100, 0, { "1Y": 0 }),
    ]);
    expect(group?.["1D"]).toBeCloseTo(50, 8);
    expect(group?.["1Y"]).toBeCloseTo(50, 8);
  });

  test("weights gains and losses together", () => {
    // Starts: 300 / 1.5 = 200, 100 / 0.8 = 125, 90. Total 415 -> 490.
    const group = returns([
      energy("A", 300, null, { "3M": 50 }),
      energy("B", 100, null, { "3M": -20 }),
      energy("C", 90, null, { "3M": 0 }),
    ]);
    expect(group?.["3M"]).toBeCloseTo((490 / 415 - 1) * 100, 8);
  });

  test("a group of one has that stock's return in every window", () => {
    const group = returns([
      energy("A", 70, 1, {
        "1W": 2,
        "1M": -3,
        "3M": 4,
        "6M": -5,
        YTD: 6,
        "1Y": 250,
      }),
    ]);
    expect(group?.["1D"]).toBeCloseTo(1, 8);
    expect(group?.["1W"]).toBeCloseTo(2, 8);
    expect(group?.["1M"]).toBeCloseTo(-3, 8);
    expect(group?.["3M"]).toBeCloseTo(4, 8);
    expect(group?.["6M"]).toBeCloseTo(-5, 8);
    expect(group?.YTD).toBeCloseTo(6, 8);
    expect(group?.["1Y"]).toBeCloseTo(250, 8);
  });

  test("a stock without a return is left out of that window only", () => {
    const group = returns([
      energy("A", 200, 100, { "1M": 10 }),
      energy("B", 100, 0),
    ]);
    expect(group?.["1M"]).toBeCloseTo(10, 8);
    expect(group?.["1D"]).toBeCloseTo(50, 8);
  });

  test("a stock without a market cap is left out", () => {
    const group = returns([energy("A", 200, 10), energy("B", null, -50)]);
    expect(group?.["1D"]).toBeCloseTo(10, 8);
  });

  test("a window nobody has a return for is null", () => {
    const group = returns([energy("A", 200, 1), energy("B", 100, 2)]);
    expect(group).toMatchObject({
      "1W": null,
      "1M": null,
      "3M": null,
      "6M": null,
      YTD: null,
      "1Y": null,
    });
  });

  test("returns without any market cap are null", () => {
    expect(returns([energy("A", null, 5)])?.["1D"]).toBeNull();
  });

  test("a group that did not move is 0, not null", () => {
    expect(returns([energy("A", 200, 0)])?.["1D"]).toBeCloseTo(0, 8);
  });
});

describe("group relative volume", () => {
  const groupVolume = (rows: StockRow[]) =>
    summarize(
      rows.map((row) => ({ ...row, sector: "Energy" })),
      "sector",
    )[0]?.relativeVolume;

  test("compares dollars traded, not shares", () => {
    // Today 10*200 + 100*50 = 7000; usually 10*100 + 100*100 = 11000.
    expect(
      groupVolume([
        stock("CHEAP", { price: 10, volume: 200, averageVolume: 100 }),
        stock("DEAR", { price: 100, volume: 50, averageVolume: 100 }),
      ]),
    ).toBeCloseTo(7000 / 11000, 10);
  });

  test("a group of one has that stock's relative volume", () => {
    expect(
      groupVolume([
        stock("A", {
          price: 37,
          volume: 300,
          averageVolume: 200,
          averageVolume10d: 50,
        }),
      ]),
    ).toBeCloseTo(1.5, 10);
  });

  test("is null when the group's volume, average or price is unknown", () => {
    expect(
      groupVolume([stock("A", { price: 10, averageVolume: 100 })]),
    ).toBeNull();
    expect(groupVolume([stock("A", { price: 10, volume: 100 })])).toBeNull();
    expect(
      groupVolume([stock("A", { volume: 100, averageVolume: 100 })]),
    ).toBeNull();
  });

  test("is null when nothing usually trades", () => {
    expect(
      groupVolume([stock("A", { price: 10, volume: 100, averageVolume: 0 })]),
    ).toBeNull();
  });
});

describe("amounts in USD", () => {
  test("a row with a currency is European, one without is not", () => {
    expect(isEuropean(european("ASML.AS"))).toBe(true);
    expect(isEuropean(stock("AAPL"))).toBe(false);
  });

  test("the row schema keeps currency and rate, and adds neither", () => {
    const abroad = european("ASML.AS");
    expect(stockRowSchema.parse(abroad)).toEqual(abroad);
    const parsed = stockRowSchema.parse(stock("AAPL"));
    expect(parsed).not.toHaveProperty("currency");
    expect(parsed).not.toHaveProperty("rate");
  });

  test("a European price is converted at its rate", () => {
    // 700 EUR x 1.1
    expect(
      usdPrice(european("ASML.AS", { price: 700, rate: 1.1 })),
    ).toBeCloseTo(770, 8);
  });

  test("a US price is already in USD", () => {
    expect(usdPrice(stock("AAPL", { price: 231.5 }))).toBe(231.5);
  });

  test("a missing price stays null in either region", () => {
    expect(usdPrice(stock("AAPL"))).toBeNull();
    expect(usdPrice(european("ASML.AS"))).toBeNull();
  });

  test("the price bound compares USD, both ends inclusive", () => {
    const rows = [
      // 40, 50, 100 and 102 USD
      european("LOW.AS", { price: 20 }),
      european("MIN.AS", { price: 25 }),
      european("MAX.AS", { price: 50 }),
      european("HIGH.AS", { price: 51 }),
      // 400 SEK is 50 USD, 1000 SEK is 125
      european("MIN.ST", { price: 400, currency: "SEK", rate: 0.125 }),
      european("HIGH.ST", { price: 1000, currency: "SEK", rate: 0.125 }),
      european("NONE.AS"),
      stock("HOME", { price: 60 }),
    ];
    expect(kept(rows, { region: "all", price: { min: 50, max: 100 } })).toEqual(
      ["MIN.AS", "MAX.AS", "MIN.ST", "HOME"],
    );
  });

  test("market cap is in USD already and is not converted again", () => {
    const rows = [
      european("UNDER.AS", { marketCap: 1.5e9 }),
      european("AT.ST", { marketCap: 2e9, currency: "SEK", rate: 0.125 }),
    ];
    expect(
      kept(rows, { region: "europe", marketCap: { min: 2e9, max: null } }),
    ).toEqual(["AT.ST"]);
  });

  test("turnover is in USD", () => {
    const traded = { price: 50, volume: 1000, averageVolume: 1000 };
    expect(turnoverOf(stock("AAPL", traded))).toBe(50_000);
    expect(turnoverOf(european("ASML.AS", traded))).toBe(100_000);
  });

  test("turnover is null without a price", () => {
    const traded = { volume: 1000, averageVolume: 1000 };
    expect(turnoverOf(stock("AAPL", traded))).toBeNull();
    expect(turnoverOf(european("ASML.AS", traded))).toBeNull();
  });

  test("group relative volume weighs shares by their USD price", () => {
    // Today 200 x 20 + 50 x 100 = 9000 USD; usually 2000 + 10000 = 12000.
    const [group] = summarize(
      [
        european("A.AS", {
          sector: "Energy",
          price: 10,
          volume: 200,
          averageVolume: 100,
        }),
        stock("B", {
          sector: "Energy",
          price: 100,
          volume: 50,
          averageVolume: 100,
        }),
      ],
      "sector",
    );
    expect(group?.relativeVolume).toBeCloseTo(0.75, 10);
  });

  test("group market cap adds USD caps as they are", () => {
    const [group] = summarize(
      [
        european("A.AS", { sector: "Energy", marketCap: 300 }),
        stock("B", { sector: "Energy", marketCap: 200 }),
      ],
      "sector",
    );
    expect(group?.marketCap).toBe(500);
  });
});

describe("region", () => {
  const rows = [
    stock("AAPL", { name: "Apple Inc.", marketCap: 3e12 }),
    european("MC.PA", { name: "LVMH", marketCap: 3e11 }),
    stock("XOM", { name: "Exxon Mobil", marketCap: 5e11 }),
    european("VOLV-B.ST", { name: "AB Volvo", marketCap: 6e10 }),
  ];

  test("each region keeps only its rows, in order", () => {
    expect(kept(rows, { region: "us" })).toEqual(["AAPL", "XOM"]);
    expect(kept(rows, { region: "europe" })).toEqual(["MC.PA", "VOLV-B.ST"]);
    expect(kept(rows, { region: "all" })).toEqual([
      "AAPL",
      "MC.PA",
      "XOM",
      "VOLV-B.ST",
    ]);
  });

  test("the default universe has US and European stocks", () => {
    expect(
      applyUniverse(rows, defaultUniverseFilter).map((row) => row.symbol),
    ).toEqual(["AAPL", "MC.PA", "XOM", "VOLV-B.ST"]);
  });

  test("a filter without a region has no European stocks", () => {
    expect(
      applyUniverse(rows, universeFilterSchema.parse({})).map(
        (row) => row.symbol,
      ),
    ).toEqual(["AAPL", "XOM"]);
  });

  test("include wins over the region and the criteria", () => {
    const marketCap = { min: 1e12, max: null };
    expect(kept(rows, { marketCap, include: ["VOLV-B.ST"] })).toEqual([
      "AAPL",
      "VOLV-B.ST",
    ]);
    expect(
      kept(rows, { region: "europe", marketCap, include: ["XOM"] }),
    ).toEqual(["XOM"]);
  });

  test("exclude wins over the region and include", () => {
    expect(
      kept(rows, {
        region: "europe",
        include: ["XOM", "MC.PA"],
        exclude: ["XOM", "MC.PA"],
      }),
    ).toEqual(["VOLV-B.ST"]);
  });
});

describe("the universe in use", () => {
  const saved: SavedUniverse = {
    id: "energy",
    name: "Energy",
    filter: filterOf({ sectors: ["Energy"] }),
  };

  test("the default is named after its regions and floor", () => {
    expect(defaultUniverseName).toBe("US & Europe over $2B");
  });

  test.each([
    ["nothing is saved", [], null],
    ["none of the saved ones is active", [saved], null],
    ["the active one is no longer saved", [saved], "deleted"],
  ] satisfies [string, SavedUniverse[], string | null][])(
    "is the default when %s",
    (_, universes, activeUniverse) => {
      const active = activeUniverseOf({ universes, activeUniverse });
      expect(active.name).toBe("US & Europe over $2B");
      expect(active.filter).toEqual({
        ...universeFilterSchema.parse({}),
        region: "all",
        marketCap: { min: 2_000_000_000, max: null },
      });
    },
  );

  test("is the saved one the workspace points at, still on US stocks", () => {
    const active = activeUniverseOf({
      universes: [{ ...saved, id: "other", name: "Other" }, saved],
      activeUniverse: "energy",
    });
    expect(active).toEqual(saved);
    expect(active.filter.region).toBe("us");
  });
});

describe("a company listed in both regions", () => {
  const pair = (
    home: string,
    abroad: string,
    caps: [us: number, europe: number] = [3.1e11, 3e11],
  ) => [
    stock("US", { name: home, marketCap: caps[0] }),
    european("EU.AS", { name: abroad, marketCap: caps[1] }),
  ];

  test("counts once, at its European listing, whichever row comes first", () => {
    const rows = pair("ASML Holding N.V.", "ASML Holding N.V.");
    expect(kept(rows, { region: "all" })).toEqual(["EU.AS"]);
    expect(kept(rows.toReversed(), { region: "all" })).toEqual(["EU.AS"]);
  });

  test("shows the listing of the region when only one is asked for", () => {
    const rows = pair("ASML Holding N.V.", "ASML Holding N.V.");
    expect(kept(rows, { region: "us" })).toEqual(["US"]);
    expect(kept(rows, { region: "europe" })).toEqual(["EU.AS"]);
  });

  test.each([
    ["N.V. and NV", "ASML Holding N.V.", "ASML Holding NV"],
    ["SE and S.A.", "TotalEnergies SE", "TotalEnergies S.A."],
    ["plc and none", "Shell plc", "Shell"],
    ["AG and Inc.", "UBS Group Inc.", "UBS Group AG"],
    ["case", "Linde PLC", "LINDE plc"],
    ["accents", "Nestle SA", "Nestlé S.A."],
    ["punctuation", "Anheuser-Busch InBev SA", "Anheuser Busch InBev S.A."],
    ["all of them", "LOREAL", "L'Oréal S.A."],
  ])("is recognised despite %s", (_, home, abroad) => {
    expect(kept(pair(home, abroad), { region: "all" })).toEqual(["EU.AS"]);
  });

  test("is recognised when the caps differ by a tenth either way", () => {
    for (const caps of [
      [1e11, 1.1e11],
      [1.1e11, 1e11],
    ] satisfies [number, number][])
      expect(
        kept(pair("Shell plc", "Shell plc", caps), { region: "all" }),
      ).toEqual(["EU.AS"]);
  });

  test("two namesakes whose caps are 2x or more apart both stay", () => {
    for (const caps of [
      [1e11, 2e11],
      [2e11, 1e11],
      [9e10, 3e9],
    ] satisfies [number, number][])
      expect(
        kept(pair("Merck & Co.", "Merck & Co.", caps), { region: "all" }),
      ).toEqual(["US", "EU.AS"]);
  });

  test("different companies of the same size both stay", () => {
    expect(
      kept(pair("Shell plc", "Siemens AG", [2e11, 2e11]), { region: "all" }),
    ).toEqual(["US", "EU.AS"]);
  });

  test("two US share classes both stay when Europe has no listing", () => {
    const rows = [
      stock("GOOGL", { name: "Alphabet Inc.", marketCap: 2e12 }),
      stock("GOOG", { name: "Alphabet Inc.", marketCap: 2e12 }),
    ];
    expect(kept(rows, { region: "all" })).toEqual(["GOOGL", "GOOG"]);
  });

  test("a mixed universe counts each company once under every criterion", () => {
    const tech = { sector: "Technology", price: 100 };
    const rows = [
      stock("ASML", { ...tech, name: "ASML Holding N.V.", marketCap: 3e11 }),
      stock("AAPL", { ...tech, name: "Apple Inc.", marketCap: 3e12 }),
      european("SAP.DE", { ...tech, name: "SAP SE", marketCap: 2.5e11 }),
      stock("SMALL", { ...tech, name: "Small Corp.", marketCap: 1e9 }),
      european("ASML.AS", {
        ...tech,
        name: "ASML Holding NV",
        marketCap: 3.05e11,
      }),
      stock("SAP", { ...tech, name: "SAP SE", marketCap: 2.48e11 }),
      european("SHEL.L", {
        name: "Shell plc",
        sector: "Energy",
        price: 30,
        marketCap: 2e11,
      }),
      european("TINY.PA", { name: "Tiny SA", marketCap: 5e8 }),
    ];
    expect(
      kept(rows, {
        region: "all",
        marketCap: { min: 2e9, max: null },
        sectors: ["Technology"],
        include: ["TINY.PA"],
        exclude: ["AAPL"],
      }),
    ).toEqual(["SAP.DE", "ASML.AS", "TINY.PA"]);
  });
});

describe("European sidelines of US stocks", () => {
  const cap = { marketCap: 1e11 };
  /** At a price of 100 USD, `averageVolume` x 100 is the usual turnover. */
  const home = (averageVolume: number, figures: Partial<StockRow> = {}) =>
    stock("MRNA", {
      ...cap,
      name: "Moderna, Inc.",
      price: 100,
      averageVolume,
      ...figures,
    });
  const abroad = (averageVolume: number, figures: Partial<StockRow> = {}) =>
    european("0QF.F", {
      ...cap,
      name: "Moderna Inc",
      price: 50,
      averageVolume,
      ...figures,
    });
  const left = (...rows: StockRow[]) =>
    withoutSideListings(rows).map((row) => row.symbol);

  test("a listing trading far less than its US namesake is removed", () => {
    expect(left(home(1_000_000), abroad(1000))).toEqual(["MRNA"]);
    expect(left(abroad(1000), home(1_000_000))).toEqual(["MRNA"]);
  });

  test("just over 20 times is a sideline, just under is not", () => {
    expect(left(home(20_100), abroad(1000))).toEqual(["MRNA"]);
    expect(left(home(19_900), abroad(1000))).toEqual(["MRNA", "0QF.F"]);
  });

  test("a listing that trades more in Europe stays, and so does the US one", () => {
    expect(left(home(1000), abroad(1_000_000))).toEqual(["MRNA", "0QF.F"]);
  });

  test("turnover is compared in USD", () => {
    // 800 SEK is 100 USD: 40 times in USD, 5 times unconverted.
    expect(
      left(
        home(40_000),
        abroad(1000, { price: 800, currency: "SEK", rate: 0.125 }),
      ),
    ).toEqual(["MRNA"]);
    // 100 EUR is 200 USD: 15 times in USD, 30 times unconverted.
    expect(left(home(30_000), abroad(1000, { price: 100 }))).toEqual([
      "MRNA",
      "0QF.F",
    ]);
  });

  test("turnover is money, not shares", () => {
    // 100 times the shares at a hundredth of the price: the same turnover.
    expect(left(home(100_000, { price: 1 }), abroad(1000))).toEqual([
      "MRNA",
      "0QF.F",
    ]);
  });

  test("the usual volume counts, not today's", () => {
    expect(
      left(home(1000, { volume: 1e9 }), abroad(1000, { volume: 1 })),
    ).toEqual(["MRNA", "0QF.F"]);
    expect(
      left(home(1_000_000, { volume: 1 }), abroad(1000, { volume: 1e9 })),
    ).toEqual(["MRNA"]);
  });

  test("a US row of unknown turnover removes nothing", () => {
    expect(
      left(home(1_000_000, { averageVolume: null }), abroad(1000)),
    ).toEqual(["MRNA", "0QF.F"]);
    expect(left(home(1_000_000, { price: null }), abroad(1000))).toEqual([
      "MRNA",
      "0QF.F",
    ]);
  });

  test("names match despite legal forms, punctuation, case and accents", () => {
    expect(
      left(
        home(1_000_000, { name: "LOREAL Inc." }),
        abroad(1000, { name: "L'Oréal S.A." }),
      ),
    ).toEqual(["MRNA"]);
  });

  test("a European stock without a US namesake stays, however thin", () => {
    expect(left(home(1_000_000), abroad(1, { name: "Siemens AG" }))).toEqual([
      "MRNA",
      "0QF.F",
    ]);
    expect(left(abroad(1))).toEqual(["0QF.F"]);
  });

  test("a US namesake never removes another US row", () => {
    expect(left(home(1_000_000), home(1, { symbol: "MRNB" }))).toEqual([
      "MRNA",
      "MRNB",
    ]);
  });

  test("a mixed list loses every sideline and keeps its order", () => {
    const rows = [
      abroad(1000),
      european("ASML.AS", {
        ...cap,
        name: "ASML Holding N.V.",
        price: 500,
        averageVolume: 600_000,
      }),
      home(1_000_000),
      abroad(10, { symbol: "0QF.DE" }),
      stock("ASML", {
        ...cap,
        name: "ASML Holding NV",
        price: 1000,
        averageVolume: 1_500_000,
      }),
      european("MC.PA", { ...cap, name: "LVMH", price: 600 }),
    ];
    const before = structuredClone(rows);
    expect(withoutSideListings(rows)).toEqual(
      rows.filter((row) => !row.symbol.startsWith("0QF")),
    );
    expect(rows).toEqual(before);
  });

  test("no rows give no rows", () => {
    expect(withoutSideListings([])).toEqual([]);
  });
});

describe("region in a described filter", () => {
  test("comes first, before every other criterion", () => {
    const others = {
      marketCap: { min: 2e9, max: null },
      price: { min: 5, max: null },
      sectors: ["Technology"],
    };
    const parts = describeFilter(filterOf({ region: "europe", ...others }));
    expect(parts[0]).toEqual({ key: "region", text: "Europe" });
    expect(parts.slice(1)).toEqual(describeFilter(filterOf(others)));
    expect(parts).toHaveLength(4);
  });

  test("reads US & Europe for both", () => {
    expect(describeFilter(filterOf({ region: "all" }))).toEqual([
      { key: "region", text: "US & Europe" },
    ]);
  });

  test("clearing it returns to US stocks and leaves the rest", () => {
    const criteria = {
      price: { min: 5, max: null },
      sectors: ["Technology"],
      include: ["PICK"],
    };
    for (const region of ["us", "europe", "all"] as const)
      expect(
        clearCriterion(filterOf({ region, ...criteria }), "region"),
      ).toEqual(filterOf({ region: "us", ...criteria }));
  });

  test("clearing another criterion leaves the region", () => {
    expect(
      clearCriterion(
        filterOf({ region: "europe", price: { min: 5, max: null } }),
        "price",
      ),
    ).toEqual(filterOf({ region: "europe" }));
  });
});

describe("sector funds", () => {
  test("Europe has a fund on Xetra for exactly the same sectors", () => {
    expect(Object.keys(sectorFunds).length).toBeGreaterThan(0);
    expect(Object.keys(europeSectorFunds).sort()).toEqual(
      Object.keys(sectorFunds).sort(),
    );
    for (const symbol of Object.values(europeSectorFunds))
      expect(symbol).toMatch(/^[A-Z0-9]+\.DE$/);
  });
});

describe("ETF criteria in a described filter", () => {
  const etfOf = (criteria: Partial<FundFilter>): FundFilter => ({
    ...anyFund,
    ...criteria,
  });
  const one = etfOf({ expenseRatio: { min: null, max: 0.2 } });
  const four = etfOf({
    kinds: ["bond"],
    families: ["Vanguard"],
    categories: ["Large Blend"],
    dividendYield: { min: 1, max: null },
  });
  const etfPart = (etf: FundFilter, criteria: Partial<UniverseFilter> = {}) =>
    describeFilter(filterOf({ etf, ...criteria })).filter(
      (part) => part.key === "etf",
    );

  test("no ETF criteria give no phrases", () => {
    expect(describeFunds(anyFund)).toEqual([]);
  });

  test("a fee reads as a percentage", () => {
    const parts = describeFunds(one);
    expect(parts.map((part) => part.key)).toEqual(["expenseRatio"]);
    expect(parts[0]?.text).toContain("0.2%");
  });

  test("what a fund holds reads by its name on screen", () => {
    const [bonds] = describeFunds(etfOf({ kinds: ["bond"] }));
    expect(bonds?.key).toBe("kinds");
    expect(bonds?.text).toContain("Bonds");
    const [leveraged] = describeFunds(etfOf({ kinds: ["leveraged"] }));
    expect(leveraged?.text).toContain("Leveraged & short");
  });

  test("a bound of 0 is a phrase", () => {
    expect(
      describeFunds(etfOf({ change: { min: 0, max: null } })).map(
        (part) => part.key,
      ),
    ).toEqual(["change"]);
  });

  test("each ETF criterion has one phrase", () => {
    const parts = describeFunds(four);
    expect(parts.map((part) => part.key).toSorted()).toEqual([
      "categories",
      "dividendYield",
      "families",
      "kinds",
    ]);
    for (const part of parts) expect(part.text.trim()).not.toBe("");
  });

  test("how income is treated is a phrase of its own", () => {
    const distributing = describeFunds(etfOf({ income: ["distributing"] }));
    const accumulating = describeFunds(etfOf({ income: ["accumulating"] }));
    expect(distributing.map((part) => part.key)).toEqual(["income"]);
    expect(accumulating.map((part) => part.key)).toEqual(["income"]);
    expect(distributing[0]?.text).toContain(fundChoices.income.distributing);
    expect(accumulating[0]?.text).toContain(fundChoices.income.accumulating);
  });

  test("having options is a phrase of its own", () => {
    const listed = describeFunds(etfOf({ options: ["listed"] }));
    const none = describeFunds(etfOf({ options: ["none"] }));
    expect(listed.map((part) => part.key)).toEqual(["options"]);
    expect(none.map((part) => part.key)).toEqual(["options"]);
    expect(listed[0]?.text).toContain(fundChoices.options.listed);
    expect(none[0]?.text).toContain(fundChoices.options.none);
  });

  test.each([
    "dividendGrowth",
    "dividendGrowth3Y",
    "return3Y",
    "return5Y",
    "flow3M",
    "flow1Y",
  ] satisfies FundMetric[])("%s reads as a percentage", (key) => {
    const parts = describeFunds(etfOf({ [key]: { min: 5, max: null } }));
    expect(parts.map((part) => part.key)).toEqual([key]);
    expect(parts[0]?.text).toContain("5%");
  });

  test("the universe says them in one phrase", () => {
    for (const etf of [one, etfOf({ ...one, kinds: ["bond"] }), four]) {
      const parts = describeFilter(filterOf({ etf }));
      expect(parts.map((part) => part.key)).toEqual(["etf"]);
      expect(parts[0]?.text).toMatch(/^ETFs:\s*\S/);
    }
  });

  test("three or more are counted", () => {
    const three = etfOf({
      kinds: ["bond"],
      families: ["Vanguard"],
      categories: ["Large Blend"],
    });
    expect(etfPart(three)[0]?.text).toMatch(/\b3\b/);
    expect(etfPart(four)[0]?.text).toMatch(/\b4\b/);
  });

  test("without criteria there is no such phrase", () => {
    expect(etfPart(anyFund)).toEqual([]);
  });

  test("leaving ETFs out hides their criteria", () => {
    expect(describeFilter(filterOf({ funds: false, etf: four }))).toEqual([
      { key: "funds", text: "No ETFs" },
    ]);
  });

  test("the other criteria keep their phrases", () => {
    const criteria = { sectors: ["Energy"], price: { min: 5, max: null } };
    expect(
      describeFilter(filterOf({ ...criteria, etf: one })).filter(
        (part) => part.key !== "etf",
      ),
    ).toEqual(describeFilter(filterOf(criteria)));
    expect(etfPart(one, criteria)).toHaveLength(1);
  });

  test("clearing them leaves the rest", () => {
    const filter = filterOf({ region: "europe", sectors: ["Energy"] });
    expect(clearCriterion({ ...filter, etf: four }, "etf")).toEqual({
      ...filter,
      etf: anyFund,
    });
  });

  test("clearing another criterion leaves them", () => {
    const filter = filterOf({ sectors: ["Energy"], etf: four });
    expect(clearCriterion(filter, "sectors")).toEqual(filterOf({ etf: four }));
  });

  test("they do not filter stocks", () => {
    expect(kept([stock("A"), stock("B", { price: 5 })], { etf: four })).toEqual(
      ["A", "B"],
    );
  });
});
