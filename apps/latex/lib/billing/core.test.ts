import { describe, expect, test } from "bun:test";
import {
  chargeFor,
  costOf,
  creditsIn,
  type PriceLike,
  packsFrom,
  priceIdSchema,
  refundShare,
  sessionIdSchema,
} from "./core";

describe("charging for an answer", () => {
  test("one US cent at twice the price is two credits", () => {
    expect(chargeFor(0.01, 2)).toBe(2_000);
  });

  test("a dollar at cost is a hundred credits", () => {
    expect(chargeFor(1, 1)).toBe(100_000);
  });

  test("nothing costs nothing", () => {
    expect(chargeFor(0, 2)).toBe(0);
  });

  test("the smallest cost is still charged", () => {
    expect(chargeFor(1e-12, 2)).toBe(1);
    expect(chargeFor(0.000_001, 1)).toBe(1);
  });

  test("part of a thousandth is rounded up", () => {
    // $0.000123 is 0.0123 cents, or 12.3 thousandths.
    expect(chargeFor(0.000_123, 1)).toBe(13);
    // $0.000121 at 1.5 is 18.15 thousandths.
    expect(chargeFor(0.000_121, 1.5)).toBe(19);
  });

  test("a whole number of cents is not rounded up any further", () => {
    const wrong: string[] = [];
    for (let cents = 1; cents <= 200; cents++)
      for (const markup of [1, 2, 3]) {
        const charged = chargeFor(cents / 100, markup);
        const expected = cents * markup * 1_000;
        if (charged !== expected)
          wrong.push(
            `$${cents / 100} x ${markup}: ${charged}, not ${expected}`,
          );
      }
    expect(wrong).toEqual([]);
  });

  test("a negative cost never gives credits", () => {
    expect(chargeFor(-1, 2) + 0).toBe(0);
    expect(chargeFor(-0.000_001, 2) + 0).toBe(0);
  });
});

describe("reading the credits a sale is for", () => {
  test("our key says how many", () => {
    expect(creditsIn({ latex_credits: "500" })).toBe(500);
    expect(creditsIn({ latex_credits: "1" })).toBe(1);
  });

  test("another app's key beside ours is not read", () => {
    expect(creditsIn({ credits: "900", latex_credits: "500" })).toBe(500);
  });

  test("no metadata is no sale of ours", () => {
    expect(creditsIn(null)).toBeNull();
    expect(creditsIn(undefined)).toBeNull();
    expect(creditsIn({})).toBeNull();
  });

  test("another app's sale is not ours", () => {
    expect(creditsIn({ credits: "500" })).toBeNull();
  });

  test.each(["0", "-5", "1.5", "abc", "500abc", ""])(
    "%p is not a number of credits",
    (latex_credits) => {
      expect(creditsIn({ latex_credits })).toBeNull();
    },
  );
});

