import { describe, expect, test } from "bun:test";
import {
  bestSide,
  bondIssuer,
  homeExchange,
  isQuoted,
  midOf,
  offersIbkrFunction,
  spreadBps,
  venueName,
  withLiveQuote,
  yieldChange,
  yieldCurve,
} from "./ibkr";
import type { IbkrBond, IbkrQuote } from "./ibkr-types";
import type { OptionContract } from "./options-types";

const quote = (parts: Partial<IbkrQuote> = {}): IbkrQuote => ({
  key: "test",
  error: null,
  ...parts,
});

const at = (venue: string, parts: Partial<IbkrQuote>): IbkrQuote =>
  quote({ key: `SAP.DE/${venue}`, venue, ...parts });

const greeks = (iv: number | null): NonNullable<IbkrQuote["greeks"]> => ({
  iv,
  delta: 0.61,
  gamma: 0.03,
  vega: 0.2,
  theta: -0.09,
  price: 5.1,
  underlying: 251,
});

const bond = (parts: Partial<IbkrBond> = {}): IbkrBond => ({
  conId: 1,
  name: "AAPL 4 2031",
  coupon: 4,
  maturity: "2031-12-26",
  isin: null,
  years: 5,
  price: 99,
  yield: 4,
  live: true,
  bid: 98.9,
  ask: 99.1,
  previousYield: 4,
  ...parts,
});

describe("home exchange", () => {
  test("a Frankfurt listing trades on Xetra", () => {
    const home = homeExchange("SAP.DE");
    expect(home?.exchange).toBe("Xetra");
    expect(home?.isVenue).not.toBe(true);
  });

  test.each(["005930.KS", "FAB.AE"])("%s's exchange is a venue", (ticker) => {
    const home = homeExchange(ticker);
    expect(home?.isVenue).toBe(true);
    expect(home?.exchange.length).toBeGreaterThan(0);
  });

  test("the exchange follows the suffix, not the company", () => {
    expect(homeExchange("BMW.DE")).toEqual(homeExchange("SAP.DE"));
    expect(homeExchange("000660.KS")).toEqual(homeExchange("005930.KS"));
  });

  test.each(["AAPL", "BRK-B", "^GSPC", "ES=F", "DE", ""])(
    "%p has no suffix, so no home exchange",
    (ticker) => {
      expect(homeExchange(ticker)).toBeNull();
    },
  );

  test.each(["SAP.ZZZ", "SAP.", "SAP.constructor", "SAP.toString"])(
    "%s has an unknown suffix, so no home exchange",
    (ticker) => {
      expect(homeExchange(ticker)).toBeNull();
    },
  );
});

describe("bond issuer", () => {
  test("a US ticker is its own issuer", () => {
    expect(bondIssuer("AAPL")).toBe("AAPL");
    expect(bondIssuer("F")).toBe("F");
  });

  test("share classes have one issuer", () => {
    expect(bondIssuer("BRK-B")).toBe("BRK");
    expect(bondIssuer("BRK-A")).toBe("BRK");
  });

  test.each(["SAP.DE", "005930.KS", "SAP.ZZZ", "^GSPC", "ES=F", ""])(
    "%p has no issuer",
    (ticker) => {
      expect(bondIssuer(ticker)).toBeNull();
    },
  );
});

describe("functions offered", () => {
  test.each([
    ["SAP.DE", true, false],
    ["005930.KS", true, false],
    ["FAB.AE", true, false],
    ["AAPL", false, true],
    ["BRK-B", false, true],
    ["SAP.ZZZ", false, false],
    ["^GSPC", false, false],
    ["ES=F", false, false],
    ["", false, false],
  ] satisfies [string, boolean, boolean][])(
    "%p: book %p, bonds %p",
    (ticker, book, bonds) => {
      expect(offersIbkrFunction("BOOK", ticker)).toBe(book);
      expect(offersIbkrFunction("BNDS", ticker)).toBe(bonds);
    },
  );
});

describe("venue name", () => {
  test.each([
    ["CHIXDE", "Cboe CXE"],
    ["CHIXUK", "Cboe CXE"],
    ["BATEDE", "Cboe BXE"],
    ["BATEUK", "Cboe BXE"],
    ["AQXEDE", "Aquis"],
    ["AQXEUK", "Aquis"],
    ["TGATE", "Tradegate"],
  ])("%s reads %s", (venue, name) => {
    expect(venueName(venue)).toBe(name);
  });

  test.each(["XYZQ", "XCHIX", "", "constructor"])(
    "%p is unknown and stays as it is",
    (venue) => {
      expect(venueName(venue)).toBe(venue);
    },
  );
});

