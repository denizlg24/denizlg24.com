import { describe, expect, test } from "bun:test";
import type { Expiry, RawContract } from "./chain";
import {
  atmIv,
  blackScholes,
  bracket,
  constantMaturityIv,
  contractIv,
  deltaGamma,
  impliedVol,
  ivAtDelta,
  ivAtTenor,
  type Side,
  yearsTo,
} from "./math";

const SIDES: Side[] = ["call", "put"];
const days = (n: number) => n / 365;

/** Simpson's rule over the normal density, independent of any erf formula. */
const normalCdf = (x: number) => {
  const steps = 2_000;
  const h = x / steps;
  const density = (z: number) =>
    Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
  let sum = density(0) + density(x);
  for (let i = 1; i < steps; i++) sum += density(i * h) * (i % 2 ? 4 : 2);
  return 0.5 + (sum * h) / 3;
};

/** The discount factor the prices embed, read off call-put parity. */
const discount = (spot: number, strike: number, vol: number, T: number) =>
  (spot -
    blackScholes("call", spot, strike, vol, T) +
    blackScholes("put", spot, strike, vol, T)) /
  strike;

describe("blackScholes", () => {
  test("keeps call-put parity at one rate for every strike, vol and term", () => {
    const rate = -Math.log(discount(100, 100, 0.2, 1));
    expect(rate).toBeGreaterThan(-1e-4);
    expect(rate).toBeLessThan(0.1);
    for (const strike of [60, 90, 100, 110, 160])
      for (const vol of [0.1, 0.35, 0.9])
        for (const T of [days(7), days(30), 1, 2])
          expect(discount(100, strike, vol, T)).toBeCloseTo(
            Math.exp(-rate * T),
            4,
          );
  });

  test("matches the Black-Scholes formula", () => {
    const rate = -Math.log(discount(100, 100, 0.2, 1));
    for (const [strike, vol, T] of [
      [100, 0.2, 1],
      [90, 0.35, 0.25],
      [120, 0.6, 0.5],
    ] as const) {
      const d1 =
        (Math.log(100 / strike) + (rate + (vol * vol) / 2) * T) /
        (vol * Math.sqrt(T));
      const d2 = d1 - vol * Math.sqrt(T);
      expect(blackScholes("call", 100, strike, vol, T)).toBeCloseTo(
        100 * normalCdf(d1) - strike * Math.exp(-rate * T) * normalCdf(d2),
        3,
      );
    }
  });
});

describe("impliedVol", () => {
  test("recovers the vol an option was priced with", () => {
    for (const side of SIDES)
      for (const strike of [90, 100, 110])
        for (const vol of [0.1, 0.25, 0.6, 1.5])
          for (const T of [days(30), 0.5, 2]) {
            const price = blackScholes(side, 100, strike, vol, T);
            if (price < 0.01) continue;
            expect(impliedVol(side, price, 100, strike, T)).toBeCloseTo(vol, 3);
          }
  });

  test("is null below intrinsic value", () => {
    expect(impliedVol("call", 15, 100, 80, 0.25)).toBeNull();
    expect(impliedVol("put", 5, 100, 120, 0.25)).toBeNull();
  });

  test("is null for a worthless in-the-money option", () => {
    expect(impliedVol("call", 0, 100, 80, 0.25)).toBeNull();
    expect(impliedVol("put", 0, 100, 120, 0.25)).toBeNull();
  });
});

describe("constantMaturityIv", () => {
  test("gives the shared IV of equal points at 20 and 40 days", () => {
    expect(
      constantMaturityIv([
        { T: days(20), iv: 0.24 },
        { T: days(40), iv: 0.24 },
      ]),
    ).toBeCloseTo(0.24, 6);
  });

  test("interpolates total variance, not volatility", () => {
    // Half way: ((0.2^2 x 20 + 0.4^2 x 40) / 2) / 30 = 0.12, whose root is 0.3464.
    expect(
      constantMaturityIv([
        { T: days(20), iv: 0.2 },
        { T: days(40), iv: 0.4 },
      ]),
    ).toBeCloseTo(Math.sqrt(0.12), 3);
  });

  test("weights by the distance to each expiry", () => {
    // A quarter of the way from 25 to 45: (0.09 x 25 x 3/4 + 0.04 x 45 x 1/4) / 30.
    expect(
      constantMaturityIv([
        { T: days(25), iv: 0.3 },
        { T: days(45), iv: 0.2 },
      ]),
    ).toBeCloseTo(Math.sqrt((0.09 * 25 * 0.75 + 0.04 * 45 * 0.25) / 30), 3);
  });

  test("lies between unequal IVs, whichever is higher", () => {
    for (const [near, far] of [
      [0.2, 0.4],
      [0.6, 0.25],
      [0.31, 0.3],
    ] as const) {
      const iv = constantMaturityIv([
        { T: days(20), iv: near },
        { T: days(40), iv: far },
      ]);
      expect(iv).toBeGreaterThan(Math.min(near, far));
      expect(iv).toBeLessThan(Math.max(near, far));
    }
  });

  test("is null without points", () => {
    expect(constantMaturityIv([])).toBeNull();
  });
});

