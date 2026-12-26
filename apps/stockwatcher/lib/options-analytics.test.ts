import { describe, expect, test } from "bun:test";
import {
  contractExposure,
  type DistributionPoint,
  defaultExpiry,
  expectedCone,
  expiryKind,
  fitSmile,
  gammaFlip,
  gammaProfile,
  type HeldContract,
  impliedDistribution,
  type MarketInputs,
  type ProfilePoint,
  probabilityAbove,
  probabilityBelow,
  type SmilePoint,
  yearsToExpiry,
} from "./options-analytics";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Expected a value");
  return value;
}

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

function referenceD1(
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate: number,
  dividendYield: number,
): number {
  return (
    (Math.log(spot / strike) + (rate - dividendYield + (vol * vol) / 2) * T) /
    (vol * Math.sqrt(T))
  );
}

function referenceCallDelta(
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate: number,
  dividendYield: number,
): number {
  return (
    Math.exp(-dividendYield * T) *
    referenceCdf(referenceD1(spot, strike, vol, T, rate, dividendYield))
  );
}

function referenceGamma(
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate: number,
  dividendYield: number,
): number {
  return (
    (Math.exp(-dividendYield * T) *
      referencePdf(referenceD1(spot, strike, vol, T, rate, dividendYield))) /
    (spot * vol * Math.sqrt(T))
  );
}

const EXPIRY = "2027-03-19";
const SETTLEMENT = Date.UTC(2027, 2, 19, 21);
const T = 90 / 365;
const inputs: MarketInputs = {
  spot: 100,
  at: SETTLEMENT - 90 * DAY,
  rate: 0.04,
  dividendYield: 0.01,
};

const held = (overrides: Partial<HeldContract> = {}): HeldContract => ({
  side: "call",
  strike: 105,
  expiry: EXPIRY,
  openInterest: 1_000,
  iv: 0.25,
  ...overrides,
});

const range = (from: number, to: number, step: number) =>
  Array.from(
    { length: Math.round((to - from) / step) + 1 },
    (_, index) => from + index * step,
  );

const smileOf = (
  strikes: readonly number[],
  iv: (strike: number) => number,
): SmilePoint[] => strikes.map((strike) => ({ strike, iv: iv(strike) }));

describe("yearsToExpiry", () => {
  test("counts 365-day years to 21:00 UTC on the expiry date", () => {
    expect(yearsToExpiry("2027-01-15", Date.UTC(2027, 0, 5, 21))).toBeCloseTo(
      10 / 365,
      12,
    );
    expect(yearsToExpiry("2027-01-15", Date.UTC(2027, 0, 15, 9))).toBeCloseTo(
      0.5 / 365,
      12,
    );
    expect(yearsToExpiry("2028-01-15", Date.UTC(2027, 0, 15, 21))).toBeCloseTo(
      1,
      12,
    );
  });

  test("is never less than an hour, close to, at and after settlement", () => {
    const hour = HOUR / YEAR;
    const settlement = Date.UTC(2027, 0, 15, 21);
    expect(yearsToExpiry("2027-01-15", settlement - 2 * HOUR)).toBeCloseTo(
      2 * hour,
      12,
    );
    for (const at of [
      settlement - HOUR,
      settlement - HOUR / 2,
      settlement,
      settlement + 400 * DAY,
    ]) {
      expect(yearsToExpiry("2027-01-15", at)).toBeCloseTo(hour, 12);
    }
  });
});

