import { describe, expect, test } from "bun:test";
import {
  blackScholes,
  bsDelta,
  constantMaturityIv,
  flowIv,
  type Greeks,
  gammaExposure,
  greeks,
  impliedVol,
  isUnusual,
  ivRank,
  maxPain,
  moneyness,
  normalCdf,
  normalPdf,
  type OptionSide,
  treasuryRate,
  unusualContracts,
} from "./greeks";

const sides: OptionSide[] = ["call", "put"];

const referencePdf = (x: number) =>
  Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

/** Series Φ(x) = ½ + φ(x)·Σ x^(2n+1)/(1·3·5···(2n+1)). */
function referenceCdf(x: number): number {
  if (x > 8) return 1;
  if (x < -8) return 0;
  let term = x;
  let sum = x;
  for (let n = 1; n < 400; n++) {
    term *= (x * x) / (2 * n + 1);
    sum += term;
  }
  return 0.5 + referencePdf(x) * sum;
}

/** Textbook Black-Scholes-Merton, so the module is never checked against itself. */
function referencePrice(
  side: OptionSide,
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate: number,
  dividendYield: number,
): number {
  const deviation = vol * Math.sqrt(T);
  const d1 =
    (Math.log(spot / strike) + (rate - dividendYield + (vol * vol) / 2) * T) /
    deviation;
  const d2 = d1 - deviation;
  const sign = side === "call" ? 1 : -1;
  return (
    sign *
    (spot * Math.exp(-dividendYield * T) * referenceCdf(sign * d1) -
      strike * Math.exp(-rate * T) * referenceCdf(sign * d2))
  );
}

function present<T>(value: T | null): T {
  if (value === null) throw new Error("expected a value, got null");
  return value;
}

function expectRelative(actual: number, expected: number, tolerance = 1e-3) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    Math.abs(expected) * tolerance + 1e-6,
  );
}

const scenarios = [
  { spot: 100, strike: 100, vol: 0.2, T: 1, rate: 0.05, q: 0 },
  { spot: 100, strike: 90, vol: 0.3, T: 0.5, rate: 0.04, q: 0.02 },
  { spot: 100, strike: 115, vol: 0.45, T: 0.25, rate: 0.03, q: 0.01 },
  { spot: 480, strike: 500, vol: 0.18, T: 45 / 365, rate: 0.045, q: 0.013 },
];

describe("normal distribution", () => {
  test("the density at zero is one over the root of two pi", () => {
    expect(normalPdf(0)).toBeCloseTo(0.3989423, 6);
  });

  test("the density is symmetric", () => {
    for (const x of [0.5, 1, 2.5])
      expect(normalPdf(-x)).toBeCloseTo(normalPdf(x), 12);
  });

  test("half the mass lies below zero", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
  });

  test("97.5% of the mass lies below 1.96", () => {
    expect(normalCdf(1.96)).toBeCloseTo(0.9750021, 5);
  });

  test("the two tails mirror each other", () => {
    for (const x of [0.1, 0.7, 1.3, 1.96, 3, 6])
      expect(normalCdf(x) + normalCdf(-x)).toBeCloseTo(1, 6);
  });

  test("the cumulative matches its series expansion", () => {
    for (let x = -5; x <= 5; x += 0.25)
      expect(normalCdf(x)).toBeCloseTo(referenceCdf(x), 6);
  });

  test("far tails settle at zero and one", () => {
    expect(normalCdf(-40)).toBeCloseTo(0, 10);
    expect(normalCdf(40)).toBeCloseTo(1, 10);
  });
});

