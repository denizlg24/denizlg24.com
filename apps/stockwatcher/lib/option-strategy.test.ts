import { describe, expect, test } from "bun:test";
import { blackScholes, greeks, normalCdf, type OptionSide } from "./greeks";
import {
  buildStrategy,
  contractPrice,
  costOf,
  horizonOf,
  type Leg,
  type OptionLeg,
  profitAt,
  type StockLeg,
  type StrategyKey,
  strategies,
  summarise,
  valueAt,
} from "./option-strategy";
import type { MarketInputs } from "./options-analytics";
import type { OptionContract } from "./options-types";

const DAY = 86_400_000;
const NEAR = "2027-02-19";
const LATER = "2027-04-16";
const NEAR_SETTLEMENT = Date.UTC(2027, 1, 19, 21);
const LATER_SETTLEMENT = Date.UTC(2027, 3, 16, 21);
const AT = NEAR_SETTLEMENT - 45 * DAY;
const inputs: MarketInputs = {
  spot: 100,
  at: AT,
  rate: 0.04,
  dividendYield: 0.01,
};
const IV = 0.25;

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Expected a value");
  return value;
}

const years = (settlement: number, at: number) =>
  (settlement - at) / (365 * DAY);

const option = (
  kind: OptionSide,
  quantity: number,
  strike: number,
  price: number,
  overrides: Partial<OptionLeg> = {},
): OptionLeg => ({
  kind,
  quantity,
  strike,
  expiry: NEAR,
  price,
  iv: IV,
  ...overrides,
});

const stock = (quantity: number, price: number): StockLeg => ({
  kind: "stock",
  quantity,
  price,
});

function expectBreakevens(legs: readonly Leg[], expected: readonly number[]) {
  const { breakevens } = summarise(legs, inputs);
  expect(breakevens).toHaveLength(expected.length);
  expected.forEach((price, index) => {
    expect(breakevens[index]).toBeCloseTo(price, 2);
  });
}

describe("costOf", () => {
  test("is a hundred shares per contract at the price paid", () => {
    expect(costOf([option("call", 1, 100, 5)])).toBeCloseTo(500, 8);
    expect(costOf([option("put", 3, 100, 1.25)])).toBeCloseTo(375, 8);
  });

  test("is negative for a credit", () => {
    // Short 90 put at 1.50, long 85 put at 0.50, twice.
    expect(
      costOf([option("put", -2, 90, 1.5), option("put", 2, 85, 0.5)]),
    ).toBeCloseTo(-200, 8);
  });

  test("counts stock in lots of a hundred shares", () => {
    expect(costOf([stock(2, 101.5), option("call", -2, 110, 2)])).toBeCloseTo(
      20_300 - 400,
      8,
    );
  });

  test("is zero without legs", () => {
    expect(costOf([])).toBe(0);
  });
});

describe("horizonOf", () => {
  test("is the earliest option expiry, whatever the order", () => {
    const near = option("call", -1, 100, 3);
    const later = option("call", 1, 100, 5, { expiry: LATER });
    expect(horizonOf([near, later])).toBe(NEAR);
    expect(horizonOf([later, stock(1, 100), near])).toBe(NEAR);
  });

  test("is null with only stock", () => {
    expect(horizonOf([stock(1, 100)])).toBeNull();
  });
});

