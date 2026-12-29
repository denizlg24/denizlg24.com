import { describe, expect, test } from "bun:test";
import {
  applyUniverse,
  type FundSymbols,
  type StockRow,
  tickerKey,
  type UniverseFilter,
  universeFilterSchema,
  universeMembers,
} from "./universe";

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
  performance: {
    "1W": null,
    "1M": null,
    "3M": null,
    "6M": null,
    YTD: null,
    "1Y": null,
  },
  ...figures,
});

const european = (symbol: string, figures: Partial<StockRow> = {}): StockRow =>
  stock(symbol, {
    exchange: "XETRA",
    currency: "EUR",
    rate: 1,
    ...figures,
  });

const rows = [
  stock("AAPL", { marketCap: 3e12, sector: "Technology" }),
  stock("BRK-B", { marketCap: 1e12, sector: "Financial Services" }),
  stock("TINY", { marketCap: 1e8, sector: "Energy" }),
  european("MC.PA", { marketCap: 3e11, sector: "Consumer Cyclical" }),
  european("KLEIN.DE", { marketCap: 1e8, sector: "Energy" }),
];
const funds: FundSymbols = { us: ["SPY", "TLT"], europe: ["VWCE.DE"] };

const membersOf = (
  criteria: Partial<UniverseFilter>,
  from: StockRow[] = rows,
  etfs: FundSymbols = funds,
) =>
  [
    ...universeMembers(
      from,
      { ...universeFilterSchema.parse({}), ...criteria },
      etfs,
    ),
  ].sort();

describe("one spelling per ticker", () => {
  test.each([
    ["BRK.B", "BRK-B"],
    ["BRK/B", "BRK-B"],
    ["BRK-B", "BRK-B"],
    ["brk.b", "BRK-B"],
    ["aapl", "AAPL"],
    ["AAPL", "AAPL"],
    ["SAP.DE", "SAP.DE"],
    ["mc.pa", "MC.PA"],
    ["VOLV-B.ST", "VOLV-B.ST"],
  ])("%s is %s", (written, spelled) => {
    expect(tickerKey(written)).toBe(spelled);
  });

  test("spelling a ticker twice changes nothing more", () => {
    for (const symbol of ["BRK.B", "brk/b", "SAP.DE", "HSBA.L", "aapl"])
      expect(tickerKey(tickerKey(symbol))).toBe(tickerKey(symbol));
  });
});

describe("members by region", () => {
  test("US stocks come with the US ETFs", () => {
    expect(membersOf({ region: "us" })).toEqual([
      "AAPL",
      "BRK-B",
      "SPY",
      "TINY",
      "TLT",
    ]);
  });

  test("European stocks come with the European ETFs", () => {
    expect(membersOf({ region: "europe" })).toEqual([
      "KLEIN.DE",
      "MC.PA",
      "VWCE.DE",
    ]);
  });

  test("both regions have every stock and both ETF lists", () => {
    expect(membersOf({ region: "all" })).toEqual([
      "AAPL",
      "BRK-B",
      "KLEIN.DE",
      "MC.PA",
      "SPY",
      "TINY",
      "TLT",
      "VWCE.DE",
    ]);
  });

  test("nothing listed gives no members", () => {
    expect(membersOf({ region: "all" }, [], { us: [], europe: [] })).toEqual(
      [],
    );
  });
});