describe("expiryKind", () => {
  test("calls every third Friday a monthly, from the 15th to the 21st", () => {
    expect(expiryKind("2027-01-15", 20)).toBe("monthly");
    expect(expiryKind("2027-02-19", 55)).toBe("monthly");
    expect(expiryKind("2027-05-21", 146)).toBe("monthly");
  });

  test("calls the other Fridays weekly", () => {
    for (const expiry of [
      "2027-01-01",
      "2027-01-08",
      "2027-01-22",
      "2027-01-29",
      "2027-05-14",
      "2027-05-28",
    ]) {
      expect(expiryKind(expiry, 30)).toBe("weekly");
    }
  });

  test("calls the Thursday before an unlisted third Friday a monthly", () => {
    expect(expiryKind("2026-06-18", 30)).toBe("monthly");
    expect(
      expiryKind("2026-06-18", 30, ["2026-06-12", "2026-06-18", "2026-06-26"]),
    ).toBe("monthly");
  });

  test("calls that Thursday weekly when the third Friday is listed", () => {
    expect(expiryKind("2026-06-18", 30, ["2026-06-18", "2026-06-19"])).toBe(
      "weekly",
    );
  });

  test("keeps the third Friday a monthly when its Thursday is listed too", () => {
    expect(expiryKind("2026-06-19", 31, ["2026-06-18", "2026-06-19"])).toBe(
      "monthly",
    );
  });

  test("calls a third Thursday that falls after the third Friday weekly", () => {
    // January 2027 opens on a Friday: third Friday the 15th, third Thursday the 21st.
    expect(expiryKind("2027-01-21", 30)).toBe("weekly");
    expect(expiryKind("2027-01-14", 30)).toBe("monthly");
  });

  test("calls other weekdays weekly", () => {
    for (const expiry of ["2027-01-11", "2027-01-13", "2027-01-18"]) {
      expect(expiryKind(expiry, 20)).toBe("weekly");
    }
  });

  test("calls a monthly 365 days out or more LEAPS", () => {
    expect(expiryKind("2028-01-21", 364)).toBe("monthly");
    expect(expiryKind("2028-01-21", 365)).toBe("leaps");
    expect(expiryKind("2028-01-21", 800)).toBe("leaps");
  });

  test("calls a holiday Thursday monthly a year out LEAPS", () => {
    expect(expiryKind("2026-06-18", 400, ["2026-06-18"])).toBe("leaps");
    expect(expiryKind("2026-06-18", 400, ["2026-06-18", "2026-06-19"])).toBe(
      "weekly",
    );
  });

  test("keeps a far-out expiry off the monthly cycle weekly", () => {
    expect(expiryKind("2028-01-28", 500)).toBe("weekly");
    expect(expiryKind("2028-12-29", 800)).toBe("weekly");
  });
});

describe("defaultExpiry", () => {
  const listedFrom = (today: string, expiries: readonly string[]) =>
    expiries.map((expiry) => ({
      expiry,
      daysToExpiry: Math.round((Date.parse(expiry) - Date.parse(today)) / DAY),
    }));

  test("has nothing to open on without expiries", () => {
    expect(defaultExpiry([])).toBeUndefined();
  });

  test("prefers a monthly over a weekly that sits nearer 30 days", () => {
    // 20 days to the monthly, 27 and 34 to the weeklies.
    const list = listedFrom("2026-12-26", [
      "2026-12-31",
      "2027-01-08",
      "2027-01-15",
      "2027-01-22",
      "2027-01-29",
      "2027-02-19",
    ]);
    expect(defaultExpiry(list)?.expiry).toBe("2027-01-15");
  });

  test("picks the monthly nearest 30 days of several in the window", () => {
    // 15 and 50 days; the 15-day one is nearer 30.
    expect(
      defaultExpiry(listedFrom("2026-12-31", ["2027-01-15", "2027-02-19"]))
        ?.expiry,
    ).toBe("2027-01-15");
    // 5 and 40 days; the first is outside the window.
    expect(
      defaultExpiry(listedFrom("2027-01-10", ["2027-01-15", "2027-02-19"]))
        ?.expiry,
    ).toBe("2027-02-19");
  });

  test("counts a monthly exactly 14 days out, not 13", () => {
    const expiries = ["2027-01-15", "2027-01-29"];
    expect(defaultExpiry(listedFrom("2027-01-01", expiries))?.expiry).toBe(
      "2027-01-15",
    );
    expect(defaultExpiry(listedFrom("2027-01-02", expiries))?.expiry).toBe(
      "2027-01-29",
    );
  });

  test("counts a monthly exactly 60 days out, not 61", () => {
    const expiries = ["2027-01-22", "2027-02-19"];
    expect(defaultExpiry(listedFrom("2026-12-21", expiries))?.expiry).toBe(
      "2027-02-19",
    );
    expect(defaultExpiry(listedFrom("2026-12-20", expiries))?.expiry).toBe(
      "2027-01-22",
    );
  });

  test("never prefers a 2-day expiry over a 28-day one", () => {
    // 2027-01-15 is a monthly, two days away; 2027-02-10 a weekly, 28 away.
    expect(
      defaultExpiry(listedFrom("2027-01-13", ["2027-01-15", "2027-02-10"]))
        ?.expiry,
    ).toBe("2027-02-10");
  });

  test("falls back to the only expiry there is", () => {
    expect(
      defaultExpiry(listedFrom("2027-01-13", ["2027-01-15"]))?.expiry,
    ).toBe("2027-01-15");
  });

  test("does not depend on the order of the list", () => {
    const list = listedFrom("2026-12-26", [
      "2026-12-31",
      "2027-01-15",
      "2027-01-29",
      "2027-02-19",
    ]);
    expect(defaultExpiry([...list].reverse())?.expiry).toBe("2027-01-15");
  });
});