describe("blackScholes", () => {
  test("prices the textbook at-the-money pair", () => {
    expect(blackScholes("call", 100, 100, 0.2, 1, 0.05, 0)).toBeCloseTo(
      10.4506,
      3,
    );
    expect(blackScholes("put", 100, 100, 0.2, 1, 0.05, 0)).toBeCloseTo(
      5.5735,
      3,
    );
  });

  test("matches the closed form with a dividend yield", () => {
    for (const { spot, strike, vol, T, rate, q } of scenarios)
      for (const side of sides)
        expect(blackScholes(side, spot, strike, vol, T, rate, q)).toBeCloseTo(
          referencePrice(side, spot, strike, vol, T, rate, q),
          3,
        );
  });

  test("keeps put-call parity with dividends", () => {
    for (const { spot, strike, vol, T, rate, q } of scenarios) {
      const call = blackScholes("call", spot, strike, vol, T, rate, q);
      const put = blackScholes("put", spot, strike, vol, T, rate, q);
      expect(call - put).toBeCloseTo(
        spot * Math.exp(-q * T) - strike * Math.exp(-rate * T),
        3,
      );
    }
  });

  test("a deep in-the-money call is worth its discounted forward", () => {
    expect(blackScholes("call", 100, 10, 0.2, 1, 0.05, 0.02)).toBeCloseTo(
      100 * Math.exp(-0.02) - 10 * Math.exp(-0.05),
      3,
    );
  });

  test("a far out-of-the-money option is worth nothing, never less", () => {
    const price = blackScholes("call", 100, 1000, 0.2, 0.1, 0.05, 0);
    expect(price).toBeGreaterThanOrEqual(0);
    expect(price).toBeCloseTo(0, 6);
  });

  test("is worth its intrinsic value at expiry", () => {
    expect(blackScholes("call", 110, 100, 0.2, 0, 0.05, 0.02)).toBeCloseTo(
      10,
      9,
    );
    expect(blackScholes("put", 110, 100, 0.2, 0, 0.05, 0.02)).toBeCloseTo(0, 9);
    expect(blackScholes("call", 90, 100, 0.2, 0, 0.05, 0.02)).toBeCloseTo(0, 9);
    expect(blackScholes("put", 90, 100, 0.2, 0, 0.05, 0.02)).toBeCloseTo(10, 9);
  });

  test("is worth zero, not NaN, at expiry on the strike", () => {
    for (const side of sides)
      expect(blackScholes(side, 100, 100, 0.2, 0, 0.05, 0)).toBeCloseTo(0, 9);
  });
});

describe("bsDelta", () => {
  test("is the slope of the price against spot", () => {
    const h = 0.01;
    for (const { spot, strike, vol, T, rate, q } of scenarios)
      for (const side of sides) {
        const slope =
          (referencePrice(side, spot + h, strike, vol, T, rate, q) -
            referencePrice(side, spot - h, strike, vol, T, rate, q)) /
          (2 * h);
        expect(bsDelta(side, spot, strike, vol, T, rate, q)).toBeCloseTo(
          slope,
          5,
        );
      }
  });

  test("stays in 0..1 for calls and -1..0 for puts, expiry included", () => {
    for (const strike of [20, 80, 100, 120, 500])
      for (const T of [0, 1 / 365, 0.5, 5]) {
        const call = bsDelta("call", 100, strike, 0.3, T, 0.04, 0.01);
        const put = bsDelta("put", 100, strike, 0.3, T, 0.04, 0.01);
        expect(call).toBeGreaterThanOrEqual(0);
        expect(call).toBeLessThanOrEqual(1);
        expect(put).toBeGreaterThanOrEqual(-1);
        expect(put).toBeLessThanOrEqual(0);
      }
  });
});