describe("valueAt", () => {
  test("is intrinsic value at settlement and after it", () => {
    for (const when of [NEAR_SETTLEMENT, NEAR_SETTLEMENT + 30 * DAY]) {
      expect(
        valueAt([option("call", 2, 100, 5)], 107, when, inputs),
      ).toBeCloseTo(1_400, 6);
      expect(
        valueAt([option("call", 2, 100, 5)], 93, when, inputs),
      ).toBeCloseTo(0, 6);
      expect(
        valueAt([option("put", -1, 100, 5)], 93, when, inputs),
      ).toBeCloseTo(-700, 6);
    }
  });

  test("is the Black-Scholes value before settlement", () => {
    const when = NEAR_SETTLEMENT - 20 * DAY;
    for (const kind of ["call", "put"] as const) {
      const expected =
        blackScholes(kind, 104, 100, IV, 20 / 365, 0.04, 0.01) * 300;
      expect(valueAt([option(kind, 3, 100, 5)], 104, when, inputs)).toBeCloseTo(
        expected,
        4,
      );
    }
  });

  test("still carries time value a few hours before settlement on expiry day", () => {
    const when = NEAR_SETTLEMENT - 6 * 3_600_000;
    expect(valueAt([option("call", 1, 100, 5)], 100, when, inputs)).toBeCloseTo(
      blackScholes("call", 100, 100, IV, 0.25 / 365, 0.04, 0.01) * 100,
      4,
    );
  });

  test("settles each leg on its own expiry", () => {
    const legs = [
      option("call", -1, 100, 3),
      option("call", 1, 100, 5, { expiry: LATER }),
    ];
    const T = years(LATER_SETTLEMENT, NEAR_SETTLEMENT);
    expect(valueAt(legs, 103, NEAR_SETTLEMENT, inputs)).toBeCloseTo(
      blackScholes("call", 103, 100, IV, T, 0.04, 0.01) * 100 - 300,
      4,
    );
  });

  test("holds a leg without a volatility at intrinsic value", () => {
    expect(
      valueAt([option("call", 1, 100, 5, { iv: null })], 104, AT, inputs),
    ).toBeCloseTo(400, 6);
  });

  test("moves a long option with a volatility shift, and a short one against it", () => {
    for (const kind of ["call", "put"] as const) {
      const long = [option(kind, 1, 100, 5)];
      const short = [option(kind, -1, 100, 5)];
      const base = valueAt(long, 100, AT, inputs);
      expect(valueAt(long, 100, AT, inputs, 0.05)).toBeGreaterThan(base);
      expect(valueAt(long, 100, AT, inputs, -0.05)).toBeLessThan(base);
      expect(valueAt(short, 100, AT, inputs, 0.05)).toBeLessThan(-base);
    }
  });

  test("does not let a volatility shift touch settled options or stock", () => {
    expect(
      valueAt([option("call", 1, 100, 5)], 107, NEAR_SETTLEMENT, inputs, 0.1),
    ).toBeCloseTo(700, 6);
    expect(valueAt([stock(1, 90)], 107, AT, inputs, 0.1)).toBeCloseTo(
      10_700,
      6,
    );
  });

  test("values stock at the price, a hundred shares to the lot", () => {
    expect(valueAt([stock(2, 90)], 107.5, AT, inputs)).toBeCloseTo(21_500, 6);
    expect(valueAt([stock(-1, 90)], 107.5, AT, inputs)).toBeCloseTo(-10_750, 6);
  });
});

describe("profitAt", () => {
  test("is the value less what it cost", () => {
    const legs = [stock(1, 100), option("call", -1, 110, 2)];
    // 115: stock 11,500, short call −500, cost 9,800.
    expect(profitAt(legs, 115, NEAR_SETTLEMENT, inputs)).toBeCloseTo(1_200, 6);
    // 90: stock 9,000, call expires worthless.
    expect(profitAt(legs, 90, NEAR_SETTLEMENT, inputs)).toBeCloseTo(-800, 6);
  });

  test("agrees with valueAt and costOf before expiry too", () => {
    const legs = [option("call", 1, 100, 5), option("put", 1, 95, 2)];
    expect(profitAt(legs, 98, AT, inputs, 0.03)).toBeCloseTo(
      valueAt(legs, 98, AT, inputs, 0.03) - costOf(legs),
      6,
    );
  });
});