describe("quote", () => {
  test("is quoted with either side", () => {
    expect(isQuoted({ bid: 10, ask: 11 })).toBe(true);
    expect(isQuoted({ bid: 10, ask: null })).toBe(true);
    expect(isQuoted({ bid: null, ask: 11 })).toBe(true);
    expect(isQuoted({ ask: 11 })).toBe(true);
  });

  test("a last price alone is not a quote", () => {
    expect(isQuoted({ bid: null, ask: null, last: 10 })).toBe(false);
    expect(isQuoted({ last: 10 })).toBe(false);
    expect(isQuoted({})).toBe(false);
  });

  test("the middle is the mean of bid and ask", () => {
    expect(midOf({ bid: 10, ask: 11 })).toBe(10.5);
  });

  test("a bid of zero is still a side", () => {
    expect(midOf({ bid: 0, ask: 0.5 })).toBe(0.25);
  });

  test.each([{ bid: 10 }, { ask: 11 }, { bid: 10, ask: null }, { last: 10 }])(
    "%p has neither a middle nor a spread",
    (prices) => {
      expect(midOf(prices)).toBeNull();
      expect(spreadBps(prices)).toBeNull();
    },
  );

  test("the spread is measured against the middle in basis points", () => {
    // 2 / 100 = 2%
    expect(spreadBps({ bid: 99, ask: 101 })).toBeCloseTo(200, 9);
    // 0.02 / 200.01
    expect(spreadBps({ bid: 200, ask: 200.02 })).toBeCloseTo(0.99995, 5);
  });

  test("a locked market has no spread", () => {
    expect(spreadBps({ bid: 100, ask: 100 })).toBe(0);
  });
});

describe("best side", () => {
  const venues = [
    at("AAA", { bid: 100, bidSize: 5, ask: 102, askSize: 7 }),
    at("BBB", { bid: 101, bidSize: 20, ask: 103, askSize: 1 }),
    at("CCC", { bid: 101, bidSize: 30, ask: 102, askSize: 4 }),
  ];

  test("the best bid is the highest, sized over the venues at it", () => {
    const best = bestSide(venues, "bid");
    expect(best?.price).toBe(101);
    expect(best?.size).toBe(50);
    expect(best?.venues.toSorted()).toEqual(["BBB", "CCC"]);
  });

  test("the best ask is the lowest, sized over the venues at it", () => {
    const best = bestSide(venues, "ask");
    expect(best?.price).toBe(102);
    expect(best?.size).toBe(11);
    expect(best?.venues.toSorted()).toEqual(["AAA", "CCC"]);
  });

  test("a venue without a size is listed and adds nothing", () => {
    const quotes = [
      at("AAA", { ask: 50, askSize: 8 }),
      at("BBB", { ask: 50, askSize: null }),
      at("CCC", { ask: 50 }),
    ];
    const best = bestSide(quotes, "ask");
    expect(best?.size).toBe(8);
    expect(best?.venues.toSorted()).toEqual(["AAA", "BBB", "CCC"]);
  });

  test("venues without that side are passed over", () => {
    const quotes = [
      at("AAA", { error: "No permission" }),
      at("BBB", { bid: null, ask: 9, bidSize: 4 }),
      at("CCC", { bid: 8, bidSize: 3 }),
    ];
    expect(bestSide(quotes, "bid")).toEqual({
      price: 8,
      size: 3,
      venues: ["CCC"],
    });
  });

  test("is null when nobody quotes that side", () => {
    expect(bestSide([], "bid")).toBeNull();
    expect(bestSide([at("AAA", { ask: 9 })], "bid")).toBeNull();
    expect(bestSide([at("AAA", { bid: 9 })], "ask")).toBeNull();
    expect(bestSide([at("AAA", { bid: null, last: 9 })], "bid")).toBeNull();
  });

  test("the order of the venues changes neither price nor size", () => {
    for (const side of ["bid", "ask"] as const) {
      const forward = bestSide(venues, side);
      const backward = bestSide(venues.toReversed(), side);
      expect(backward?.price).toBe(forward?.price);
      expect(backward?.size).toBe(forward?.size);
    }
  });
});