describe("greeks", () => {
  const cases = scenarios.flatMap((scenario) =>
    sides.map((side) => ({ side, ...scenario })),
  );
  type Case = (typeof cases)[number];

  const price = (c: Case, shift: Partial<Omit<Case, "side">> = {}) => {
    const { side, spot, strike, vol, T, rate, q } = { ...c, ...shift };
    return referencePrice(side, spot, strike, vol, T, rate, q);
  };
  const slope = (
    c: Case,
    key: "spot" | "vol" | "T" | "rate",
    h: number,
  ): number =>
    (price(c, { [key]: c[key] + h }) - price(c, { [key]: c[key] - h })) /
    (2 * h);

  const expectGreek = (
    key: keyof Greeks,
    expected: (c: Case) => number,
    tolerance?: number,
  ) => {
    for (const c of cases)
      expectRelative(
        present(greeks(c.side, c.spot, c.strike, c.vol, c.T, c.rate, c.q))[key],
        expected(c),
        tolerance,
      );
  };

  test("delta is the price change per 1.00 of spot", () => {
    expectGreek("delta", (c) => slope(c, "spot", 0.01));
  });

  test("gamma is the delta change per 1.00 of spot", () => {
    const h = 0.05;
    expectGreek(
      "gamma",
      (c) =>
        (price(c, { spot: c.spot + h }) -
          2 * price(c) +
          price(c, { spot: c.spot - h })) /
        (h * h),
    );
  });

  test("theta is the decay over one calendar day", () => {
    expectGreek("theta", (c) => -slope(c, "T", 1e-5) / 365);
  });

  test("vega is the price change per volatility point", () => {
    expectGreek("vega", (c) => slope(c, "vol", 1e-4) * 0.01);
  });

  test("rho is the price change per rate point", () => {
    expectGreek("rho", (c) => slope(c, "rate", 1e-4) * 0.01);
  });

  test("vanna is the delta change per volatility point", () => {
    const h = 0.05;
    const v = 1e-3;
    const deltaAt = (c: Case, vol: number) => slope({ ...c, vol }, "spot", h);
    expectGreek(
      "vanna",
      (c) => ((deltaAt(c, c.vol + v) - deltaAt(c, c.vol - v)) / (2 * v)) * 0.01,
      5e-3,
    );
  });

  test("a call and a put at one strike share a positive gamma and vega", () => {
    for (const { spot, strike, vol, T, rate, q } of scenarios) {
      const call = present(greeks("call", spot, strike, vol, T, rate, q));
      const put = present(greeks("put", spot, strike, vol, T, rate, q));
      expect(call.gamma).toBeGreaterThan(0);
      expect(call.vega).toBeGreaterThan(0);
      expect(put.gamma).toBeCloseTo(call.gamma, 10);
      expect(put.vega).toBeCloseTo(call.vega, 10);
    }
  });

  test("call delta lies in 0..1 and put delta in -1..0", () => {
    for (const strike of [50, 90, 100, 110, 200]) {
      const call = present(greeks("call", 100, strike, 0.3, 0.5, 0.04, 0.01));
      const put = present(greeks("put", 100, strike, 0.3, 0.5, 0.04, 0.01));
      expect(call.delta).toBeGreaterThanOrEqual(0);
      expect(call.delta).toBeLessThanOrEqual(1);
      expect(put.delta).toBeGreaterThanOrEqual(-1);
      expect(put.delta).toBeLessThanOrEqual(0);
    }
  });

  test("unusable inputs give null", () => {
    expect(greeks("call", 100, 100, null, 0.5)).toBeNull();
    expect(greeks("call", 100, 100, 0, 0.5)).toBeNull();
    expect(greeks("call", 100, 100, Number.NaN, 0.5)).toBeNull();
    expect(greeks("call", 100, 100, 0.2, 0)).toBeNull();
    expect(greeks("call", 0, 100, 0.2, 0.5)).toBeNull();
    expect(greeks("call", 100, 0, 0.2, 0.5)).toBeNull();
  });
});