describe("chain volatility", () => {
  const DAY = 86_400;
  const asOf = Date.UTC(2026, 2, 2, 20) / 1_000;
  const midnight = Date.UTC(2026, 2, 2) / 1_000;
  const expiration = midnight + 32 * DAY;
  const chain = { spot: 100, asOf };
  const T = yearsTo(expiration, asOf);

  const quote = (side: Side, strike: number, vol: number): RawContract => {
    const price = blackScholes(side, chain.spot, strike, vol, T);
    return {
      strike,
      bid: price,
      ask: price,
      lastPrice: price,
      volume: 500,
      openInterest: 1_000,
      lastTradeDate: asOf - 600,
    };
  };

  test("measures the time to expiry in years", () => {
    // 32 calendar days less 20 hours, plus settlement within the expiry day.
    expect(T).toBeGreaterThan(31.1 / 365.25);
    expect(T).toBeLessThan(32.2 / 365);
  });

  test("recovers the vol a contract is quoted at", () => {
    for (const side of SIDES)
      expect(contractIv(side, quote(side, 100, 0.32), chain, T)).toBeCloseTo(
        0.32,
        3,
      );
  });

  test("recovers the vol a whole chain is quoted at", () => {
    const strikes = [85, 90, 95, 100, 105, 110, 115];
    const set: Expiry = {
      expiration,
      calls: strikes.map((strike) => quote("call", strike, 0.28)),
      puts: strikes.map((strike) => quote("put", strike, 0.28)),
    };
    expect(atmIv(chain, set)).toBeCloseTo(0.28, 3);
  });

  test("has no at-the-money vol for an empty expiry", () => {
    expect(atmIv(chain, { expiration, calls: [], puts: [] })).toBeNull();
  });

  test("picks the listed expiries either side of 30 days", () => {
    const listed = [4, 11, 18, 25, 39, 60].map((n) => midnight + n * DAY);
    expect(bracket(listed, asOf)).toEqual([
      midnight + 25 * DAY,
      midnight + 39 * DAY,
    ]);
  });
});

describe("deltaGamma", () => {
  const cases = [60, 90, 100, 110, 160].flatMap((strike) =>
    [0.15, 0.35, 0.9].flatMap((vol) =>
      [days(7), days(30), 1].map((T) => ({ strike, vol, T })),
    ),
  );

  test("keeps a call's delta in 0 to 1 and a put's in -1 to 0", () => {
    for (const { strike, vol, T } of cases) {
      const call = deltaGamma("call", 100, strike, vol, T).delta;
      const put = deltaGamma("put", 100, strike, vol, T).delta;
      expect(call).toBeGreaterThanOrEqual(0);
      expect(call).toBeLessThanOrEqual(1);
      expect(put).toBeGreaterThanOrEqual(-1);
      expect(put).toBeLessThanOrEqual(0);
    }
  });

  test("puts call and put delta one apart, with the same gamma", () => {
    for (const { strike, vol, T } of cases) {
      const call = deltaGamma("call", 100, strike, vol, T);
      const put = deltaGamma("put", 100, strike, vol, T);
      expect(call.delta - put.delta).toBeCloseTo(1, 6);
      expect(call.gamma).toBeCloseTo(put.gamma, 10);
    }
  });

  test("matches the normal distribution at d1", () => {
    const rate = -Math.log(discount(100, 100, 0.2, 1));
    for (const [strike, vol, T] of [
      [100, 0.2, 1],
      [90, 0.35, 0.25],
      [120, 0.6, 0.5],
    ] as const) {
      const d1 =
        (Math.log(100 / strike) + (rate + (vol * vol) / 2) * T) /
        (vol * Math.sqrt(T));
      const { delta, gamma } = deltaGamma("call", 100, strike, vol, T);
      expect(delta).toBeCloseTo(normalCdf(d1), 3);
      expect(gamma).toBeCloseTo(
        Math.exp((-d1 * d1) / 2) /
          Math.sqrt(2 * Math.PI) /
          (100 * vol * Math.sqrt(T)),
        4,
      );
    }
  });

  test("is the slope and curvature of the option's price", () => {
    const h = 0.5;
    for (const side of SIDES)
      for (const strike of [90, 100, 110]) {
        const price = (spot: number) =>
          blackScholes(side, spot, strike, 0.3, 0.5);
        const { delta, gamma } = deltaGamma(side, 100, strike, 0.3, 0.5);
        expect(delta).toBeCloseTo(
          (price(100 + h) - price(100 - h)) / (2 * h),
          3,
        );
        expect(gamma).toBeCloseTo(
          (price(100 + h) - 2 * price(100) + price(100 - h)) / (h * h),
          3,
        );
      }
  });

  test("has positive gamma, greatest near the money", () => {
    const gamma = (strike: number) =>
      deltaGamma("call", 100, strike, 0.3, days(30)).gamma;
    for (const strike of [80, 90, 100, 110, 120])
      expect(gamma(strike)).toBeGreaterThan(0);
    expect(gamma(100)).toBeGreaterThan(gamma(85));
    expect(gamma(100)).toBeGreaterThan(gamma(115));
  });
});