describe("contractExposure", () => {
  test("needs open interest and a volatility", () => {
    expect(contractExposure(held({ openInterest: null }), inputs)).toBeNull();
    expect(contractExposure(held({ iv: null }), inputs)).toBeNull();
  });

  test("a line with no open contracts carries no gamma", () => {
    expect(
      Math.abs(contractExposure(held({ openInterest: 0 }), inputs)?.gamma ?? 0),
    ).toBe(0);
  });

  test("gamma is Black-Scholes gamma in currency per 1% move", () => {
    for (const strike of [85, 100, 105, 120]) {
      const expected =
        referenceGamma(100, strike, 0.25, T, 0.04, 0.01) *
        1_000 *
        100 *
        100 ** 2 *
        0.01;
      const call = required(contractExposure(held({ strike }), inputs));
      expect(call.gamma / expected).toBeCloseTo(1, 4);
      const put = required(
        contractExposure(held({ strike, side: "put" }), inputs),
      );
      expect(put.gamma / -expected).toBeCloseTo(1, 4);
    }
  });

  test("a matching call and put cancel", () => {
    const call = required(contractExposure(held(), inputs));
    const put = required(contractExposure(held({ side: "put" }), inputs));
    expect(call.gamma).toBeGreaterThan(0);
    expect(put.gamma).toBeLessThan(0);
    expect(call.gamma + put.gamma).toBeCloseTo(0, 6);
  });

  test("scales linearly in open interest", () => {
    const one = required(contractExposure(held({ openInterest: 1 }), inputs));
    const many = required(
      contractExposure(held({ openInterest: 250 }), inputs),
    );
    expect(many.gamma).toBeCloseTo(one.gamma * 250, 6);
    expect(many.vanna).toBeCloseTo(one.vanna * 250, 6);
    expect(many.charm).toBeCloseTo(one.charm * 250, 6);
  });

  test("vanna is the currency to trade per volatility point", () => {
    const bump = 1e-4;
    const perPoint =
      ((referenceCallDelta(100, 105, 0.25 + bump, T, 0.04, 0.01) -
        referenceCallDelta(100, 105, 0.25 - bump, T, 0.04, 0.01)) /
        (2 * bump)) *
      0.01;
    const expected = perPoint * 1_000 * 100 * 100;
    const call = required(contractExposure(held(), inputs));
    const put = required(contractExposure(held({ side: "put" }), inputs));
    expect(call.vanna / expected).toBeCloseTo(1, 2);
    expect(put.vanna / -expected).toBeCloseTo(1, 2);
  });

  test("charm is the currency to trade as one calendar day passes", () => {
    const halfDay = 0.5 / 365;
    const perDay =
      referenceCallDelta(100, 105, 0.25, T - halfDay, 0.04, 0.01) -
      referenceCallDelta(100, 105, 0.25, T + halfDay, 0.04, 0.01);
    const expected = perDay * 1_000 * 100 * 100;
    const call = required(contractExposure(held(), inputs));
    expect(call.charm / expected).toBeCloseTo(1, 1);
  });
});

