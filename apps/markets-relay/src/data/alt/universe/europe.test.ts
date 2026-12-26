import { describe, expect, test } from "bun:test";
import {
  homeStocks,
  type Listing,
  majorOf,
  nameKey,
  type Rates,
  rateOf,
  tradedFunds,
  usualTurnover,
} from "./europe";

const RATES: Rates = { USD: 1, EUR: 1.1, GBP: 1.3 };
const NOW = Date.UTC(2026, 6, 15, 18);
const HOUR = 3_600;
const DAY = 24 * HOUR;
const secondsAgo = (seconds: number) => NOW / 1000 - seconds;

/**
 * Worth 1bn USD and turning over 1m USD a day (0.001 of its cap), so it passes
 * every rule until a test overrides a field.
 */
const listing = (overrides: Partial<Listing> = {}): Listing => ({
  symbol: "ACME.DE",
  currency: "USD",
  exchange: "GER",
  longName: "Acme",
  regularMarketPrice: 10,
  regularMarketTime: secondsAgo(HOUR),
  averageDailyVolume3Month: 100_000,
  marketCap: 1e9,
  ...overrides,
});

const symbols = (listings: Listing[]) => listings.map((l) => l.symbol);
const home = (listings: Listing[], minCap = 0, rates = RATES) =>
  homeStocks(listings, rates, minCap, NOW);
const funds = (listings: Listing[], minTurnover = 0, rates = RATES) =>
  tradedFunds(listings, rates, minTurnover, NOW);

describe("majorOf", () => {
  test("turns pence into pounds", () => {
    expect(majorOf("GBp")).toBe("GBP");
  });

  test.each(["GBP", "EUR", "USD", "CHF", "SEK"])("leaves %s alone", (code) => {
    expect(majorOf(code)).toBe(code);
  });
});

describe("rateOf", () => {
  test("gives a major currency's own rate", () => {
    expect(rateOf("USD", RATES)).toBe(1);
    expect(rateOf("EUR", RATES)).toBe(1.1);
    expect(rateOf("GBP", RATES)).toBe(1.3);
  });

  test("values a penny at a hundredth of a pound", () => {
    expect(rateOf("GBp", RATES)).toBeCloseTo(0.013, 12);
  });

  test("knows no rate for a missing or unknown currency", () => {
    expect(rateOf(undefined, RATES)).toBeUndefined();
    expect(rateOf("SEK", RATES)).toBeUndefined();
    expect(rateOf("GBp", { USD: 1 })).toBeUndefined();
  });
});

describe("usualTurnover", () => {
  test("is volume times price in USD", () => {
    // 2,000 x 50 EUR x 1.1
    expect(
      usualTurnover(
        listing({
          currency: "EUR",
          regularMarketPrice: 50,
          averageDailyVolume3Month: 2_000,
        }),
        RATES,
      ),
    ).toBeCloseTo(110_000, 6);
  });

  test("reads a pence price as pence", () => {
    // 1,000 x 50 GBP x 1.3
    expect(
      usualTurnover(
        listing({
          currency: "GBp",
          regularMarketPrice: 5_000,
          averageDailyVolume3Month: 1_000,
        }),
        RATES,
      ),
    ).toBeCloseTo(65_000, 6);
  });

  test.each([
    ["price", { regularMarketPrice: undefined }],
    ["volume", { averageDailyVolume3Month: undefined }],
    ["currency", { currency: undefined }],
    ["rate", { currency: "SEK" }],
  ])("is zero without a %s", (_, overrides) => {
    expect(usualTurnover(listing(overrides), RATES)).toBe(0);
  });
});

describe("nameKey", () => {
  const key = (longName: string) => nameKey(listing({ longName }));

  test.each([
    ["case", "SAP SE", "Sap se"],
    ["punctuation", "Anheuser-Busch InBev S.A.", "AnheuserBusch InBev SA"],
    ["spacing", "Deutsche  Telekom AG", "DeutscheTelekom AG"],
    ["(publ)", "AB Volvo (publ)", "AB Volvo"],
    [
      "all of them",
      "TELEFON AB L.M. ERICSSON (publ)",
      "Telefon AB LM Ericsson",
    ],
    ["case of an accented letter", "NESTLÉ S.A.", "Nestlé S.A."],
  ])("ignores a difference in %s", (_, a, b) => {
    expect(key(a)).toBe(key(b));
  });

  test("keeps accents", () => {
    expect(key("Nestlé")).not.toBe(key("Nestle"));
    expect(key("Nestlé")).not.toBe(key("Nestl"));
  });

  test("tells companies apart", () => {
    expect(key("Siemens AG")).not.toBe(key("Siemens Energy AG"));
  });

  test("prefers the long name to the short one", () => {
    const both = listing({ longName: "Siemens", shortName: "SIE" });
    expect(nameKey(both)).toBe(key("Siemens"));
    expect(nameKey(both)).not.toBe(key("SIE"));
  });

  test("falls back to the short name, then the symbol", () => {
    expect(
      nameKey(listing({ longName: undefined, shortName: "Siemens" })),
    ).toBe(key("Siemens"));
    expect(
      nameKey(
        listing({
          symbol: "SIE.DE",
          longName: undefined,
          shortName: undefined,
        }),
      ),
    ).toBe(key("SIE.DE"));
  });
});