describe("ivAtDelta", () => {
  const calls = [
    { strike: 100, iv: 0.3, delta: 0.5 },
    { strike: 110, iv: 0.26, delta: 0.3 },
    { strike: 120, iv: 0.24, delta: 0.1 },
  ];
  const puts = [
    { strike: 80, iv: 0.4, delta: -0.1 },
    { strike: 90, iv: 0.34, delta: -0.3 },
    { strike: 100, iv: 0.3, delta: -0.5 },
  ];

  test("interpolates between the contracts either side of the delta", () => {
    // Half way from 0.30 to 0.10, then a quarter of the way.
    expect(ivAtDelta(calls, 0.2)).toBeCloseTo(0.25, 6);
    expect(ivAtDelta(calls, 0.25)).toBeCloseTo(0.255, 6);
  });

  test("reads a put by its negative delta", () => {
    expect(ivAtDelta(puts, -0.2)).toBeCloseTo(0.37, 6);
    expect(ivAtDelta(puts, -0.25)).toBeCloseTo(0.355, 6);
  });

  test("is a contract's own volatility at its delta", () => {
    expect(ivAtDelta(calls, 0.3)).toBeCloseTo(0.26, 6);
    expect(ivAtDelta(puts, -0.3)).toBeCloseTo(0.34, 6);
  });

  test("is null for a target of the opposite sign", () => {
    expect(ivAtDelta(puts, 0.3)).toBeNull();
    expect(ivAtDelta(calls, -0.3)).toBeNull();
  });

  test("is null when no contracts bracket the delta", () => {
    expect(ivAtDelta(calls, 0.05)).toBeNull();
    expect(ivAtDelta(calls, 0.6)).toBeNull();
    expect(ivAtDelta(puts, -0.05)).toBeNull();
    expect(ivAtDelta(puts, -0.6)).toBeNull();
    expect(ivAtDelta([], 0.25)).toBeNull();
  });
});

describe("ivAtTenor", () => {
  const points = [
    { T: days(20), iv: 0.2 },
    { T: days(40), iv: 0.4 },
    { T: days(100), iv: 0.3 },
  ];

  test("interpolates total variance between the surrounding expiries", () => {
    // Half way from 0.04 x 20 to 0.16 x 40, over 30 days.
    expect(ivAtTenor(points, 30)).toBeCloseTo(Math.sqrt(3.6 / 30), 3);
    // A third of the way from 0.16 x 40 to 0.09 x 100, over 60 days.
    expect(ivAtTenor(points, 60)).toBeCloseTo(
      Math.sqrt((6.4 + (9 - 6.4) / 3) / 60),
      3,
    );
  });

  test("is the expiry's own volatility when the horizon lands on it", () => {
    for (const { T, iv } of points)
      expect(ivAtTenor(points, T * 365)).toBeCloseTo(iv, 3);
  });

  test("borrows the nearest expiry within a fifth of the horizon", () => {
    // A fifth of 30 days is 6, of 365 days 73.
    expect(ivAtTenor([{ T: days(25), iv: 0.31 }], 30)).toBeCloseTo(0.31, 6);
    expect(ivAtTenor([{ T: days(35), iv: 0.31 }], 30)).toBeCloseTo(0.31, 6);
    expect(ivAtTenor([{ T: days(300), iv: 0.31 }], 365)).toBeCloseTo(0.31, 6);
  });

  test("is null further than a fifth of the horizon from any expiry", () => {
    expect(ivAtTenor([{ T: days(23), iv: 0.31 }], 30)).toBeNull();
    expect(ivAtTenor([{ T: days(37), iv: 0.31 }], 30)).toBeNull();
    expect(ivAtTenor([{ T: days(285), iv: 0.31 }], 365)).toBeNull();
    expect(ivAtTenor([], 30)).toBeNull();
  });
});
