import { describe, expect, test } from "bun:test";
import {
  checkoutInput,
  detailsInput,
  newTaxIdInput,
  type PriceLike,
  packCredits,
  packsFromPrices,
  paymentMethodInput,
  refundRef,
  refundTargetMc,
  sessionRef,
} from "./stripe-core";

const product = (
  id: string,
  metadata: Record<string, string> = {},
  extra: Partial<Exclude<PriceLike["product"], string>> = {},
) => ({
  id,
  active: true,
  name: `Pack ${id}`,
  description: null,
  metadata,
  ...extra,
});

const price = (
  id: string,
  amount: number | null,
  prod: PriceLike["product"],
  extra: Partial<PriceLike> = {},
): PriceLike => ({
  id,
  active: true,
  type: "one_time",
  unit_amount: amount,
  currency: "eur",
  metadata: {},
  product: prod,
  ...extra,
});

describe("packCredits", () => {
  test.each([
    [{ credits: "500" }, 500],
    [{ credits: 1200 }, 1200],
    [{ credits: " 42 " }, 42],
    [{ credits: "0" }, null],
    [{ credits: "-5" }, null],
    [{ credits: "1.5" }, null],
    [{ credits: "12abc" }, null],
    [{ credits: "" }, null],
    [{}, null],
    [null, null],
  ])("%p → %p", (metadata, expected) => {
    expect(packCredits(metadata)).toBe(expected);
  });
});

describe("packsFromPrices", () => {
  test("keeps active one-time credit prices, cheapest first", () => {
    const packs = packsFromPrices([
      price("price_big", 6900, product("prod_c", { credits: "6000" })),
      price("price_small", 900, product("prod_a", { credits: "500" })),
      price("price_mid", 2900, product("prod_b", { credits: "2000" })),
    ]);
    expect(
      packs.map((pack) => [pack.id, pack.credits, pack.priceAmount]),
    ).toEqual([
      ["price_small", 500, 900],
      ["price_mid", 2000, 2900],
      ["price_big", 6000, 6900],
    ]);
    expect(packs[0]).toMatchObject({
      productId: "prod_a",
      name: "Pack prod_a",
      currency: "eur",
    });
  });

  test("skips recurring, inactive, unpriced and uncredited prices", () => {
    expect(
      packsFromPrices([
        price("price_sub", 900, product("p1", { credits: "500" }), {
          type: "recurring",
        }),
        price("price_off", 900, product("p2", { credits: "500" }), {
          active: false,
        }),
        price("price_free_form", null, product("p3", { credits: "500" })),
        price("price_plain", 900, product("p4")),
        price(
          "price_archived_product",
          900,
          product("p5", { credits: "500" }, { active: false }),
        ),
        price("price_unexpanded", 900, "prod_x"),
      ]),
    ).toEqual([]);
  });

  test("price metadata wins over product metadata", () => {
    const [pack] = packsFromPrices([
      price("price_a", 900, product("p", { credits: "500" }), {
        metadata: { credits: "750" },
      }),
    ]);
    expect(pack.credits).toBe(750);
  });

  test("a product with several prices sells only its cheapest", () => {
    const shared = product("p", { credits: "500" });
    const packs = packsFromPrices([
      price("price_old", 1200, shared),
      price("price_new", 900, shared),
    ]);
    expect(packs.map((pack) => pack.id)).toEqual(["price_new"]);
  });
});

describe("refundTargetMc", () => {
  const pack = 1200 * 1000;
  test("is proportional to the refunded share", () => {
    expect(refundTargetMc(pack, 500, 1000)).toBe(600_000);
    expect(refundTargetMc(pack, 250, 1000)).toBe(300_000);
    expect(refundTargetMc(pack, 1000, 1000)).toBe(pack);
  });
  test("a full refund of a taxed charge reverses every credit", () => {
    expect(refundTargetMc(pack, 1230, 1230)).toBe(pack);
  });
  test("never exceeds the pack", () => {
    expect(refundTargetMc(pack, 2000, 1000)).toBe(pack);
  });
  test("rounds to whole millicredits", () => {
    expect(refundTargetMc(500_000, 1, 3)).toBe(166_667);
  });
  test("nothing for free or unrefunded charges", () => {
    expect(refundTargetMc(pack, 0, 1000)).toBe(0);
    expect(refundTargetMc(pack, 100, 0)).toBe(0);
  });
});

describe("inputs", () => {
  test("ids must match their Stripe prefix", () => {
    expect(checkoutInput.safeParse({ priceId: "price_1AbCdEf" }).success).toBe(
      true,
    );
    expect(checkoutInput.safeParse({ priceId: "prod_1AbCdEf" }).success).toBe(
      false,
    );
    expect(paymentMethodInput.safeParse({ id: "pm_1Abc/../x" }).success).toBe(
      false,
    );
  });

  test("billing details are trimmed and the country upper-cased", () => {
    const parsed = detailsInput.parse({
      name: " Ana ",
      email: "ana@example.com",
      address: { line1: "Rua A 1", city: "Lisboa", country: "pt", line2: "" },
    });
    expect(parsed.name).toBe("Ana");
    expect(parsed.address.country).toBe("PT");
    expect(parsed.address.line2).toBeNull();
    expect(
      detailsInput.safeParse({
        name: "Ana",
        email: "not-an-email",
        address: { line1: "x", city: "y", country: "PT" },
      }).success,
    ).toBe(false);
  });

  test("tax ids accept known types only", () => {
    expect(
      newTaxIdInput.safeParse({ type: "eu_vat", value: "PT123456789" }).success,
    ).toBe(true);
    expect(
      newTaxIdInput.safeParse({ type: "xx_vat", value: "PT123456789" }).success,
    ).toBe(false);
  });

  test("ledger refs", () => {
    expect(sessionRef("cs_1")).toBe("stripe:session:cs_1");
    expect(refundRef("cs_1", 500)).toBe("stripe:refund:cs_1:500");
  });
});