/** The freshness and foreign-line rules both functions share. */
describe.each([
  ["homeStocks", (listings: Listing[]) => symbols(home(listings))],
  [
    "tradedFunds",
    (listings: Listing[]) =>
      funds(listings).flatMap((f) => symbols(f.listings)),
  ],
])("%s listings", (_, kept) => {
  test("nothing in, nothing out", () => {
    expect(kept([])).toEqual([]);
  });

  test("stay with a trade in the last 14 days", () => {
    expect(
      kept([listing({ regularMarketTime: secondsAgo(14 * DAY - HOUR) })]),
    ).toEqual(["ACME.DE"]);
  });

  test("go when the last trade is older than 14 days", () => {
    expect(
      kept([listing({ regularMarketTime: secondsAgo(14 * DAY + HOUR) })]),
    ).toEqual([]);
  });

  test("go without a last trade", () => {
    expect(kept([listing({ regularMarketTime: undefined })])).toEqual([]);
  });

  test.each(["0R2V.L", "0A1B.L", "0123.L", "0XYZ.L"])(
    "go as London foreign line %s",
    (symbol) => {
      expect(kept([listing({ symbol })])).toEqual([]);
    },
  );

  test.each(["VOD.L", "888.L", "0AB.L", "0ABCD.L", "10R2V.L", "0R2V.DE"])(
    "stay as %s, which is no London foreign line",
    (symbol) => {
      expect(kept([listing({ symbol })])).toEqual([symbol]);
    },
  );

  test("go in an unknown or missing currency", () => {
    expect(
      kept([
        listing({ symbol: "A.ST", longName: "A", currency: "SEK" }),
        listing({ symbol: "B.ST", longName: "B", currency: undefined }),
      ]),
    ).toEqual([]);
  });

  test("a stale or foreign line never hides the good listing", () => {
    expect(
      kept([
        listing({
          symbol: "ACME.PA",
          averageDailyVolume3Month: 900_000,
          regularMarketTime: secondsAgo(30 * DAY),
        }),
        listing({ symbol: "0ACM.L", averageDailyVolume3Month: 800_000 }),
        listing({ symbol: "ACME.DE" }),
      ]),
    ).toEqual(["ACME.DE"]);
  });
});