describe("the packs on sale", () => {
  type Product = Exclude<PriceLike["product"], string>;

  const product = (id: string, credits: number): Product => ({
    id,
    active: true,
    metadata: { latex_credits: String(credits) },
  });

  const price = (id: string, change: Partial<PriceLike> = {}): PriceLike => ({
    id,
    active: true,
    type: "one_time",
    unit_amount: 500,
    currency: "eur",
    product: product(`prod_${id}`, 500),
    ...change,
  });

  test("a pack is its price, credits, amount and currency", () => {
    expect(
      packsFrom([
        price("price_a", {
          unit_amount: 900,
          currency: "usd",
          product: product("prod_a", 1_000),
        }),
      ]),
    ).toEqual([
      { id: "price_a", credits: 1_000, amount: 900, currency: "usd" },
    ]);
  });

  test("the cheapest comes first", () => {
    const packs = packsFrom([
      price("price_mid", { unit_amount: 1_000 }),
      price("price_high", { unit_amount: 2_000 }),
      price("price_low", { unit_amount: 200 }),
    ]);
    expect(packs.map((pack) => pack.id)).toEqual([
      "price_low",
      "price_mid",
      "price_high",
    ]);
  });

  test("no prices are no packs", () => {
    expect(packsFrom([])).toEqual([]);
  });

  const unsellable: [string, PriceLike][] = [
    ["an inactive price", price("price_x", { active: false })],
    ["a recurring price", price("price_x", { type: "recurring" })],
    ["a price without an amount", price("price_x", { unit_amount: null })],
    [
      "a product that was not expanded",
      price("price_x", { product: "prod_x" }),
    ],
    [
      "an inactive product",
      price("price_x", {
        product: { ...product("prod_x", 500), active: false },
      }),
    ],
    ["a deleted product", price("price_x", { product: { id: "prod_x" } })],
    [
      "a product without metadata",
      price("price_x", { product: { id: "prod_x", active: true } }),
    ],
    [
      "another app's product",
      price("price_x", {
        product: { id: "prod_x", active: true, metadata: { credits: "500" } },
      }),
    ],
  ];

  test.each(unsellable)("%s is not on sale", (_, bad) => {
    const good = price("price_good");
    expect(packsFrom([bad, good]).map((pack) => pack.id)).toEqual([
      "price_good",
    ]);
  });

  test("a product with several prices is sold at its cheapest", () => {
    const one = product("prod_one", 500);
    const packs = packsFrom([
      price("price_one_high", { unit_amount: 700, product: one }),
      price("price_two", { unit_amount: 600 }),
      price("price_one_low", { unit_amount: 400, product: one }),
      price("price_one_mid", { unit_amount: 500, product: one }),
    ]);
    expect(packs.map((pack) => pack.id)).toEqual([
      "price_one_low",
      "price_two",
    ]);
  });

  test("a cheaper price that is not for sale does not hide one that is", () => {
    const one = product("prod_one", 500);
    const packs = packsFrom([
      price("price_old", { unit_amount: 100, active: false, product: one }),
      price("price_monthly", {
        unit_amount: 200,
        type: "recurring",
        product: one,
      }),
      price("price_now", { unit_amount: 700, product: one }),
    ]);
    expect(packs.map((pack) => pack.id)).toEqual(["price_now"]);
  });
});

describe("the share a refund takes back", () => {
  test("half the money is half the pack", () => {
    expect(refundShare(500_000, 450, 900)).toBe(250_000);
  });

  test("all the money is the whole pack", () => {
    expect(refundShare(500_000, 900, 900)).toBe(500_000);
    expect(refundShare(333_333, 999, 999)).toBe(333_333);
  });

  test("never more than the pack", () => {
    expect(refundShare(500_000, 1_000, 900)).toBe(500_000);
  });

  test("nothing when nothing was refunded", () => {
    expect(refundShare(500_000, 0, 900)).toBe(0);
  });

  test("nothing when nothing was charged", () => {
    expect(refundShare(500_000, 0, 0)).toBe(0);
    expect(refundShare(500_000, 100, 0)).toBe(0);
  });

  test("every partial refund is a whole number of thousandths, in proportion", () => {
    const pack = 500_000;
    const charged = 999;
    let before = 0;
    for (let refunded = 1; refunded < charged; refunded++) {
      const share = refundShare(pack, refunded, charged);
      expect(Number.isInteger(share)).toBe(true);
      expect(Math.abs(share - (pack * refunded) / charged)).toBeLessThan(1);
      expect(share).toBeGreaterThanOrEqual(before);
      expect(share).toBeLessThanOrEqual(pack);
      before = share;
    }
  });
});

describe("ids that go into a request to Stripe", () => {
  test("a price id is accepted", () => {
    expect(priceIdSchema.safeParse("price_1AbCdEfGh").success).toBe(true);
  });

  test.each([
    "",
    "price_",
    "prod_1AbCdEfGh",
    "cs_test_a1B2c3D4e5",
    "1AbCdEfGh",
    " price_1AbCdEfGh",
    "xprice_1AbCdEfGh",
    "price_1AbCdEfGh/refunds",
    "price_1AbCdEfGh?expand=product",
    "price_1AbCd EfGh",
    "price_1AbCdEfGh ",
    "price_1AbCdEfGh\n",
    "price_../customers",
  ])("%p is not a price id", (id) => {
    expect(priceIdSchema.safeParse(id).success).toBe(false);
  });

  test.each(["cs_test_a1B2c3D4e5", "cs_live_a1B2c3D4e5"])(
    "%p is a session id",
    (id) => {
      expect(sessionIdSchema.safeParse(id).success).toBe(true);
    },
  );

  test.each([
    "",
    "cs_test_",
    "cs_live_",
    "pi_a1B2c3D4e5",
    "price_1AbCdEfGh",
    "a1B2c3D4e5",
    " cs_test_a1B2c3D4e5",
    "xcs_test_a1B2c3D4e5",
    "cs_test_a1B2c3D4e5/expire",
    "cs_test_a1B2c3D4e5?expand=line_items",
    "cs_test_a1B2 c3D4e5",
    "cs_live_a1B2c3D4e5\n",
    "cs_live_../customers",
  ])("%p is not a session id", (id) => {
    expect(sessionIdSchema.safeParse(id).success).toBe(false);
  });
});