describe("yield curve", () => {
  const bonds = [
    bond({ years: 10, yield: 5 }),
    bond({ years: 2, yield: 3 }),
    bond({ years: 7, yield: null }),
    bond({ years: 5, yield: 4.5 }),
  ];

  test("sorts the points by years and leaves out bonds without a yield", () => {
    expect(yieldCurve(bonds).points).toEqual([
      { years: 2, yield: 3 },
      { years: 5, yield: 4.5 },
      { years: 10, yield: 5 },
    ]);
  });

  test("keeps zero and negative yields", () => {
    const curve = yieldCurve([
      bond({ years: 3, yield: 0 }),
      bond({ years: 1, yield: -0.5 }),
    ]);
    expect(curve.points).toEqual([
      { years: 1, yield: -0.5 },
      { years: 3, yield: 0 },
    ]);
    expect(curve.at(3)).toBe(0);
    expect(curve.at(2)).toBeCloseTo(-0.25, 12);
  });

  test("is exact at every point, both ends included", () => {
    const { at } = yieldCurve(bonds);
    expect(at(2)).toBe(3);
    expect(at(5)).toBe(4.5);
    expect(at(10)).toBe(5);
  });

  test("interpolates linearly between neighbours", () => {
    const { at } = yieldCurve(bonds);
    // 3 + 1.5 × 1/3
    expect(at(3)).toBeCloseTo(3.5, 12);
    // 4.5 + 0.5 × 2/5, straight over the bond without a yield
    expect(at(7)).toBeCloseTo(4.7, 12);
  });

  test("guesses nothing outside its ends", () => {
    const { at } = yieldCurve(bonds);
    expect(at(1.99)).toBeNull();
    expect(at(10.01)).toBeNull();
    expect(at(0)).toBeNull();
  });

  test("without points is null everywhere", () => {
    for (const none of [[], [bond({ yield: null })]]) {
      const curve = yieldCurve(none);
      expect(curve.points).toEqual([]);
      expect(curve.at(5)).toBeNull();
    }
  });

  test("a single point only answers for itself", () => {
    const { at } = yieldCurve([bond({ years: 5, yield: 4 })]);
    expect(at(5)).toBe(4);
    expect(at(4.9)).toBeNull();
    expect(at(5.1)).toBeNull();
  });

  test("two bonds of the same maturity give one of their yields there", () => {
    for (const twins of [
      [bond({ years: 5, yield: 4 }), bond({ years: 5, yield: 4.2 })],
      [
        bond({ years: 2, yield: 3 }),
        bond({ years: 5, yield: 4 }),
        bond({ years: 5, yield: 4.2 }),
        bond({ years: 10, yield: 5 }),
      ],
    ]) {
      expect([4, 4.2]).toContain(yieldCurve(twins).at(5) ?? Number.NaN);
    }
  });

  test("leaves its input as it was", () => {
    const input = structuredClone(bonds);
    yieldCurve(input).at(4);
    expect(input).toEqual(bonds);
  });
});

describe("yield change", () => {
  test("is in basis points since the previous close", () => {
    expect(yieldChange(bond({ yield: 4.25, previousYield: 4.2 }))).toBeCloseTo(
      5,
      9,
    );
    expect(yieldChange(bond({ yield: 4, previousYield: 4.5 }))).toBeCloseTo(
      -50,
      9,
    );
  });

  test("is zero when the yield has not moved", () => {
    expect(yieldChange(bond({ yield: 4, previousYield: 4 }))).toBe(0);
  });

  test("counts yields of zero", () => {
    expect(yieldChange(bond({ yield: 0, previousYield: 0.5 }))).toBe(-50);
    expect(yieldChange(bond({ yield: 0.5, previousYield: 0 }))).toBe(50);
  });

  test("is null when the quote is not live", () => {
    expect(
      yieldChange(bond({ live: false, yield: 4.25, previousYield: 4.2 })),
    ).toBeNull();
  });

  test("is null without either yield", () => {
    expect(yieldChange(bond({ yield: null }))).toBeNull();
    expect(yieldChange(bond({ previousYield: null }))).toBeNull();
  });
});