describe("homeStocks", () => {
  test("keeps a cap of exactly the minimum and drops one below it", () => {
    const at = listing({ symbol: "AT.DE", longName: "At", marketCap: 1e9 });
    const below = listing({
      symbol: "BELOW.DE",
      longName: "Below",
      marketCap: 1e9 - 1,
    });
    expect(symbols(home([at, below], 1e9))).toEqual(["AT.DE"]);
  });

  test("compares the cap with the minimum in USD", () => {
    // 950m EUR is 1.045bn USD; 900m EUR is 990m USD.
    const above = listing({
      symbol: "UP.PA",
      longName: "Up",
      currency: "EUR",
      marketCap: 950e6,
    });
    const below = listing({
      symbol: "DOWN.PA",
      longName: "Down",
      currency: "EUR",
      marketCap: 900e6,
    });
    expect(symbols(home([above, below], 1e9))).toEqual(["UP.PA"]);
  });

  test("drops a listing without a cap", () => {
    expect(home([listing({ marketCap: undefined })], 1e9)).toEqual([]);
  });

  test("drops an unknown currency under a real minimum", () => {
    expect(home([listing({ currency: "SEK", marketCap: 1e12 })], 1e9)).toEqual(
      [],
    );
  });

  test("returns the cap in USD and the price as quoted", () => {
    const [stock] = home([
      listing({
        currency: "EUR",
        marketCap: 2e9,
        regularMarketPrice: 40,
      }),
    ]);
    expect(stock?.marketCap).toBeCloseTo(2.2e9, 0);
    expect(stock?.regularMarketPrice).toBe(40);
    expect(stock?.currency).toBe("EUR");
  });

  test("reads the cap of a pence listing in pounds", () => {
    // 800m GBP is 1.04bn USD, and 1m x 5 GBP is 0.6% of the cap.
    const [stock] = home(
      [
        listing({
          symbol: "TSCO.L",
          currency: "GBp",
          marketCap: 800e6,
          regularMarketPrice: 500,
          averageDailyVolume3Month: 1_000_000,
        }),
      ],
      1e9,
    );
    expect(stock?.symbol).toBe("TSCO.L");
    expect(stock?.marketCap).toBeCloseTo(1.04e9, 0);
  });

  test("needs a usual turnover of 0.00005 of the cap", () => {
    // 0.00005 x 1bn is 50,000 USD: 5,000 shares at 10.
    const share = (symbol: string, averageDailyVolume3Month: number) =>
      listing({ symbol, longName: symbol, averageDailyVolume3Month });
    expect(
      symbols(home([share("AT.DE", 5_000), share("UNDER.DE", 4_999)])),
    ).toEqual(["AT.DE"]);
  });

  test("weighs a pence listing's turnover against its cap in one unit", () => {
    // Cap 1bn GBP. 2,000 x 5 GBP is 0.00001 of it; 20,000 x 5 GBP is 0.0001.
    const pence = (symbol: string, averageDailyVolume3Month: number) =>
      listing({
        symbol,
        longName: symbol,
        currency: "GBp",
        marketCap: 1e9,
        regularMarketPrice: 500,
        averageDailyVolume3Month,
      });
    expect(
      symbols(home([pence("THIN.L", 2_000), pence("BUSY.L", 20_000)])),
    ).toEqual(["BUSY.L"]);
  });

  test("drops a listing that reports no volume", () => {
    expect(home([listing({ averageDailyVolume3Month: undefined })])).toEqual(
      [],
    );
  });

  test("keeps a company once, at its busiest listing in USD", () => {
    // Paris: 2,000 x 50 EUR = 110,000 USD. London: 1,000 x 5,000p = 65,000 USD,
    // though its raw figures multiply to more.
    const paris = listing({
      symbol: "ACME.PA",
      currency: "EUR",
      regularMarketPrice: 50,
      averageDailyVolume3Month: 2_000,
      marketCap: 1e9,
    });
    const london = listing({
      symbol: "ACME.L",
      longName: "ACME (publ)",
      currency: "GBp",
      regularMarketPrice: 5_000,
      averageDailyVolume3Month: 1_000,
      marketCap: 846e6,
    });
    expect(symbols(home([london, paris]))).toEqual(["ACME.PA"]);
    expect(symbols(home([paris, london]))).toEqual(["ACME.PA"]);
  });

  test("keeps one share class of a company", () => {
    const share = (symbol: string, averageDailyVolume3Month: number) =>
      listing({
        symbol,
        longName: "Volkswagen AG",
        averageDailyVolume3Month,
      });
    expect(
      symbols(home([share("VOW.DE", 60_000), share("VOW3.DE", 900_000)])),
    ).toEqual(["VOW3.DE"]);
  });

  test("leaves its input as it was", () => {
    const input = [
      listing({ symbol: "ACME.PA", currency: "EUR", marketCap: 3e9 }),
      listing({ symbol: "ACME.DE", currency: "EUR", marketCap: 3e9 }),
      listing({ symbol: "0ACM.L" }),
    ];
    const before = structuredClone(input);
    home(input);
    expect(input).toEqual(before);
  });

  test("turns a day of European listings into one home row per company", () => {
    const sap = listing({
      symbol: "SAP.DE",
      longName: "SAP SE",
      currency: "EUR",
      regularMarketPrice: 170,
      averageDailyVolume3Month: 1_500_000,
      marketCap: 200e9,
    });
    const result = home(
      [
        listing({
          symbol: "APC.F",
          longName: "Apple Inc.",
          currency: "EUR",
          regularMarketPrice: 220,
          averageDailyVolume3Month: 20_000,
          marketCap: 3.2e12,
        }),
        { ...sap, symbol: "SAP.F", averageDailyVolume3Month: 90_000 },
        sap,
        { ...sap, symbol: "0NW4.L", averageDailyVolume3Month: 5_000_000 },
        listing({
          symbol: "AZN.L",
          longName: "AstraZeneca PLC",
          currency: "GBp",
          regularMarketPrice: 12_000,
          averageDailyVolume3Month: 2_000_000,
          marketCap: 186e9,
        }),
        listing({
          symbol: "TINY.PA",
          longName: "Tiny SA",
          currency: "EUR",
          marketCap: 20e6,
        }),
      ],
      1e9,
    );
    const caps = new Map(result.map((row) => [row.symbol, row.marketCap]));
    expect([...caps.keys()].sort()).toEqual(["AZN.L", "SAP.DE"]);
    expect(caps.get("SAP.DE")).toBeCloseTo(220e9, 0);
    expect(caps.get("AZN.L")).toBeCloseTo(241.8e9, 0);
  });
});