describe("what an answer cost", () => {
  const rates = { input: 0.000_002, output: 0.000_01 };
  const usage = { inputTokens: 1_000, outputTokens: 200 };
  // 1000 x $0.000002 + 200 x $0.00001
  const BY_TOKENS = 0.004;

  const reported: [string, object, number][] = [
    [
      "the market price when it is larger",
      { cost: "0.0012", marketCost: "0.0015" },
      0.0015,
    ],
    [
      "the cost when it is larger",
      { cost: "0.0031", marketCost: "0.0015" },
      0.0031,
    ],
    [
      "numbers as well as strings",
      { cost: 0.0012, marketCost: 0.0015 },
      0.0015,
    ],
    [
      "a number beside a string",
      { cost: "0.0012", marketCost: 0.0015 },
      0.0015,
    ],
    [
      "the market price when our own key paid",
      { cost: "0", marketCost: "0.0015" },
      0.0015,
    ],
    ["the cost alone", { cost: "0.0012" }, 0.0012],
    ["the market price alone", { marketCost: "0.0015" }, 0.0015],
    [
      "the cost beside a malformed market price",
      { cost: "0.0012", marketCost: "n/a" },
      0.0012,
    ],
    [
      "the market price beside a malformed cost",
      { cost: null, marketCost: "0.0015" },
      0.0015,
    ],
  ];

  test.each(reported)("the gateway is believed: %s", (_, gateway, dollars) => {
    expect(costOf({ gateway }, usage, rates)).toBeCloseTo(dollars, 12);
  });

  test("digits are compared as numbers", () => {
    expect(
      costOf({ gateway: { cost: "9", marketCost: "10" } }, usage, rates),
    ).toBe(10);
  });

  test("the gateway's price stands without any usage", () => {
    expect(costOf({ gateway: { cost: "0.0012" } }, {}, rates)).toBeCloseTo(
      0.0012,
      12,
    );
  });

  const unusable: [string, unknown][] = [
    ["undefined", undefined],
    ["null", null],
    ["a string", "gateway"],
    ["a number", 3],
    ["an empty object", {}],
    ["another provider's", { openai: { cost: "5" } }],
    ["no gateway", { gateway: null }],
    ["a gateway that is a string", { gateway: "0.0012" }],
    ["an empty gateway", { gateway: {} }],
    ["words for numbers", { gateway: { cost: "abc", marketCost: "n/a" } }],
    ["empty strings", { gateway: { cost: "", marketCost: "" } }],
    ["not a number", { gateway: { cost: "NaN", marketCost: Number.NaN } }],
    ["without end", { gateway: { cost: "Infinity" } }],
    ["objects for numbers", { gateway: { cost: {}, marketCost: [] } }],
    ["zero", { gateway: { cost: "0", marketCost: 0 } }],
    ["less than zero", { gateway: { cost: "-1", marketCost: -2 } }],
  ];

  test.each(unusable)(
    "tokens are counted when metadata is %s",
    (_, metadata) => {
      expect(costOf(metadata, usage, rates)).toBeCloseTo(BY_TOKENS, 12);
    },
  );

  test("a missing count is no tokens", () => {
    expect(costOf(null, { inputTokens: 1_000 }, rates)).toBeCloseTo(0.002, 12);
    expect(costOf(null, { outputTokens: 200 }, rates)).toBeCloseTo(0.002, 12);
    expect(
      costOf(null, { inputTokens: undefined, outputTokens: 200 }, rates),
    ).toBeCloseTo(0.002, 12);
    expect(costOf(null, {}, rates)).toBe(0);
  });
});