describe("gammaProfile", () => {
  const book = [
    held({ strike: 110, openInterest: 3_000 }),
    held({ strike: 100, openInterest: 500 }),
    held({ side: "put", strike: 90, openInterest: 4_000, iv: 0.3 }),
  ];

  test("spans spot by 20% in 61 even points unless told otherwise", () => {
    const profile = gammaProfile(book, inputs);
    expect(profile).toHaveLength(61);
    expect(profile[0].price).toBeCloseTo(80, 8);
    expect(profile[60].price).toBeCloseTo(120, 8);
    for (let index = 1; index < profile.length; index++) {
      expect(profile[index].price - profile[index - 1].price).toBeCloseTo(
        40 / 60,
        8,
      );
    }
  });

  test("honours a custom span and step count", () => {
    const profile = gammaProfile(book, inputs, 0.1, 4);
    const prices = [90, 95, 100, 105, 110];
    expect(profile).toHaveLength(prices.length);
    prices.forEach((price, index) => {
      expect(profile[index].price).toBeCloseTo(price, 8);
    });
  });

  test("at spot equals the sum of the contracts' exposures", () => {
    const total = book.reduce(
      (sum, item) => sum + required(contractExposure(item, inputs)).gamma,
      0,
    );
    const middle = gammaProfile(book, inputs)[30];
    expect(middle.price).toBeCloseTo(100, 8);
    expect(middle.gamma / total).toBeCloseTo(1, 4);
  });

  test("elsewhere revalues the book as if spot stood there", () => {
    const [low] = gammaProfile(book, inputs);
    const total = book.reduce(
      (sum, item) =>
        sum + required(contractExposure(item, { ...inputs, spot: 80 })).gamma,
      0,
    );
    expect(low.gamma / total).toBeCloseTo(1, 4);
  });

  test("is positive everywhere with only calls, negative with only puts", () => {
    const calls = [held({ strike: 95 }), held({ strike: 110 })];
    const puts = calls.map((item) => ({ ...item, side: "put" as const }));
    for (const point of gammaProfile(calls, inputs)) {
      expect(point.gamma).toBeGreaterThan(0);
    }
    for (const point of gammaProfile(puts, inputs)) {
      expect(point.gamma).toBeLessThan(0);
    }
  });

  test("is all zeros without a usable contract", () => {
    for (const contracts of [
      [],
      [held({ iv: null }), held({ openInterest: null })],
    ]) {
      const profile = gammaProfile(contracts, inputs);
      expect(profile).toHaveLength(61);
      expect(profile.every((point) => point.gamma === 0)).toBe(true);
    }
  });

  test("ignores unusable contracts beside usable ones", () => {
    const clean = gammaProfile(book, inputs);
    const mixed = gammaProfile([...book, held({ iv: null })], inputs);
    mixed.forEach((point, index) => {
      expect(point.gamma).toBeCloseTo(clean[index].gamma, 6);
    });
  });
});

describe("gammaFlip", () => {
  const line = (...pairs: [number, number][]): ProfilePoint[] =>
    pairs.map(([price, gamma]) => ({ price, gamma }));

  test("interpolates linearly between the points around the change", () => {
    // From −10 to 30 over 10: a quarter of the way.
    expect(gammaFlip(line([90, -10], [100, 30], [110, 40]), 100)).toBeCloseTo(
      92.5,
      8,
    );
    expect(gammaFlip(line([90, 30], [100, -10]), 100)).toBeCloseTo(97.5, 8);
  });

  test("takes the crossing nearest spot when there are several", () => {
    const profile = line([80, -5], [90, 5], [100, 5], [110, -5]);
    expect(gammaFlip(profile, 100)).toBeCloseTo(105, 8);
    expect(gammaFlip(profile, 90)).toBeCloseTo(85, 8);
  });

  test("finds a change that lands exactly on a point", () => {
    expect(gammaFlip(line([90, -5], [100, 0], [110, 5]), 95)).toBeCloseTo(
      100,
      8,
    );
  });

  test("is null when the sign never changes", () => {
    expect(gammaFlip(line([90, 1], [100, 2], [110, 1]), 100)).toBeNull();
    expect(gammaFlip(line([90, -1], [100, -2]), 100)).toBeNull();
    expect(gammaFlip(line([90, 0], [100, 0], [110, 0]), 100)).toBeNull();
    expect(gammaFlip([], 100)).toBeNull();
  });

  test("is null when the profile only touches zero", () => {
    expect(gammaFlip(line([90, 5], [100, 0], [110, 5]), 100)).toBeNull();
  });

  test("sits between the puts and the calls of a typical book", () => {
    const profile = gammaProfile(
      [
        held({ side: "put", strike: 90, openInterest: 5_000 }),
        held({ strike: 110, openInterest: 5_000 }),
      ],
      inputs,
    );
    const flip = required(gammaFlip(profile, inputs.spot));
    expect(flip).toBeGreaterThan(90);
    expect(flip).toBeLessThan(110);
  });
});

