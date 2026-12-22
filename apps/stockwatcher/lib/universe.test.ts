import { describe, expect, test } from "bun:test";
import {
  applyUniverse,
  defaultUniverseFilter,
  type FilterMetric,
  performanceOf,
  relativeVolume,
  type StockRow,
  stockRowSchema,
  summarize,
  type UniverseFilter,
  universeFilterSchema,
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
  test("an empty filter parses to null bounds and empty lists", () => {
    expect(universeFilterSchema.parse({})).toEqual({
      marketCap: open,
      price: open,
      averageVolume: open,
      relativeVolume: open,
      change: open,
      trailingPE: open,
      forwardPE: open,
      priceToBook: open,
      dividendYield: open,
      sectors: [],
      industries: [],
      exchanges: [],
      include: [],
      exclude: [],
    });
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

  test("the default universe only adds a $2B market cap floor", () => {
    expect(defaultUniverseFilter).toEqual({
      ...universeFilterSchema.parse({}),
      marketCap: { min: 2_000_000_000, max: null },
    });
  });

  test("the default universe keeps exactly $2B and drops less or unknown", () => {
    const rows = [
      stock("AT", { marketCap: 2_000_000_000 }),
      stock("UNDER", { marketCap: 1_999_999_999 }),
      stock("OVER", { marketCap: 3_000_000_000_000 }),
      stock("UNKNOWN"),
    ];
    expect(
      applyUniverse(rows, defaultUniverseFilter).map((row) => row.symbol),
    ).toEqual(["AT", "OVER"]);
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