describe("summarise with every leg in one expiry", () => {
  /** Amounts worked out by hand from the payoff at expiry; null is unlimited. */
  const textbook: {
    name: string;
    legs: Leg[];
    cost: number;
    maxProfit: number | null;
    maxLoss: number | null;
    breakevens: number[];
  }[] = [
    {
      name: "long call",
      legs: [option("call", 1, 100, 5)],
      cost: 500,
      maxProfit: null,
      maxLoss: -500,
      breakevens: [105],
    },
    {
      name: "long put",
      legs: [option("put", 1, 100, 4)],
      cost: 400,
      maxProfit: 9_600,
      maxLoss: -400,
      breakevens: [96],
    },
    {
      name: "short naked call",
      legs: [option("call", -1, 100, 5)],
      cost: -500,
      maxProfit: 500,
      maxLoss: null,
      breakevens: [105],
    },
    {
      name: "short put",
      legs: [option("put", -1, 100, 4)],
      cost: -400,
      maxProfit: 400,
      maxLoss: -9_600,
      breakevens: [96],
    },
    {
      name: "bull call spread",
      legs: [option("call", 1, 100, 6), option("call", -1, 110, 2)],
      cost: 400,
      maxProfit: 600,
      maxLoss: -400,
      breakevens: [104],
    },
    {
      name: "bear put spread",
      legs: [option("put", 1, 100, 5), option("put", -1, 90, 1.5)],
      cost: 350,
      maxProfit: 650,
      maxLoss: -350,
      breakevens: [96.5],
    },
    {
      name: "bull put spread",
      legs: [option("put", -1, 95, 2.5), option("put", 1, 90, 1)],
      cost: -150,
      maxProfit: 150,
      maxLoss: -350,
      breakevens: [93.5],
    },
    {
      name: "iron condor",
      legs: [
        option("put", 1, 85, 0.5),
        option("put", -1, 90, 1.5),
        option("call", -1, 110, 1.6),
        option("call", 1, 115, 0.6),
      ],
      cost: -200,
      maxProfit: 200,
      maxLoss: -300,
      breakevens: [88, 112],
    },
    {
      name: "iron condor with a wider put wing",
      legs: [
        option("put", 1, 80, 0.5),
        option("put", -1, 90, 1.5),
        option("call", -1, 110, 1.6),
        option("call", 1, 115, 0.6),
      ],
      cost: -200,
      maxProfit: 200,
      maxLoss: -800,
      breakevens: [88, 112],
    },
    {
      name: "long straddle",
      legs: [option("call", 1, 100, 5), option("put", 1, 100, 4)],
      cost: 900,
      maxProfit: null,
      maxLoss: -900,
      breakevens: [91, 109],
    },
    {
      name: "call butterfly",
      legs: [
        option("call", 1, 95, 7),
        option("call", -2, 100, 4),
        option("call", 1, 105, 2),
      ],
      cost: 100,
      maxProfit: 400,
      maxLoss: -100,
      breakevens: [96, 104],
    },
    {
      name: "one by two call ratio",
      // Peaks at 110 with 900, then loses a share for every share gained: 119.
      legs: [option("call", 1, 100, 5), option("call", -2, 110, 2)],
      cost: 100,
      maxProfit: 900,
      maxLoss: null,
      breakevens: [101, 119],
    },
    {
      name: "covered call",
      legs: [stock(1, 100), option("call", -1, 110, 2)],
      cost: 9_800,
      maxProfit: 1_200,
      maxLoss: -9_800,
      breakevens: [98],
    },
    {
      name: "protective put",
      legs: [stock(1, 100), option("put", 1, 95, 2)],
      cost: 10_200,
      maxProfit: null,
      maxLoss: -700,
      breakevens: [102],
    },
    {
      name: "collar",
      legs: [
        stock(1, 100),
        option("put", 1, 95, 2),
        option("call", -1, 110, 1.5),
      ],
      cost: 10_050,
      maxProfit: 950,
      maxLoss: -550,
      breakevens: [100.5],
    },
  ];

  const expectAmount = (actual: number | null, expected: number | null) => {
    if (expected === null) expect(actual).toBeNull();
    else expect(required(actual)).toBeCloseTo(expected, 2);
  };

  for (const { name, legs, cost, maxProfit, maxLoss, breakevens } of textbook) {
    test(`${name}: cost, extremes and breakevens`, () => {
      const summary = summarise(legs, inputs);
      expect(summary.cost).toBeCloseTo(cost, 6);
      expect(summary.horizon).toBe(NEAR);
      expectAmount(summary.maxProfit, maxProfit);
      expectAmount(summary.maxLoss, maxLoss);
      expectBreakevens(legs, breakevens);
    });
  }

  test("multiplies the money by the contracts and leaves the breakevens", () => {
    const legs = [option("call", 5, 100, 6), option("call", -5, 110, 2)];
    const summary = summarise(legs, inputs);
    expect(required(summary.maxProfit)).toBeCloseTo(3_000, 2);
    expect(required(summary.maxLoss)).toBeCloseTo(-2_000, 2);
    expectBreakevens(legs, [104]);
  });

  test("does not depend on the order of the legs", () => {
    const { legs } = required(
      textbook.find((item) => item.name === "iron condor"),
    );
    const forward = summarise(legs, inputs);
    const backward = summarise([...legs].reverse(), inputs);
    expect(required(backward.maxProfit)).toBeCloseTo(200, 2);
    expect(required(backward.maxLoss)).toBeCloseTo(-300, 2);
    expect(backward.breakevens).toHaveLength(forward.breakevens.length);
  });

  test("a leg short against its own twin leaves nothing at stake", () => {
    const summary = summarise(
      [option("call", 1, 100, 5), option("call", -1, 100, 5)],
      inputs,
    );
    expect(required(summary.maxProfit)).toBeCloseTo(0, 6);
    expect(required(summary.maxLoss)).toBeCloseTo(0, 6);
  });
});