describe("expectedCone", () => {
  test("gives one and two standard deviations at each expiry", () => {
    const cone = expectedCone(
      [{ expiry: EXPIRY, daysToExpiry: 90, atmIv: 0.3 }],
      100,
      inputs.at,
    );
    const deviation = 0.3 * Math.sqrt(T);
    expect(cone).toHaveLength(1);
    expect(cone[0].expiry).toBe(EXPIRY);
    expect(cone[0].daysToExpiry).toBe(90);
    expect(cone[0].low1).toBeCloseTo(100 * Math.exp(-deviation), 6);
    expect(cone[0].high1).toBeCloseTo(100 * Math.exp(deviation), 6);
    expect(cone[0].low2).toBeCloseTo(100 * Math.exp(-2 * deviation), 6);
    expect(cone[0].high2).toBeCloseTo(100 * Math.exp(2 * deviation), 6);
  });

  test("leaves out terms without an at-the-money volatility", () => {
    const cone = expectedCone(
      [
        { expiry: "2027-01-15", daysToExpiry: 27, atmIv: null },
        { expiry: EXPIRY, daysToExpiry: 90, atmIv: 0.3 },
        { expiry: "2027-06-18", daysToExpiry: 181, atmIv: 0.3 },
      ],
      100,
      inputs.at,
    );
    expect(cone.map((point) => point.expiry)).toEqual([EXPIRY, "2027-06-18"]);
    expect(cone[1].high1).toBeGreaterThan(cone[0].high1);
    expect(cone[1].low2).toBeLessThan(cone[0].low2);
  });

  test("is empty without terms", () => {
    expect(expectedCone([], 100, inputs.at)).toEqual([]);
  });
});