describe("impliedVol", () => {
  test("recovers a call's volatility across strikes and maturities", () => {
    for (const strike of [80, 90, 100, 110, 120])
      for (const T of [0.25, 1, 2])
        for (const vol of [0.2, 0.45, 1.2]) {
          const price = referencePrice("call", 100, strike, vol, T, 0.04, 0.01);
          expect(
            present(impliedVol("call", price, 100, strike, T, 0.04, 0.01)),
          ).toBeCloseTo(vol, 3);
        }
  });

  test("recovers a put's volatility across strikes and maturities", () => {
    for (const strike of [80, 90, 100, 110, 120])
      for (const T of [0.25, 1, 2])
        for (const vol of [0.2, 0.45, 1.2]) {
          const price = referencePrice("put", 100, strike, vol, T, 0, 0);
          expect(
            present(impliedVol("put", price, 100, strike, T, 0, 0)),
          ).toBeCloseTo(vol, 3);
        }
  });

  test("recovers the textbook 20%", () => {
    expect(
      present(impliedVol("call", 10.4506, 100, 100, 1, 0.05, 0)),
    ).toBeCloseTo(0.2, 4);
    expect(
      present(impliedVol("put", 5.5735, 100, 100, 1, 0.05, 0)),
    ).toBeCloseTo(0.2, 4);
  });

  test("recovers a week-to-expiry volatility", () => {
    const T = 7 / 365;
    const price = referencePrice("call", 100, 102, 0.6, T, 0.04, 0);
    expect(
      present(impliedVol("call", price, 100, 102, T, 0.04, 0)),
    ).toBeCloseTo(0.6, 3);
  });

  test("a price below intrinsic has none", () => {
    expect(impliedVol("call", 19, 100, 80, 0.5, 0.05, 0)).toBeNull();
    expect(impliedVol("put", 19, 100, 120, 0.5, 0, 0)).toBeNull();
  });

  test("a zero price has none", () => {
    for (const side of sides)
      expect(impliedVol(side, 0, 100, 100, 0.5, 0.05, 0)).toBeNull();
  });

  test("a call dearer than the share has none", () => {
    expect(impliedVol("call", 101, 100, 100, 1, 0.05, 0)).toBeNull();
  });

  test("a put dearer than its discounted strike has none", () => {
    expect(impliedVol("put", 96, 100, 100, 1, 0.05, 0)).toBeNull();
  });

  test("a price needing a volatility outside 1% to 500% has none", () => {
    for (const vol of [0.005, 6])
      expect(
        impliedVol(
          "call",
          referencePrice("call", 100, 100, vol, 1, 0, 0),
          100,
          100,
          1,
          0,
          0,
        ),
      ).toBeNull();
  });
});

describe("treasuryRate", () => {
  /** Any compounding convention of a par yield falls between ln(1+y) and y. */
  const expectContinuous = (rate: number | null, percent: number) => {
    expect(present(rate)).toBeGreaterThanOrEqual(Math.log(1 + percent / 100));
    expect(present(rate)).toBeLessThan(percent / 100);
  };

  test("turns a par yield in percent into a continuous fraction", () => {
    expectContinuous(treasuryRate({ "1Y": 5 }, 1), 5);
  });

  test("interpolates halfway between two tenors", () => {
    expectContinuous(treasuryRate({ "1Y": 4, "2Y": 5 }, 1.5), 4.5);
  });

  test("reads month tenors as fractions of a year", () => {
    expectContinuous(treasuryRate({ "3M": 3, "6M": 5, "1Y": 7 }, 0.5), 5);
  });

  test("is flat beyond the first and last tenor", () => {
    const yields = { "3M": 3, "1Y": 4, "10Y": 5 };
    expect(present(treasuryRate(yields, 0.01))).toBeCloseTo(
      present(treasuryRate(yields, 0.25)),
      10,
    );
    expect(present(treasuryRate(yields, 40))).toBeCloseTo(
      present(treasuryRate(yields, 10)),
      10,
    );
  });

  test("does not depend on the order the tenors are listed in", () => {
    expect(
      present(treasuryRate({ "10Y": 5, "3M": 3, "1Y": 4 }, 0.6)),
    ).toBeCloseTo(
      present(treasuryRate({ "3M": 3, "1Y": 4, "10Y": 5 }, 0.6)),
      12,
    );
  });

  test("is null without yields", () => {
    expect(treasuryRate({}, 1)).toBeNull();
  });
});