describe("contract with a live quote", () => {
  const item: OptionContract = {
    contract: "AAPL270115C00250000",
    side: "call",
    strike: 250,
    expiry: "2027-01-15",
    bid: 4.8,
    ask: 5.2,
    mid: 5,
    last: 4.9,
    change: 0.4,
    changePercent: 8.9,
    volume: 1_200,
    openInterest: 6_000,
    ratio: 0.2,
    premium: 588_000,
    iv: 0.3,
    ivSource: "mid",
    greeks: {
      delta: 0.5,
      gamma: 0.02,
      theta: -0.1,
      vega: 0.25,
      rho: 0.05,
      vanna: 0.001,
    },
    lastTrade: "2026-12-24T17:59:00.000Z",
    ivChange: 0.02,
    openInterestChange: 150,
  };

  test("takes bid, ask, last and volatility together and keeps the rest", () => {
    const live = withLiveQuote(
      item,
      quote({
        bid: 5.5,
        ask: 6,
        last: 6,
        previousClose: 4,
        volume: 9,
        greeks: greeks(0.35),
      }),
    );
    // Earlier reading: 0.30 - 0.02 = 0.28, so 0.35 is up 0.07.
    expect(live.ivChange).toBeCloseTo(0.07, 12);
    expect({ ...live, ivChange: null }).toEqual({
      ...item,
      bid: 5.5,
      ask: 6,
      mid: 5.75,
      last: 6,
      change: 2,
      changePercent: 50,
      iv: 0.35,
      ivSource: null,
      ivChange: null,
    });
  });

  test("a quote of bid and ask alone changes only them and the middle", () => {
    expect(withLiveQuote(item, quote({ bid: 5.5, ask: 6 }))).toEqual({
      ...item,
      bid: 5.5,
      ask: 6,
      mid: 5.75,
    });
  });

  test("a missing side clears that side and the middle", () => {
    expect(withLiveQuote(item, quote({ bid: null, ask: 6 }))).toEqual({
      ...item,
      bid: null,
      ask: 6,
      mid: null,
    });
    expect(withLiveQuote(item, quote({ bid: 5.5 }))).toEqual({
      ...item,
      bid: 5.5,
      ask: null,
      mid: null,
    });
  });

  test("keeps last and its change when the quote has no last", () => {
    const live = withLiveQuote(
      item,
      quote({ bid: 5.5, ask: 6, last: null, previousClose: 4 }),
    );
    expect(live.last).toBe(4.9);
    expect(live.change).toBe(0.4);
    expect(live.changePercent).toBe(8.9);
  });

  test("a new last without a previous close has no change", () => {
    for (const previousClose of [null, undefined]) {
      const live = withLiveQuote(item, quote({ last: 6, previousClose }));
      expect(live.last).toBe(6);
      expect(live.change).toBeNull();
      expect(live.changePercent).toBeNull();
    }
  });

  test("a last below the previous close is a fall", () => {
    const live = withLiveQuote(item, quote({ last: 3, previousClose: 4 }));
    expect(live.change).toBe(-1);
    expect(live.changePercent).toBe(-25);
  });

  test("keeps the volatility when the quote brings none", () => {
    for (const none of [greeks(null), null, undefined]) {
      const live = withLiveQuote(item, quote({ bid: 5, ask: 6, greeks: none }));
      expect(live.iv).toBe(0.3);
      expect(live.ivSource).toBe("mid");
      expect(live.ivChange).toBe(0.02);
    }
  });

  test("a volatility back at the earlier reading has not changed", () => {
    const live = withLiveQuote(item, quote({ greeks: greeks(0.28) }));
    expect(live.ivChange).toBeCloseTo(0, 12);
  });

  test("measures from the earlier reading after a fall or no change", () => {
    // 0.30 + 0.05 = 0.35 earlier, so 0.32 is down 0.03.
    const fallen = withLiveQuote(
      { ...item, ivChange: -0.05 },
      quote({ greeks: greeks(0.32) }),
    );
    expect(fallen.ivChange).toBeCloseTo(-0.03, 12);
    // Unchanged at 0.30, so 0.32 is up 0.02.
    const flat = withLiveQuote(
      { ...item, ivChange: 0 },
      quote({ greeks: greeks(0.32) }),
    );
    expect(flat.ivChange).toBeCloseTo(0.02, 12);
  });

  test("without an earlier reading the volatility has no change", () => {
    for (const iv of [0.3, null]) {
      const live = withLiveQuote(
        { ...item, iv, ivChange: null },
        quote({ greeks: greeks(0.35) }),
      );
      expect(live.iv).toBe(0.35);
      expect(live.ivSource).toBeNull();
      expect(live.ivChange).toBeNull();
    }
  });

  test("applying the same quote twice changes nothing more", () => {
    const update = quote({
      bid: 5.5,
      ask: 6,
      last: 6,
      previousClose: 4,
      greeks: greeks(0.35),
    });
    const once = withLiveQuote(item, update);
    const twice = withLiveQuote(once, update);
    expect(twice.ivChange).toBeCloseTo(0.07, 12);
    expect({ ...twice, ivChange: null }).toEqual({ ...once, ivChange: null });
  });

  test("leaves the contract and the quote as they were", () => {
    const contract = structuredClone(item);
    const update = quote({
      bid: 5.5,
      ask: 6,
      last: 6,
      previousClose: 4,
      greeks: greeks(0.35),
    });
    const before = structuredClone(update);
    withLiveQuote(contract, update);
    expect(contract).toEqual(item);
    expect(update).toEqual(before);
  });
});