describe("fitSmile", () => {
  const strikes = range(70, 130, 5);
  /** Smooth and skewed, but not a quadratic: 25% at 100, richer below. */
  const skew = (strike: number) =>
    0.25 + 0.08 * (Math.exp(-1.5 * Math.log(strike / 100)) - 1);

  test("needs five points", () => {
    const five = smileOf([90, 95, 100, 105, 110], () => 0.2);
    expect(fitSmile([], 100, T)).toBeNull();
    expect(fitSmile(five.slice(0, 4), 100, T)).toBeNull();
    expect(fitSmile(five, 100, T)).not.toBeNull();
  });

  test("fits a quiet stock's monthly quoted at 13 strikes", () => {
    const smile = fitSmile(
      smileOf(strikes, () => 0.1),
      100,
      30 / 365,
    );
    expect(required(smile)(100)).toBeCloseTo(0.1, 6);
  });

  test("fits a weekly quoted at seven strikes", () => {
    const smile = fitSmile(
      smileOf(range(85, 115, 5), () => 0.2),
      100,
      7 / 365,
    );
    expect(required(smile)(100)).toBeCloseTo(0.2, 6);
  });

  test("gives a flat smile's volatility everywhere", () => {
    const smile = required(
      fitSmile(
        smileOf(strikes, () => 0.32),
        100,
        T,
      ),
    );
    for (const strike of [1, 50, 70, 88.8, 100, 127, 130, 500]) {
      expect(smile(strike)).toBeCloseTo(0.32, 6);
    }
  });

  test("follows a smooth skew within half a point near the forward", () => {
    const smile = required(fitSmile(smileOf(strikes, skew), 100, T));
    for (const strike of [92, 95, 97.5, 100, 102.5, 105, 108]) {
      expect(Math.abs(smile(strike) - skew(strike))).toBeLessThan(0.005);
    }
    expect(smile(90)).toBeGreaterThan(smile(110));
  });

  test("is constant beyond the quoted strikes", () => {
    const smile = required(fitSmile(smileOf(strikes, skew), 100, T));
    for (const strike of [69, 50, 1]) {
      expect(smile(strike)).toBeCloseTo(smile(70), 8);
    }
    for (const strike of [131, 200, 1_000]) {
      expect(smile(strike)).toBeCloseTo(smile(130), 8);
    }
  });

  test("never goes below one volatility point on a densely quoted skew", () => {
    const smile = required(
      fitSmile(
        smileOf(range(70, 130, 0.5), (strike) =>
          Math.max(0.01, 0.05 - 0.01 * (strike - 100)),
        ),
        100,
        T,
      ),
    );
    for (const strike of range(40, 200, 0.5)) {
      expect(smile(strike)).toBeGreaterThanOrEqual(0.01);
    }
  });

  test("never goes below one volatility point where the curve dips", () => {
    // A V bottoming at 1%: a smooth curve through it wants to undershoot.
    const smile = required(
      fitSmile(
        smileOf(strikes, (strike) =>
          Math.max(0.01, 0.01 + 0.012 * (Math.abs(strike - 100) - 10)),
        ),
        100,
        T,
      ),
    );
    for (const strike of range(40, 200, 1)) {
      expect(smile(strike)).toBeGreaterThanOrEqual(0.01);
    }
  });

  test("lifts quotes under one volatility point to it", () => {
    const smile = required(
      fitSmile(
        smileOf(strikes, () => 0.002),
        100,
        T,
      ),
    );
    for (const strike of range(40, 200, 2)) {
      expect(smile(strike)).toBeGreaterThanOrEqual(0.01);
    }
  });

  test("never goes below one volatility point on a falling skew", () => {
    const smile = required(
      fitSmile(
        smileOf(strikes, (strike) =>
          Math.max(0.001, 0.02 - 0.0015 * (strike - 100)),
        ),
        100,
        T,
      ),
    );
    for (const strike of range(40, 200, 2)) {
      expect(smile(strike)).toBeGreaterThanOrEqual(0.01);
    }
  });
});

describe("impliedDistribution", () => {
  const strikes = range(60, 140, 5);
  const forward = 100 * Math.exp((0.04 - 0.01) * T);
  const flatPoints = smileOf(strikes, () => 0.25);
  const skewPoints = smileOf(
    strikes,
    (strike) => 0.25 - 0.3 * Math.log(strike / forward),
  );
  const flat = impliedDistribution(flatPoints, EXPIRY, inputs);
  const skewed = impliedDistribution(skewPoints, EXPIRY, inputs);

  const integrate = (
    points: readonly DistributionPoint[],
    weigh: (point: DistributionPoint) => number,
  ) => {
    let total = 0;
    for (let index = 1; index < points.length; index++) {
      const left = points[index - 1];
      const right = points[index];
      total += ((weigh(left) + weigh(right)) / 2) * (right.price - left.price);
    }
    return total;
  };

  for (const [name, distribution] of [
    ["flat", flat],
    ["skewed", skewed],
  ] as const) {
    test(`is a proper distribution for a ${name} smile`, () => {
      expect(distribution.length).toBeGreaterThan(10);
      distribution.forEach((point, index) => {
        expect(point.density).toBeGreaterThanOrEqual(0);
        expect(point.below).toBeGreaterThanOrEqual(0);
        expect(point.below).toBeLessThanOrEqual(1);
        if (index === 0) return;
        expect(point.price).toBeGreaterThan(distribution[index - 1].price);
        expect(point.below).toBeGreaterThanOrEqual(
          distribution[index - 1].below,
        );
      });
      expect(required(distribution.at(-1)).below).toBeGreaterThan(0.98);
      const mass = integrate(distribution, (point) => point.density);
      expect(Math.abs(mass - 1)).toBeLessThan(0.02);
    });
  }

  test("centres a flat smile on the forward", () => {
    const mean =
      integrate(flat, (point) => point.price * point.density) /
      integrate(flat, (point) => point.density);
    expect(Math.abs(mean / forward - 1)).toBeLessThan(0.015);
  });

  test("agrees with the lognormal for a flat smile", () => {
    for (const price of [80, 90, 95, 100, 105, 110, 125]) {
      // P(S ≤ K) = N(−d2).
      const lognormal = referenceCdf(
        0.25 * Math.sqrt(T) - referenceD1(100, price, 0.25, T, 0.04, 0.01),
      );
      const implied = required(probabilityBelow(flat, price));
      expect(Math.abs(implied - lognormal)).toBeLessThan(0.03);
      expect(
        Math.abs(implied - (1 - probabilityAbove(price, 0.25, T, inputs))),
      ).toBeLessThan(0.03);
    }
  });

  test("puts more probability far below spot when low strikes are richer", () => {
    expect(required(probabilityBelow(skewed, 75))).toBeGreaterThan(
      required(probabilityBelow(flat, 75)) + 0.005,
    );
  });

  test("is empty with too few smile points", () => {
    expect(impliedDistribution([], EXPIRY, inputs)).toEqual([]);
    expect(impliedDistribution(flatPoints.slice(0, 4), EXPIRY, inputs)).toEqual(
      [],
    );
  });
});