describe("maxPain", () => {
  // Payout per share at 90: puts 5·10 + 10·20 = 250
  // at 100: call 10·10 + put 10·10 = 200
  // at 110: calls 10·20 + 5·10 = 250
  const chain = [
    { side: "call" as const, strike: 90, openInterest: 10 },
    { side: "call" as const, strike: 100, openInterest: 5 },
    { side: "call" as const, strike: 110, openInterest: 20 },
    { side: "put" as const, strike: 90, openInterest: 20 },
    { side: "put" as const, strike: 100, openInterest: 5 },
    { side: "put" as const, strike: 110, openInterest: 10 },
  ];

  test("is the strike with the smallest total payout", () => {
    expect(maxPain(chain)).toBe(100);
  });

  test("does not depend on the order of the contracts", () => {
    expect(maxPain([...chain].reverse())).toBe(100);
  });

  test("heavy put interest pulls it up to the put strike", () => {
    // 90: 10 + 50·20 = 1010; 100: 10 + 50·10 = 510; 110: 20 + 10 = 30
    expect(
      maxPain([
        { side: "call", strike: 90, openInterest: 1 },
        { side: "call", strike: 100, openInterest: 1 },
        { side: "put", strike: 100, openInterest: 1 },
        { side: "put", strike: 110, openInterest: 50 },
      ]),
    ).toBe(110);
  });

  test("heavy call interest pulls it down to the call strike", () => {
    // 90: 1·10 + 1·20 = 30; 100: 50·10 + 1·10 = 510; 110: 50·20 + 1·10 = 1010
    expect(
      maxPain([
        { side: "call", strike: 90, openInterest: 50 },
        { side: "call", strike: 100, openInterest: 1 },
        { side: "put", strike: 100, openInterest: 1 },
        { side: "put", strike: 110, openInterest: 1 },
      ]),
    ).toBe(90);
  });

  test("contracts with unknown open interest do not move it", () => {
    expect(
      maxPain([...chain, { side: "put", strike: 110, openInterest: null }]),
    ).toBe(100);
  });

  test("is null for an empty chain", () => {
    expect(maxPain([])).toBeNull();
  });
});

describe("gammaExposure", () => {
  // Shares per 1.00 move = gamma · OI · 100; a 1% move of 50 is 0.50; each share is 50.
  const call = {
    side: "call" as const,
    strike: 50,
    openInterest: 1000,
    gamma: 0.02,
  }; // 0.02 · 1000 · 100 · 0.5 · 50 = 50 000
  const put = {
    side: "put" as const,
    strike: 50,
    openInterest: 500,
    gamma: 0.03,
  }; // 0.03 · 500 · 100 · 0.5 · 50 = 37 500
  const total = (rows: { net: number }[]) =>
    rows.reduce((sum, row) => sum + row.net, 0);

  test("nets positive calls against negative puts at each strike", () => {
    const rows = gammaExposure([call, put], 50);
    expect(rows).toHaveLength(1);
    expect(rows[0].strike).toBe(50);
    expect(rows[0].call).toBeCloseTo(50_000, 4);
    expect(rows[0].put).toBeCloseTo(-37_500, 4);
    expect(rows[0].net).toBeCloseTo(12_500, 4);
  });

  test("keeps strikes apart", () => {
    const rows = gammaExposure([call, { ...put, strike: 45 }], 50);
    expect(rows.find((row) => row.strike === 50)?.net).toBeCloseTo(50_000, 4);
    expect(rows.find((row) => row.strike === 45)?.net).toBeCloseTo(-37_500, 4);
  });

  test("adds up contracts of one side at the same strike", () => {
    expect(total(gammaExposure([call, call], 50))).toBeCloseTo(100_000, 4);
  });

  test("scales with a custom contract multiplier", () => {
    expect(total(gammaExposure([call], 50, 10))).toBeCloseTo(5_000, 4);
  });

  test("zero open interest adds nothing", () => {
    expect(
      total(gammaExposure([call, { ...put, openInterest: 0 }], 50)),
    ).toBeCloseTo(50_000, 4);
    expect(total(gammaExposure([{ ...call, openInterest: 0 }], 50))).toBe(0);
  });

  test("leaves out contracts without a gamma or open interest", () => {
    expect(
      gammaExposure(
        [
          { ...call, gamma: null },
          { ...put, openInterest: null },
        ],
        50,
      ),
    ).toEqual([]);
  });

  test("is empty for an empty chain", () => {
    expect(gammaExposure([], 50)).toEqual([]);
  });
});