describe("summarise for a calendar", () => {
  const priced = (settlement: number) =>
    blackScholes("call", 100, 100, IV, years(settlement, AT), 0.04, 0.01);
  const legs = [
    option("call", -1, 100, priced(NEAR_SETTLEMENT)),
    option("call", 1, 100, priced(LATER_SETTLEMENT), { expiry: LATER }),
  ];
  const debit = (priced(LATER_SETTLEMENT) - priced(NEAR_SETTLEMENT)) * 100;
  const summary = summarise(legs, inputs);

  test("is judged at the near expiry", () => {
    expect(summary.horizon).toBe(NEAR);
    expect(summary.cost).toBeCloseTo(debit, 6);
  });

  test("has a limited profit, no less than at the strike", () => {
    const atStrike =
      blackScholes(
        "call",
        100,
        100,
        IV,
        years(LATER_SETTLEMENT, NEAR_SETTLEMENT),
        0.04,
        0.01,
      ) *
        100 -
      debit;
    const maxProfit = required(summary.maxProfit);
    expect(maxProfit).toBeGreaterThan(atStrike * 0.99);
    expect(maxProfit).toBeLessThan(atStrike * 1.1);
  });

  test("loses at most about the debit", () => {
    // Far below the strike both calls are worthless, so the whole debit goes.
    const maxLoss = required(summary.maxLoss);
    expect(Math.abs(maxLoss / -debit - 1)).toBeLessThan(0.05);
  });

  test("breaks even on both sides of the strike", () => {
    expect(summary.breakevens).toHaveLength(2);
    const [low, high] = summary.breakevens;
    expect(low).toBeLessThan(100);
    expect(high).toBeGreaterThan(100);
    for (const price of summary.breakevens) {
      expect(
        Math.abs(profitAt(legs, price, NEAR_SETTLEMENT, inputs)),
      ).toBeLessThan(debit * 0.02);
    }
  });
});

describe("summarise probabilityOfProfit", () => {
  const T = years(NEAR_SETTLEMENT, AT);
  /** Lognormal N(d2): the chance of finishing above a price. */
  const above = (price: number, vol: number) =>
    normalCdf(
      (Math.log(100 / price) + (0.04 - 0.01 - (vol * vol) / 2) * T) /
        (vol * Math.sqrt(T)),
    );
  const chanceOf = (legs: readonly Leg[], oddsIv?: number | null) =>
    summarise(legs, inputs, oddsIv).probabilityOfProfit;

  test("of a long call is the chance of finishing above its breakeven", () => {
    expect(required(chanceOf([option("call", 1, 100, 4)]))).toBeCloseTo(
      above(104, IV),
      2,
    );
  });

  test("of an iron condor is the chance of finishing between its breakevens", () => {
    const legs = [
      option("put", 1, 85, 0.5),
      option("put", -1, 90, 1.5),
      option("call", -1, 110, 1.6),
      option("call", 1, 115, 0.6),
    ];
    expect(required(chanceOf(legs))).toBeCloseTo(
      above(88, IV) - above(112, IV),
      2,
    );
  });

  test("uses the volatility given for the odds", () => {
    expect(required(chanceOf([option("call", 1, 100, 4)], 0.5))).toBeCloseTo(
      above(104, 0.5),
      2,
    );
    expect(
      required(chanceOf([option("call", 1, 100, 4, { iv: null })], 0.4)),
    ).toBeCloseTo(above(104, 0.4), 2);
  });

  test("rises as an iron condor's short strikes widen for the same credit", () => {
    const condor = (shortPut: number, shortCall: number) => [
      option("put", 1, shortPut - 5, 0.5),
      option("put", -1, shortPut, 1.5),
      option("call", -1, shortCall, 1.5),
      option("call", 1, shortCall + 5, 0.5),
    ];
    const tight = required(chanceOf(condor(95, 105)));
    const wide = required(chanceOf(condor(88, 112)));
    expect(tight).toBeGreaterThan(0);
    expect(wide).toBeGreaterThan(tight);
    expect(wide).toBeLessThan(1);
  });

  test("of an option bought and the same one sold add up to one", () => {
    for (const kind of ["call", "put"] as const) {
      for (const strike of [90, 100, 110]) {
        const long = required(chanceOf([option(kind, 1, strike, 4)]));
        const short = required(chanceOf([option(kind, -1, strike, 4)]));
        expect(long).toBeGreaterThanOrEqual(0);
        expect(long).toBeLessThanOrEqual(1);
        expect(long + short).toBeCloseTo(1, 2);
      }
    }
  });

  test("is null when no volatility is known", () => {
    expect(chanceOf([option("call", 1, 100, 4, { iv: null })])).toBeNull();
    expect(
      chanceOf([
        option("call", 1, 100, 4, { iv: null }),
        option("call", -1, 110, 1, { iv: null }),
      ]),
    ).toBeNull();
  });
});