describe("probabilityBelow", () => {
  const distribution: DistributionPoint[] = [
    { price: 90, density: 0.01, below: 0.1 },
    { price: 100, density: 0.05, below: 0.5 },
    { price: 110, density: 0.01, below: 0.9 },
  ];

  test("is null without a distribution", () => {
    expect(probabilityBelow([], 100)).toBeNull();
  });

  test("is 0 up to the first price and 1 from the last", () => {
    expect(probabilityBelow(distribution, 50)).toBe(0);
    expect(probabilityBelow(distribution, 90)).toBe(0);
    expect(probabilityBelow(distribution, 110)).toBe(1);
    expect(probabilityBelow(distribution, 500)).toBe(1);
  });

  test("interpolates between points", () => {
    expect(probabilityBelow(distribution, 100)).toBeCloseTo(0.5, 8);
    expect(probabilityBelow(distribution, 95)).toBeCloseTo(0.3, 8);
    expect(probabilityBelow(distribution, 102.5)).toBeCloseTo(0.6, 8);
  });

  test("never falls as the price rises", () => {
    let previous = 0;
    for (const price of range(85, 115, 0.5)) {
      const below = required(probabilityBelow(distribution, price));
      expect(below).toBeGreaterThanOrEqual(previous);
      previous = below;
    }
  });
});

describe("probabilityAbove", () => {
  test("is certain for a price of zero or less", () => {
    expect(probabilityAbove(0, 0.25, T, inputs)).toBe(1);
    expect(probabilityAbove(-10, 0.25, T, inputs)).toBe(1);
  });

  test("is the lognormal risk-neutral N(d2)", () => {
    for (const price of [70, 95, 100, 110, 140]) {
      const expected = referenceCdf(
        referenceD1(100, price, 0.25, T, 0.04, 0.01) - 0.25 * Math.sqrt(T),
      );
      expect(probabilityAbove(price, 0.25, T, inputs)).toBeCloseTo(expected, 5);
    }
  });

  test("is just under a half at the money without rate or yield", () => {
    const chance = probabilityAbove(100, 0.2, 0.25, {
      spot: 100,
      rate: 0,
      dividendYield: 0,
    });
    // N(−σ√T / 2) = N(−0.05).
    expect(chance).toBeCloseTo(0.48006, 4);
  });

  test("falls as the price rises", () => {
    let previous = 1;
    for (const price of range(60, 160, 5)) {
      const chance = probabilityAbove(price, 0.25, T, inputs);
      expect(chance).toBeLessThan(previous);
      previous = chance;
    }
  });
});