describe("ivRank", () => {
  const daily = (ivs: number[], start = "2026-01-01") =>
    ivs.map((iv, index) => ({
      date: new Date(Date.parse(start) + index * 86_400_000)
        .toISOString()
        .slice(0, 10),
      iv,
    }));
  /** 0.20, 0.21 … 0.39 */
  const ladder = Array.from({ length: 20 }, (_, index) => (20 + index) / 100);

  test("places the latest reading between the low and the high", () => {
    const result = present(ivRank(daily([...ladder, 0.3])));
    expect(result.current).toBeCloseTo(0.3, 10);
    expect(result.low).toBeCloseTo(0.2, 10);
    expect(result.high).toBeCloseTo(0.39, 10);
    expect(present(result.rank)).toBeCloseTo((0.1 / 0.19) * 100, 6);
  });

  test("percentile is the share of earlier readings below the latest", () => {
    // 0.20 … 0.29 are below 0.30: 10 of 20 earlier readings.
    expect(present(ivRank(daily([...ladder, 0.3]))).percentile).toBeCloseTo(
      50,
      6,
    );
  });

  test("a new high ranks 100 and a new low ranks 0", () => {
    const high = present(ivRank(daily([...ladder, 0.8])));
    expect(high.rank).toBeCloseTo(100, 6);
    expect(high.percentile).toBeCloseTo(100, 6);
    const low = present(ivRank(daily([...ladder, 0.1])));
    expect(low.rank).toBeCloseTo(0, 6);
    expect(low.percentile).toBeCloseTo(0, 6);
  });

  test("reports the sample size and the dates it spans", () => {
    const result = present(ivRank(daily([...ladder, 0.3])));
    expect(result.observations).toBe(21);
    expect(result.from).toBe("2026-01-01");
    expect(result.to).toBe("2026-01-21");
  });

  test("needs twenty readings", () => {
    expect(ivRank([])).toBeNull();
    expect(ivRank(daily(ladder.slice(0, 19)))).toBeNull();
    expect(present(ivRank(daily(ladder))).observations).toBe(20);
  });

  test("a flat history gives no NaN", () => {
    const result = present(
      ivRank(daily(Array.from({ length: 30 }, () => 0.25))),
    );
    expect(result.rank).not.toBeNaN();
    expect(result.percentile).toBe(0);
    expect(result.low).toBe(0.25);
    expect(result.high).toBe(0.25);
  });

  test("ignores readings more than a year before the latest", () => {
    const result = present(
      ivRank([
        ...daily([2, 0.01], "2024-01-01"),
        ...daily([...ladder, 0.3], "2026-01-01"),
      ]),
    );
    expect(result.high).toBeCloseTo(0.39, 10);
    expect(result.low).toBeCloseTo(0.2, 10);
    expect(result.observations).toBe(21);
    expect(result.from).toBe("2026-01-01");
  });

  test("old readings do not count towards the twenty", () => {
    expect(
      ivRank([
        ...daily(ladder, "2024-01-01"),
        ...daily(ladder.slice(0, 5), "2026-01-01"),
      ]),
    ).toBeNull();
  });
});