describe("summarise greeks", () => {
  const T = years(NEAR_SETTLEMENT, AT);

  test("stock is a hundred deltas a lot and nothing else", () => {
    const net = summarise([stock(2, 95)], inputs).greeks;
    expect(net.delta).toBeCloseTo(200, 8);
    expect(net.gamma).toBeCloseTo(0, 8);
    expect(net.theta).toBeCloseTo(0, 8);
    expect(net.vega).toBeCloseTo(0, 8);
  });

  test("a long call gains with price and volatility and loses with time", () => {
    const net = summarise([option("call", 1, 100, 4)], inputs).greeks;
    expect(net.delta).toBeGreaterThan(0);
    expect(net.gamma).toBeGreaterThan(0);
    expect(net.theta).toBeLessThan(0);
    expect(net.vega).toBeGreaterThan(0);
  });

  test("cover the whole position, a hundred shares a contract", () => {
    const perShare = required(greeks("call", 100, 105, IV, T, 0.04, 0.01));
    const net = summarise([option("call", 3, 105, 2)], inputs).greeks;
    for (const key of ["delta", "gamma", "theta", "vega"] as const) {
      expect(net[key]).toBeCloseTo(perShare[key] * 300, 4);
    }
  });

  test("sold is the exact negative of bought", () => {
    for (const kind of ["call", "put"] as const) {
      const long = summarise([option(kind, 2, 105, 4)], inputs).greeks;
      const short = summarise([option(kind, -2, 105, 4)], inputs).greeks;
      for (const key of ["delta", "gamma", "theta", "vega"] as const) {
        expect(short[key]).toBeCloseTo(-long[key], 10);
      }
    }
  });

  test("add up across legs", () => {
    const legs: Leg[] = [
      stock(1, 100),
      option("put", 1, 95, 2),
      option("call", -1, 110, 1.5),
    ];
    const net = summarise(legs, inputs).greeks;
    const each = legs.map((leg) => summarise([leg], inputs).greeks);
    for (const key of ["delta", "gamma", "theta", "vega"] as const) {
      expect(net[key]).toBeCloseTo(
        each.reduce((sum, item) => sum + item[key], 0),
        6,
      );
    }
  });
});

describe("contractPrice", () => {
  test("is the midpoint, else the last trade, else null", () => {
    expect(contractPrice({ mid: 2.5, last: 2.8 })).toBe(2.5);
    expect(contractPrice({ mid: null, last: 2.8 })).toBe(2.8);
    expect(contractPrice({ mid: null, last: null })).toBeNull();
  });
});