describe("members under criteria", () => {
  test("a market cap floor removes stocks and no ETFs", () => {
    expect(
      membersOf({ region: "all", marketCap: { min: 2e9, max: null } }),
    ).toEqual(["AAPL", "BRK-B", "MC.PA", "SPY", "TLT", "VWCE.DE"]);
  });

  test("a sector removes stocks and no ETFs", () => {
    expect(membersOf({ region: "us", sectors: ["Technology"] })).toEqual([
      "AAPL",
      "SPY",
      "TLT",
    ]);
  });

  test("criteria no stock meets leave the ETFs", () => {
    expect(
      membersOf({ region: "us", marketCap: { min: 1e15, max: null } }),
    ).toEqual(["SPY", "TLT"]);
  });

  test("without ETFs only the stocks are left, in every region", () => {
    expect(membersOf({ region: "us", funds: false })).toEqual([
      "AAPL",
      "BRK-B",
      "TINY",
    ]);
    expect(membersOf({ region: "europe", funds: false })).toEqual([
      "KLEIN.DE",
      "MC.PA",
    ]);
  });
});

describe("members named by hand", () => {
  test("an included symbol is a member though no list has it", () => {
    expect(membersOf({ include: ["ZZZ"] }, [], { us: [], europe: [] })).toEqual(
      ["ZZZ"],
    );
  });

  test("an included stock is a member though it fails the criteria", () => {
    expect(
      membersOf({
        region: "us",
        marketCap: { min: 2e12, max: null },
        include: ["TINY"],
      }),
    ).toEqual(["AAPL", "SPY", "TINY", "TLT"]);
  });

  test("an included ETF is a member without the other ETFs or its region", () => {
    expect(
      membersOf({ region: "us", funds: false, include: ["TLT", "VWCE.DE"] }),
    ).toEqual(["AAPL", "BRK-B", "TINY", "TLT", "VWCE.DE"]);
  });

  test("included symbols take the common spelling", () => {
    expect(
      membersOf({ include: ["bf.b", "BRK/B"] }, [], { us: [], europe: [] }),
    ).toEqual(["BF-B", "BRK-B"]);
  });

  test("an excluded ETF is out and the others stay", () => {
    expect(membersOf({ region: "us", exclude: ["SPY"] })).toEqual([
      "AAPL",
      "BRK-B",
      "TINY",
      "TLT",
    ]);
  });

  test.each(["BRK.B", "BRK/B", "BRK-B", "brk.b"])(
    "excluding %s removes BRK-B",
    (written) => {
      expect(membersOf({ region: "us", exclude: [written] })).toEqual([
        "AAPL",
        "SPY",
        "TINY",
        "TLT",
      ]);
    },
  );

  test("exclude beats include, whatever the two spellings", () => {
    expect(
      membersOf({
        region: "us",
        include: ["BRK/B", "SPY", "ZZZ"],
        exclude: ["BRK.B", "spy", "zzz"],
      }),
    ).toEqual(["AAPL", "TINY", "TLT"]);
  });
});

describe("spelling of members", () => {
  test("stocks and ETFs from any source are spelled one way", () => {
    expect(
      membersOf({ region: "all" }, [stock("BRK.B"), european("SAP.DE")], {
        us: ["ABC/D", "BRK-B"],
        europe: ["vwce.de"],
      }),
    ).toEqual(["ABC-D", "BRK-B", "SAP.DE", "VWCE.DE"]);
  });
});

describe("a company listed in both regions", () => {
  const figures = {
    name: "SAP SE",
    marketCap: 3e11,
    price: 250,
    volume: 1e6,
    averageVolume: 1e6,
  };
  const dual = [stock("SAP", figures), european("SAP.DE", figures)];
  const none: FundSymbols = { us: [], europe: [] };

  test("is a member at both listings, though a screen counts it once", () => {
    const filter = universeFilterSchema.parse({
      region: "all",
      marketCap: { min: 2e9 },
    });
    expect(applyUniverse(dual, filter)).toHaveLength(1);
    expect([...universeMembers(dual, filter, none)].sort()).toEqual([
      "SAP",
      "SAP.DE",
    ]);
  });

  test("is a member at one listing when one region is asked for", () => {
    expect(membersOf({ region: "us" }, dual, none)).toEqual(["SAP"]);
    expect(membersOf({ region: "europe" }, dual, none)).toEqual(["SAP.DE"]);
  });
});