describe("constantMaturityIv", () => {
  test("equal volatilities give that volatility", () => {
    expect(
      constantMaturityIv([
        { days: 20, iv: 0.25 },
        { days: 50, iv: 0.25 },
      ]),
    ).toBeCloseTo(0.25, 10);
  });

  test("interpolates total variance to 30 days", () => {
    // 0.2²·20 = 0.8 and 0.3²·40 = 3.6, halfway 2.2, so √(2.2/30)
    expect(
      constantMaturityIv([
        { days: 20, iv: 0.2 },
        { days: 40, iv: 0.3 },
      ]),
    ).toBeCloseTo(Math.sqrt(2.2 / 30), 8);
  });

  test("lies between unequal volatilities", () => {
    for (const [near, far] of [
      [0.2, 0.3],
      [0.5, 0.42],
    ]) {
      const iv = present(
        constantMaturityIv([
          { days: 23, iv: near },
          { days: 51, iv: far },
        ]),
      );
      expect(iv).toBeGreaterThan(Math.min(near, far));
      expect(iv).toBeLessThan(Math.max(near, far));
    }
  });

  test("uses the expiries nearest the horizon in any order", () => {
    expect(
      constantMaturityIv([
        { days: 200, iv: 0.9 },
        { days: 40, iv: 0.3 },
        { days: 3, iv: 1.5 },
        { days: 20, iv: 0.2 },
      ]),
    ).toBeCloseTo(Math.sqrt(2.2 / 30), 8);
  });

  test("skips expiries without a volatility", () => {
    expect(
      constantMaturityIv([
        { days: 20, iv: 0.2 },
        { days: 29, iv: null },
        { days: 31, iv: null },
        { days: 40, iv: 0.3 },
      ]),
    ).toBeCloseTo(Math.sqrt(2.2 / 30), 8);
  });

  test("an expiry on the horizon gives its own volatility", () => {
    expect(
      constantMaturityIv([
        { days: 10, iv: 0.5 },
        { days: 30, iv: 0.22 },
        { days: 60, iv: 0.4 },
      ]),
    ).toBeCloseTo(0.22, 8);
  });

  test("interpolates to another horizon", () => {
    // 0.2²·60 = 2.4 and 0.3²·120 = 10.8, halfway 6.6, so √(6.6/90)
    expect(
      constantMaturityIv(
        [
          { days: 60, iv: 0.2 },
          { days: 120, iv: 0.3 },
        ],
        90,
      ),
    ).toBeCloseTo(Math.sqrt(6.6 / 90), 8);
  });

  test("is null without an expiry on each side", () => {
    expect(constantMaturityIv([])).toBeNull();
    expect(constantMaturityIv([{ days: 20, iv: 0.2 }])).toBeNull();
    expect(constantMaturityIv([{ days: 45, iv: 0.2 }])).toBeNull();
    expect(
      constantMaturityIv([
        { days: 45, iv: 0.2 },
        { days: 60, iv: 0.3 },
      ]),
    ).toBeNull();
  });
});

describe("unusual volume", () => {
  test("volume well above open interest is unusual", () => {
    expect(isUnusual({ volume: 50_000, openInterest: 1_000 })).toBe(true);
  });

  test("volume no higher than open interest is not", () => {
    expect(isUnusual({ volume: 50_000, openInterest: 50_000 })).toBe(false);
    expect(isUnusual({ volume: 50_000, openInterest: 80_000 })).toBe(false);
  });

  test("no volume or a trivial one never is", () => {
    expect(isUnusual({ volume: null, openInterest: 0 })).toBe(false);
    expect(isUnusual({ volume: 0, openInterest: 0 })).toBe(false);
    expect(isUnusual({ volume: 1, openInterest: 0 })).toBe(false);
  });

  test("a custom minimum volume sets what is trivial", () => {
    expect(isUnusual({ volume: 40, openInterest: 5 }, 10)).toBe(true);
    expect(isUnusual({ volume: 40, openInterest: 5 }, 1_000)).toBe(false);
  });

  const row = (
    id: string,
    volume: number | null,
    openInterest: number,
    premium: number,
  ) => ({ id, volume, openInterest, premium });
  const contracts = [
    row("small", 20_000, 100, 10_000),
    row("quiet", 20_000, 90_000, 9_000_000),
    row("large", 15_000, 100, 700_000),
    row("untraded", null, 0, 5_000_000),
    row("middle", 90_000, 100, 80_000),
  ];

  test("lists the unusual contracts with the largest premium first", () => {
    expect(unusualContracts(contracts).map(({ id }) => id)).toEqual([
      "large",
      "middle",
      "small",
    ]);
  });

  test("applies the custom minimum volume to the list", () => {
    expect(unusualContracts(contracts, 18_000).map(({ id }) => id)).toEqual([
      "middle",
      "small",
    ]);
  });

  test("leaves the given list in its order", () => {
    const given = [...contracts];
    unusualContracts(given);
    expect(given).toEqual(contracts);
  });

  test("an empty list stays empty", () => {
    expect(unusualContracts([])).toEqual([]);
  });
});

