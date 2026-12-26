import { describe, expect, test } from "bun:test";
import { bandsOf } from "./bands";
import type { Aggressor, TapeBands, TapeOrder } from "./types";

const order = (changes: Partial<TapeOrder> = {}): TapeOrder => ({
  id: "order-1",
  time: "2026-01-15T15:00:00.000Z",
  contract: "NVDA270115C00145000",
  side: "call",
  strike: 145,
  expiry: "2027-01-15",
  size: 10,
  price: 2,
  premium: 2_000,
  bid: 1,
  ask: 2,
  aggressor: "buy",
  sweep: false,
  block: false,
  multiLeg: false,
  fills: 1,
  exchanges: 1,
  averaged: true,
  ...changes,
});

const NOTHING: TapeBands = {
  ask: 0,
  nearAsk: 0,
  middle: 0,
  nearBid: 0,
  bid: 0,
  unknown: 0,
  spreads: 0,
  exact: 0,
};

/** Inside a market of 0 to 100, so the price is its place in percent. */
const inside = (price: number, changes: Partial<TapeOrder> = {}) =>
  order({ aggressor: "mid", bid: 0, ask: 100, price, ...changes });

describe("premium by band", () => {
  test("no orders leave every band empty", () => {
    expect(bandsOf([])).toEqual(NOTHING);
  });

  test("a buy counts at the ask", () => {
    expect(bandsOf([order({ aggressor: "buy" })])).toEqual({
      ...NOTHING,
      ask: 2_000,
    });
  });

  test("a sell counts at the bid", () => {
    expect(bandsOf([order({ aggressor: "sell" })])).toEqual({
      ...NOTHING,
      bid: 2_000,
    });
  });

  test("an order without a side is unknown, wherever its price is", () => {
    for (const price of [1, 1.5, 2])
      expect(bandsOf([order({ aggressor: null, price })])).toEqual({
        ...NOTHING,
        unknown: 2_000,
      });
  });

  test("the side is taken as given, whatever the quote says", () => {
    expect(
      bandsOf([
        order({ aggressor: "buy", price: 1, premium: 1 }),
        order({ aggressor: "sell", price: 2, premium: 10 }),
        order({ aggressor: "buy", bid: 0, ask: 0, premium: 100 }),
        order({ aggressor: "sell", bid: 3, ask: 2, premium: 1_000 }),
      ]),
    ).toEqual({ ...NOTHING, ask: 101, bid: 1_010 });
  });

  test("premium in one band adds up", () => {
    expect(
      bandsOf([
        order({ premium: 100 }),
        order({ premium: 250 }),
        order({ premium: 4_000 }),
      ]),
    ).toEqual({ ...NOTHING, ask: 4_350 });
  });
});

describe("between the quotes", () => {
  test.each<[number, "nearAsk" | "middle" | "nearBid"]>([
    [1, "nearBid"],
    [30, "nearBid"],
    [44, "nearBid"],
    [44.9, "nearBid"],
    [45, "middle"],
    [45.1, "middle"],
    [50, "middle"],
    [54.9, "middle"],
    [55, "middle"],
    [55.1, "nearAsk"],
    [56, "nearAsk"],
    [99, "nearAsk"],
  ])("%d%% of the way up is %s", (price, band) => {
    expect(bandsOf([inside(price)])).toEqual({ ...NOTHING, [band]: 2_000 });
  });

  test("the place counts from the bid, not from zero", () => {
    // 10 to 12: 11.5 is 75% up, 11 is half way, 10.5 is 25% up.
    const quote = { bid: 10, ask: 12 };
    expect(
      bandsOf([
        inside(11.5, { ...quote, premium: 1 }),
        inside(11, { ...quote, premium: 10 }),
        inside(10.5, { ...quote, premium: 100 }),
      ]),
    ).toEqual({ ...NOTHING, nearAsk: 1, middle: 10, nearBid: 100 });
  });

  test.each([
    ["locked", 2, 2],
    ["crossed", 3, 2],
    ["empty", 0, 0],
  ])("a %s market is unknown", (_name, bid, ask) => {
    expect(
      bandsOf([
        order({ aggressor: "mid", bid, ask, price: 2, averaged: false }),
      ]),
    ).toEqual({ ...NOTHING, unknown: 2_000 });
  });
});

describe("spreads", () => {
  test.each<[Aggressor]>([["buy"], ["sell"], ["mid"], [null]])(
    "a multi-leg order with side %p is only a spread",
    (aggressor) => {
      for (const averaged of [true, false])
        expect(
          bandsOf([order({ multiLeg: true, aggressor, averaged })]),
        ).toEqual({ ...NOTHING, spreads: 2_000 });
    },
  );
});

describe("the exact part", () => {
  const five = (averaged: boolean, scale: number) => [
    order({ aggressor: "buy", premium: scale, averaged }),
    inside(80, { premium: 2 * scale, averaged }),
    inside(50, { premium: 3 * scale, averaged }),
    inside(20, { premium: 4 * scale, averaged }),
    order({ aggressor: "sell", premium: 5 * scale, averaged }),
  ];

  test("sums the five side bands", () => {
    expect(bandsOf(five(false, 100))).toEqual({
      ask: 100,
      nearAsk: 200,
      middle: 300,
      nearBid: 400,
      bid: 500,
      unknown: 0,
      spreads: 0,
      exact: 1_500,
    });
  });

  test("leaves out orders judged by an average", () => {
    expect(bandsOf(five(true, 100)).exact).toBe(0);
    expect(bandsOf([...five(true, 100), ...five(false, 1)])).toEqual({
      ask: 101,
      nearAsk: 202,
      middle: 303,
      nearBid: 404,
      bid: 505,
      unknown: 0,
      spreads: 0,
      exact: 15,
    });
  });

  test("leaves out unknown sides and spreads", () => {
    expect(
      bandsOf([
        order({ aggressor: null, premium: 7, averaged: false }),
        order({ multiLeg: true, premium: 11, averaged: false }),
        order({ aggressor: "buy", premium: 13, averaged: false }),
      ]),
    ).toEqual({ ...NOTHING, unknown: 7, spreads: 11, ask: 13, exact: 13 });
  });
});

describe("a mixed day", () => {
  const sides: Aggressor[] = ["buy", "sell", "mid", null];
  const day = Array.from({ length: 240 }, (_, index) =>
    inside(index % 101, {
      aggressor: sides[index % 4],
      premium: index + 1,
      multiLeg: index % 7 === 0,
      averaged: index % 3 === 0,
      ask: index % 11 === 0 ? 0 : 100,
    }),
  );

  test("every order's premium is in exactly one band", () => {
    const { exact, ...bands } = bandsOf(day);
    const total = Object.values(bands).reduce((sum, value) => sum + value, 0);
    expect(total).toBe((240 * 241) / 2);
    expect(exact).toBeGreaterThan(0);
    expect(exact).toBeLessThanOrEqual(total - bands.unknown - bands.spreads);
  });

  test("the order they come in does not matter", () => {
    expect(bandsOf([...day].reverse())).toEqual(bandsOf(day));
  });
});