describe("buildStrategy", () => {
  const strikesBy = (step: number) =>
    Array.from({ length: 80 / step + 1 }, (_, index) => 60 + index * step);

  function contract(
    side: OptionSide,
    strike: number,
    spot: number,
    expiry: string,
    settlement: number,
  ): OptionContract {
    const T = years(settlement, AT);
    const mid = blackScholes(side, spot, strike, IV, T, 0.04, 0.01);
    return {
      contract: `TEST-${expiry}-${side}-${strike}`,
      side,
      strike,
      expiry,
      bid: mid * 0.99,
      ask: mid * 1.01,
      mid,
      last: mid * 1.02,
      change: null,
      changePercent: null,
      volume: 100,
      openInterest: 1_000,
      ratio: 0.1,
      premium: mid * 1.02 * 100 * 100,
      iv: IV,
      ivSource: "mid",
      greeks: greeks(side, spot, strike, IV, T, 0.04, 0.01),
      lastTrade: null,
      ivChange: null,
      openInterestChange: null,
    };
  }

  const chain = (
    spot: number,
    strikes: readonly number[],
    expiry = NEAR,
    settlement = NEAR_SETTLEMENT,
  ) =>
    strikes.flatMap((strike) =>
      (["call", "put"] as const).map((side) =>
        contract(side, strike, spot, expiry, settlement),
      ),
    );

  const later = (spot: number, strikes: readonly number[]) =>
    chain(spot, strikes, LATER, LATER_SETTLEMENT);

  const isOption = (leg: Leg): leg is OptionLeg => leg.kind !== "stock";
  const isStock = (leg: Leg): leg is StockLeg => leg.kind === "stock";

  /** "+1 call", "-2 call", … from the lowest strike up, puts first at a tie. */
  const shapeOf = (legs: readonly Leg[]) =>
    legs
      .filter(isOption)
      .sort(
        (a, b) =>
          a.strike - b.strike ||
          (a.kind === b.kind
            ? b.quantity - a.quantity
            : a.kind === "put"
              ? -1
              : 1),
      )
      .map(
        (leg) => `${leg.quantity > 0 ? "+" : ""}${leg.quantity} ${leg.kind}`,
      );

  const strikesOf = (legs: readonly Leg[]) =>
    legs
      .filter(isOption)
      .map((leg) => leg.strike)
      .sort((a, b) => a - b);

  const STEP = 2.5;
  const strikes = strikesBy(STEP);

  for (const spot of [100, 101.3]) {
    const contracts = chain(spot, strikes);
    const build = (key: StrategyKey) =>
      required(buildStrategy(key, spot, contracts, later(spot, strikesBy(5))));

    describe(`on a chain around ${spot}`, () => {
      test("builds every listed strategy from priced contracts of the chain", () => {
        for (const { key } of strategies) {
          const legs = build(key);
          expect(legs.length).toBeGreaterThan(0);
          for (const leg of legs.filter(isOption)) {
            const settlement =
              leg.expiry === NEAR ? NEAR_SETTLEMENT : LATER_SETTLEMENT;
            expect(leg.iv).toBe(IV);
            expect(leg.price).toBeCloseTo(
              blackScholes(
                leg.kind,
                spot,
                leg.strike,
                IV,
                years(settlement, AT),
                0.04,
                0.01,
              ),
              8,
            );
            if (key !== "calendar") expect(leg.expiry).toBe(NEAR);
          }
        }
      });

      test("long call and long put buy one option", () => {
        expect(shapeOf(build("long-call"))).toEqual(["+1 call"]);
        expect(shapeOf(build("long-put"))).toEqual(["+1 put"]);
      });

      test("bull call spread buys the lower call and sells the higher", () => {
        const legs = build("bull-call");
        expect(shapeOf(legs)).toEqual(["+1 call", "-1 call"]);
        const [low, high] = strikesOf(legs);
        expect(low).toBeLessThan(high);
        expect(costOf(legs)).toBeGreaterThan(0);
      });

      test("bear put spread buys the higher put and sells the lower", () => {
        const legs = build("bear-put");
        expect(shapeOf(legs)).toEqual(["-1 put", "+1 put"]);
        const [low, high] = strikesOf(legs);
        expect(low).toBeLessThan(high);
        expect(costOf(legs)).toBeGreaterThan(0);
      });

      test("bull put spread sells the higher put for a credit", () => {
        const legs = build("bull-put");
        expect(shapeOf(legs)).toEqual(["+1 put", "-1 put"]);
        const [low, high] = strikesOf(legs);
        expect(low).toBeLessThan(high);
        expect(costOf(legs)).toBeLessThan(0);
      });

      test("bear call spread sells the lower call for a credit", () => {
        const legs = build("bear-call");
        expect(shapeOf(legs)).toEqual(["-1 call", "+1 call"]);
        const [low, high] = strikesOf(legs);
        expect(low).toBeLessThan(high);
        expect(costOf(legs)).toBeLessThan(0);
      });

      test("straddle buys both sides at one strike near the money", () => {
        const legs = build("straddle");
        expect(shapeOf(legs)).toEqual(["+1 put", "+1 call"]);
        const [put, call] = strikesOf(legs);
        expect(put).toBe(call);
        expect(Math.abs(put - spot)).toBeLessThanOrEqual(STEP);
      });

      test("strangle buys a put below spot and a call above it", () => {
        const legs = build("strangle");
        expect(shapeOf(legs)).toEqual(["+1 put", "+1 call"]);
        const [put, call] = strikesOf(legs);
        expect(put).toBeLessThan(spot);
        expect(call).toBeGreaterThan(spot);
      });

      test("iron condor sells either side of spot inside its wings", () => {
        const legs = build("iron-condor");
        expect(shapeOf(legs)).toEqual([
          "+1 put",
          "-1 put",
          "-1 call",
          "+1 call",
        ]);
        const [putWing, shortPut, shortCall, callWing] = strikesOf(legs);
        expect(putWing).toBeLessThan(shortPut);
        expect(shortPut).toBeLessThan(spot);
        expect(shortCall).toBeGreaterThan(spot);
        expect(callWing).toBeGreaterThan(shortCall);
        expect(costOf(legs)).toBeLessThan(0);
      });

      test("iron condor risks its wider wing less the credit", () => {
        const legs = build("iron-condor");
        const [putWing, shortPut, shortCall, callWing] = strikesOf(legs);
        const width = Math.max(shortPut - putWing, callWing - shortCall) * 100;
        const credit = -costOf(legs);
        const summary = summarise(legs, { ...inputs, spot });
        expect(required(summary.maxProfit)).toBeCloseTo(credit, 2);
        expect(required(summary.maxLoss)).toBeCloseTo(credit - width, 2);
        expect(summary.breakevens).toHaveLength(2);
      });

      test("iron butterfly sells both sides at one strike near the money", () => {
        const legs = build("iron-butterfly");
        expect(shapeOf(legs)).toEqual([
          "+1 put",
          "-1 put",
          "-1 call",
          "+1 call",
        ]);
        const [putWing, shortPut, shortCall, callWing] = strikesOf(legs);
        expect(shortPut).toBe(shortCall);
        expect(Math.abs(shortPut - spot)).toBeLessThanOrEqual(STEP);
        expect(putWing).toBeLessThan(shortPut);
        expect(callWing).toBeGreaterThan(shortCall);
        expect(costOf(legs)).toBeLessThan(0);
      });

      test("butterfly sells two calls between two bought ones", () => {
        const legs = build("butterfly");
        expect(shapeOf(legs)).toEqual(["+1 call", "-2 call", "+1 call"]);
        const [low, middle, high] = strikesOf(legs);
        expect(low).toBeLessThan(middle);
        expect(middle).toBeLessThan(high);
        expect(costOf(legs)).toBeGreaterThan(0);
      });

      test("butterfly wings are the same width", () => {
        const [low, middle, high] = strikesOf(build("butterfly"));
        expect(high - middle).toBeCloseTo(middle - low, 8);
      });

      test("calendar sells the near call and buys the nearest later strike", () => {
        const legs = build("calendar").filter(isOption);
        expect(legs).toHaveLength(2);
        const near = required(legs.find((leg) => leg.expiry === NEAR));
        const far = required(legs.find((leg) => leg.expiry === LATER));
        expect(near).toMatchObject({ kind: "call", quantity: -1 });
        expect(far).toMatchObject({ kind: "call", quantity: 1 });
        const nearest = Math.min(
          ...strikesBy(5).map((strike) => Math.abs(strike - near.strike)),
        );
        expect(Math.abs(far.strike - near.strike)).toBeCloseTo(nearest, 8);
        expect(costOf(legs)).toBeGreaterThan(0);
      });

      test("covered call sells a call above spot against a lot", () => {
        const legs = build("covered-call");
        expect(legs.filter(isStock)).toEqual([stock(1, spot)]);
        expect(shapeOf(legs)).toEqual(["-1 call"]);
        expect(strikesOf(legs)[0]).toBeGreaterThan(spot);
      });

      test("short put sells a put below spot", () => {
        const legs = build("cash-put");
        expect(legs.filter(isStock)).toEqual([]);
        expect(shapeOf(legs)).toEqual(["-1 put"]);
        expect(strikesOf(legs)[0]).toBeLessThan(spot);
      });

      test("protective put buys a put under a lot", () => {
        const legs = build("protective-put");
        expect(legs.filter(isStock)).toEqual([stock(1, spot)]);
        expect(shapeOf(legs)).toEqual(["+1 put"]);
        expect(required(summarise(legs, inputs).maxLoss)).toBeGreaterThan(
          -spot * 100,
        );
      });

      test("collar buys a put and sells a higher call around a lot", () => {
        const legs = build("collar");
        expect(legs.filter(isStock)).toEqual([stock(1, spot)]);
        expect(shapeOf(legs)).toEqual(["+1 put", "-1 call"]);
        const [put, call] = strikesOf(legs);
        expect(put).toBeLessThan(call);
        const summary = summarise(legs, { ...inputs, spot });
        expect(summary.maxProfit).not.toBeNull();
        expect(summary.maxLoss).not.toBeNull();
      });
    });
  }

  test("prices a leg at its last trade without a midpoint", () => {
    const contracts = chain(100, strikes).map((item) => ({
      ...item,
      bid: null,
      ask: null,
      mid: null,
    }));
    const [leg] = required(buildStrategy("long-call", 100, contracts)).filter(
      isOption,
    );
    const source = required(
      contracts.find(
        (item) => item.side === "call" && item.strike === leg.strike,
      ),
    );
    expect(leg.price).toBe(required(source.last));
  });

  test("is null for every strategy on an empty chain", () => {
    for (const { key } of strategies) {
      expect(buildStrategy(key, 100, [])).toBeNull();
      expect(buildStrategy(key, 100, [], [])).toBeNull();
    }
  });

  test("is null for every strategy when no contract has a price", () => {
    const unpriced = (contracts: readonly OptionContract[]) =>
      contracts.map((item) => ({ ...item, mid: null, last: null }));
    for (const { key } of strategies) {
      expect(
        buildStrategy(
          key,
          100,
          unpriced(chain(100, strikes)),
          unpriced(later(100, strikes)),
        ),
      ).toBeNull();
    }
  });

  test("is null for a calendar without a later expiry", () => {
    expect(buildStrategy("calendar", 100, chain(100, strikes))).toBeNull();
    expect(buildStrategy("calendar", 100, chain(100, strikes), [])).toBeNull();
  });

  describe("on a chain with only one side priced", () => {
    const calls = chain(100, strikes).filter((item) => item.side === "call");
    const puts = chain(100, strikes).filter((item) => item.side === "put");

    for (const key of [
      "long-put",
      "bear-put",
      "bull-put",
      "straddle",
      "strangle",
      "iron-condor",
      "iron-butterfly",
      "cash-put",
      "protective-put",
      "collar",
    ] as const) {
      test(`${key} is null without puts`, () => {
        expect(buildStrategy(key, 100, calls)).toBeNull();
      });
    }

    for (const key of [
      "long-call",
      "bull-call",
      "bear-call",
      "butterfly",
      "covered-call",
    ] as const) {
      test(`${key} is built without puts, null without calls`, () => {
        expect(buildStrategy(key, 100, puts)).toBeNull();
        expect(buildStrategy(key, 100, calls)).not.toBeNull();
      });
    }

    for (const key of [
      "long-put",
      "bear-put",
      "bull-put",
      "cash-put",
      "protective-put",
    ] as const) {
      test(`${key} is built without calls`, () => {
        expect(buildStrategy(key, 100, puts)).not.toBeNull();
      });
    }
  });

  test("is null when a spread has only one strike to work with", () => {
    for (const key of [
      "bull-call",
      "bear-put",
      "bull-put",
      "bear-call",
      "iron-condor",
      "iron-butterfly",
      "butterfly",
    ] as const) {
      expect(buildStrategy(key, 100, chain(100, [100]))).toBeNull();
    }
  });
});