describe("tradedFunds", () => {
  const fund = (
    symbol: string,
    averageDailyVolume3Month: number | undefined,
    overrides: Partial<Listing> = {},
  ) =>
    listing({
      symbol,
      longName: "World Equity UCITS ETF",
      averageDailyVolume3Month,
      marketCap: undefined,
      ...overrides,
    });

  test("adds up a fund's listings in USD, busiest first", () => {
    // Milan 1,000 x 100 EUR = 110,000. London 3,000 x 9,000p = 351,000.
    // Amsterdam 2,000 x 100 EUR = 220,000. Together 681,000.
    const eur = { currency: "EUR", regularMarketPrice: 100 };
    const result = funds([
      fund("WLD.MI", 1_000, eur),
      fund("WLD.L", 3_000, { currency: "GBp", regularMarketPrice: 9_000 }),
      fund("WLD.AS", 2_000, eur),
    ]);
    expect(result).toHaveLength(1);
    expect(result.flatMap((f) => symbols(f.listings))).toEqual([
      "WLD.L",
      "WLD.AS",
      "WLD.MI",
    ]);
    expect(result[0]?.turnover).toBeCloseTo(681_000, 4);
  });

  test("groups names that differ only in case and punctuation", () => {
    const result = funds([
      fund("A.DE", 2_000),
      fund("A.PA", 1_000, { longName: "WORLD EQUITY U.C.I.T.S. ETF" }),
    ]);
    expect(result.map((f) => symbols(f.listings))).toEqual([["A.DE", "A.PA"]]);
  });

  test("keeps funds of different names apart", () => {
    const result = funds([
      fund("A.DE", 2_000),
      fund("B.DE", 1_000, { longName: "Euro Bond UCITS ETF" }),
    ]);
    expect(result.map((f) => symbols(f.listings)).sort()).toEqual([
      ["A.DE"],
      ["B.DE"],
    ]);
  });

  test("keeps a turnover of exactly the minimum and drops one below it", () => {
    // 10 USD a share: 100,000 and 99,990 USD.
    const result = funds(
      [
        fund("AT.DE", 10_000, { longName: "At" }),
        fund("UNDER.DE", 9_999, { longName: "Under" }),
      ],
      100_000,
    );
    expect(result.map((f) => symbols(f.listings))).toEqual([["AT.DE"]]);
  });

  test("holds the minimum against the fund, not each listing", () => {
    const result = funds([fund("A.DE", 6_000), fund("A.PA", 5_000)], 100_000);
    expect(result).toHaveLength(1);
    expect(result[0]?.turnover).toBe(110_000);
    expect(result.flatMap((f) => symbols(f.listings))).toEqual([
      "A.DE",
      "A.PA",
    ]);
  });

  test("leaves out listings with no turnover", () => {
    const result = funds([
      fund("NOVOL.PA", undefined),
      fund("ZERO.MI", 0),
      fund("A.DE", 1_000),
      fund("NOPRICE.AS", 1_000, { regularMarketPrice: undefined }),
      fund("NORATE.ST", 1_000, { currency: "SEK" }),
    ]);
    expect(result.map((f) => symbols(f.listings))).toEqual([["A.DE"]]);
    expect(result[0]?.turnover).toBe(10_000);
  });

  test("a fund with no turnover at all is no fund, even with no minimum", () => {
    expect(funds([fund("ZERO.MI", 0), fund("ZERO.DE", undefined)])).toEqual([]);
  });

  test("does not count stale listings or foreign lines in the turnover", () => {
    const result = funds([
      fund("A.DE", 1_000),
      fund("A.PA", 5_000, { regularMarketTime: secondsAgo(20 * DAY) }),
      fund("0ABC.L", 7_000),
    ]);
    expect(result.map((f) => f.turnover)).toEqual([10_000]);
  });
});
