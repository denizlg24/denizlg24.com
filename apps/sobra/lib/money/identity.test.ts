import { describe, expect, test } from "bun:test";
import { sameParty, shopKey, shopName } from "./identity";

describe("shopKey", () => {
  test.each([
    ["reference numbers", "PINGO DOCE LISBOA 4821", "PINGO DOCE LISBOA 9917"],
    ["a slash date", "PINGO DOCE LISBOA 12/05", "PINGO DOCE LISBOA 28/11"],
    ["an ISO date", "PINGO DOCE LISBOA 2026-12-05", "PINGO DOCE LISBOA"],
    ["COMPRA", "COMPRA 4821 PINGO DOCE LISBOA", "PINGO DOCE LISBOA"],
    ["CONTACTLESS", "CONTACTLESS PINGO DOCE LISBOA", "PINGO DOCE LISBOA"],
    ["VISA", "VISA PINGO DOCE LISBOA", "PINGO DOCE LISBOA"],
    ["TRF", "TRF Maria Santos", "Maria Santos"],
    ["case", "Pingo Doce Lisboa", "PINGO DOCE LISBOA"],
    ["accents", "Padaria São João", "PADARIA SAO JOAO"],
    ["digits glued between words", "LIDL247LYNGBY", "LIDL LYNGBY"],
  ])("is the same regardless of %s", (_, left, right) => {
    expect(shopKey(left)).toBe(shopKey(right));
  });

  test("differs between shops", () => {
    const shops = [
      "PINGO DOCE",
      "CONTINENTE",
      "LIDL",
      "Netflix",
      "Føtex",
      "IKEA",
    ];
    expect(new Set(shops.map(shopKey)).size).toBe(shops.length);
  });

  test("keeps a readable word for Føtex", () => {
    expect(shopKey("Føtex")).toContain("fotex");
    expect(shopKey("FØTEX 5512")).toBe(shopKey("Føtex"));
  });

  test.each(["", " ", "COMPRA", "VISA", "4821", "12/05", "***", "東京"])(
    "is never empty for %p",
    (text) => {
      expect(shopKey(text).trim()).not.toBe("");
    },
  );

  test("keeps reference-only payments apart when the numbers differ", () => {
    expect(shopKey("483920175")).not.toBe(shopKey("912837465"));
    expect(shopKey("COMPRA 483920175")).not.toBe(shopKey("COMPRA 912837465"));
  });
});

describe("shopName", () => {
  test("drops the bank's wording and reads as a name", () => {
    expect(shopName("COMPRA 4821 PINGO DOCE LISBOA")).toBe("Pingo Doce Lisboa");
  });

  test("keeps mixed case that is already there", () => {
    expect(shopName("McDonald's")).toBe("McDonald's");
  });

  test.each(["COMPRA", "4821", "VISA 12/05", "***", "x"])(
    "is never empty for %p",
    (text) => {
      expect(shopName(text).trim()).not.toBe("");
    },
  );
});

describe("sameParty", () => {
  test("is true for the same key", () => {
    expect(sameParty(shopKey("IKEA"), shopKey("IKEA"))).toBe(true);
    expect(sameParty(shopKey("H&M"), shopKey("H&M"))).toBe(true);
  });

  test("is true when they share a word of four letters", () => {
    expect(sameParty(shopKey("LIDL LYNGBY"), shopKey("LIDL HERLEV"))).toBe(
      true,
    );
  });

  test("is false when they share only a three-letter word", () => {
    expect(sameParty(shopKey("CAFE SOL LDA"), shopKey("TALHO REI LDA"))).toBe(
      false,
    );
  });

  test("is false when they share no word", () => {
    expect(sameParty(shopKey("NETFLIX"), shopKey("SPOTIFY"))).toBe(false);
  });

  test("does not depend on the order", () => {
    const [a, b] = [shopKey("LIDL LYNGBY"), shopKey("LIDL HERLEV")];
    expect(sameParty(a, b)).toBe(sameParty(b, a));
  });
});