describe("moneyness", () => {
  test("a call is in the money below spot and out of it above", () => {
    expect(moneyness("call", 90, 100)).toBe("itm");
    expect(moneyness("call", 110, 100)).toBe("otm");
  });

  test("a put is in the money above spot and out of it below", () => {
    expect(moneyness("put", 110, 100)).toBe("itm");
    expect(moneyness("put", 90, 100)).toBe("otm");
  });

  test("strikes within 1% of spot are at the money", () => {
    for (const side of sides)
      for (const strike of [99.5, 100, 100.5])
        expect(moneyness(side, strike, 100)).toBe("atm");
  });

  test("strikes just beyond 1% are not", () => {
    expect(moneyness("call", 98.9, 100)).toBe("itm");
    expect(moneyness("call", 101.1, 100)).toBe("otm");
  });

  test("a custom band widens at the money", () => {
    expect(moneyness("call", 96, 100, 0.05)).toBe("atm");
    expect(moneyness("call", 94, 100, 0.05)).toBe("itm");
  });
});

describe("flowIv", () => {
  const inTheMoney = [
    { side: "call" as const, strike: 80, spot: 100, iv: 0.35 },
    { side: "put" as const, strike: 120, spot: 100, iv: 0.35 },
  ];
  const outOfTheMoney = [
    { side: "call" as const, strike: 120, spot: 100, iv: 0.35 },
    { side: "put" as const, strike: 80, spot: 100, iv: 0.35 },
  ];

  test("gives none in the money without a two-sided quote", () => {
    for (const item of inTheMoney) {
      expect(flowIv({ ...item, bid: null, ask: null })).toBeNull();
      expect(flowIv({ ...item, bid: null, ask: 21 })).toBeNull();
      expect(flowIv({ ...item, bid: 20, ask: null })).toBeNull();
      expect(flowIv({ ...item, bid: 0, ask: 0 })).toBeNull();
    }
  });

  test("keeps it in the money with a two-sided quote", () => {
    for (const item of inTheMoney)
      expect(flowIv({ ...item, bid: 20.4, ask: 20.8 })).toBe(0.35);
  });

  test("keeps it out of the money without a quote", () => {
    for (const item of outOfTheMoney)
      expect(flowIv({ ...item, bid: null, ask: null })).toBe(0.35);
  });

  test("stays null when the contract has none", () => {
    for (const item of [...inTheMoney, ...outOfTheMoney])
      expect(flowIv({ ...item, iv: null, bid: 20.4, ask: 20.8 })).toBeNull();
  });
});

test("a chain priced at one volatility solves back to it and nets to no gamma", () => {
  const spot = 100;
  const T = 30 / 365;
  const contracts = [95, 100, 105].flatMap((strike) =>
    sides.map((side) => {
      const price = referencePrice(side, spot, strike, 0.3, T, 0.01, 0);
      const vol = impliedVol(side, price, spot, strike, T, 0.01, 0);
      expect(present(vol)).toBeCloseTo(0.3, 3);
      return {
        side,
        strike,
        openInterest: 200,
        gamma: present(greeks(side, spot, strike, vol, T, 0.01, 0)).gamma,
      };
    }),
  );
  const rows = gammaExposure(contracts, spot);
  expect(rows.map(({ strike }) => strike).sort((a, b) => a - b)).toEqual([
    95, 100, 105,
  ]);
  for (const row of rows) {
    expect(row.call).toBeGreaterThan(0);
    expect(Math.abs(row.net)).toBeLessThan(row.call * 0.01);
  }
  expect(maxPain(contracts)).toBe(100);
});
