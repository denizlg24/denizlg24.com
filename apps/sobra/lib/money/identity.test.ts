import { describe, expect, test } from "bun:test";
import { rereadAs, sameParty, shopKey, shopName } from "./identity";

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

const PAYPAL_SPOTIFY = [
  "COMPRA ESTRANG 2395 PAYPAL SPOTIFY P48FDB6A5",
  "COMPRA ESTRANG 2395 PAYPAL SPOTIFY P4A4E27DD",
];

describe("the bank's wording for foreign purchases", () => {
  test.each([
    "COMPRA ESTRANG 0136 hostinger.com",
    "COMPRA ESTRANGEIRO 0136 hostinger.com",
    "compra estrangeiro hostinger.com",
  ])("is no part of %p", (text) => {
    expect(shopKey(text)).toBe("hostinger");
    expect(shopName(text)).toBe("Hostinger");
  });

  test.each(PAYPAL_SPOTIFY)("nor is the reference code in %p", (text) => {
    expect(shopKey(text)).toBe("paypal spotify");
    expect(shopName(text)).toBe("Paypal Spotify");
  });

  test("leaves something even when there is nothing else", () => {
    expect(shopKey("COMPRA ESTRANG 0136").trim()).not.toBe("");
    expect(shopName("COMPRA ESTRANG 0136").trim()).not.toBe("");
  });
});

describe("words in a key", () => {
  test("stay when only one number sits among them", () => {
    expect(shopKey("LIDL247LYNGBY").split(" ")).toEqual(["lidl", "lyngby"]);
    expect(shopKey("REMA1000 VANLØSE").split(" ")).toContain("rema");
  });

  test("count once when repeated right after themselves", () => {
    expect(shopKey("HOSTINGER HOSTINGER.P")).toBe("hostinger");
    expect(shopKey("LIDL LIDL LIDL LYNGBY")).toBe(shopKey("LIDL LYNGBY"));
  });
});

test("a key is its own key", () => {
  const words = [
    "COMPRA",
    "ESTRANG",
    "4821",
    "PINGO",
    "DOCE",
    "P48FDB6A5",
    "12/05",
    "hostinger.com",
    "H&M",
    "Føtex",
    "LIDL247LYNGBY",
    "HOSTINGER.P",
    "TRF",
    "a",
    "R39895192",
    "***",
  ];
  let state = 3;
  const pick = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const texts = [
    "",
    " ",
    "東京",
    ...words,
    ...PAYPAL_SPOTIFY,
    ...Array.from({ length: 500 }, () =>
      Array.from({ length: 1 + pick(5) }, () => words[pick(words.length)]).join(
        " ",
      ),
    ),
  ];
  for (const text of texts) {
    const key = shopKey(text);
    expect(shopKey(key), JSON.stringify({ text, key })).toBe(key);
  }
});

describe("shopName", () => {
  test("drops the bank's wording and reads as a name", () => {
    expect(shopName("COMPRA 4821 PINGO DOCE LISBOA")).toBe("Pingo Doce Lisboa");
  });

  test("drops a web address that only repeats the name", () => {
    expect(shopName("Netflix netflix.com")).toBe("Netflix");
    expect(shopKey("Netflix netflix.com")).toBe("netflix");
  });

  test.each([
    ["hostinger.com", "Hostinger"],
    ["NETFLIX.COM 4029357733", "Netflix"],
    ["COMPRA 4821 zooplus.pt", "Zooplus"],
  ])(
    "keeps %p without its ending when nothing else names the shop",
    (text, name) => {
      expect(shopName(text)).toBe(name);
    },
  );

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

  test.each(["paypal", "klarna", "sumup", "zettle", "stripe", "mobilepay"])(
    "does not count %s, which only passes money on",
    (between) => {
      for (const [left, right, expected] of [
        [`${between} spotify`, `${between} ebay`, false],
        [`${between} spotify`, "spotify", true],
        [`${between} spotify`, `${between} spotify stockholm`, true],
        [between, `${between} spotify`, false],
        [between, between, true],
        [`${between} ebay`, `${between} ebay`, true],
      ] as const) {
        const hint = `${left} | ${right}`;
        expect(sameParty(left, right), hint).toBe(expected);
        expect(sameParty(right, left), hint).toBe(expected);
      }
    },
  );

  test("does not depend on the order", () => {
    const [a, b] = [shopKey("LIDL LYNGBY"), shopKey("LIDL HERLEV")];
    expect(sameParty(a, b)).toBe(sameParty(b, a));
  });
});

describe("rereadAs", () => {
  test.each([
    ["netflix", "netflix"],
    ["estrang hostinger", "hostinger"],
    ["estrang paypal spotify fdb", "paypal spotify"],
    ["spotify spotify", "spotify"],
    ["estrang paypal microsoft ireland", "paypal microsoft ireland dublin"],
    ["estrang paypal microsoft ireland", "paypal microsoft ireland"],
  ])("%p reads as %p today", (old, next) => {
    expect(rereadAs(old, next)).toBe(true);
  });

  test.each([
    ["netflix", "spotify"],
    ["spotify spotify", "spotify stockholm"],
    ["paypal spotify", "paypal spotify stockholm"],
    ["estrang microsoft ireland", "microsoft ireland dublin"],
    ["hostinger", "estrang hostinger"],
    ["paypal spotify", "paypal ebay"],
    ["estrang paypal microsoft ireland", "lidl lyngby hovedgade danmark"],
  ])("%p does not read as %p", (old, next) => {
    expect(rereadAs(old, next)).toBe(false);
  });

  test("is true of any key and itself", () => {
    for (const text of ["PINGO DOCE LISBOA", "4821", "", "Føtex", "東京"]) {
      expect(rereadAs(shopKey(text), shopKey(text))).toBe(true);
    }
  });
});
