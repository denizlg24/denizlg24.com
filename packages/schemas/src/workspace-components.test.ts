import { describe, expect, it } from "bun:test";
import {
  componentBindingSchema,
  QUOTE_TICKERS_MAX,
} from "./workspace-components";

function accepts(input: unknown): boolean {
  return componentBindingSchema.safeParse(input).success;
}

function tickers(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `T${i}`);
}

describe("brokerage binding", () => {
  it("accepts a named brokerage binding with no other fields", () => {
    const result = componentBindingSchema.safeParse({
      name: "account",
      kind: "brokerage",
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ name: "account", kind: "brokerage" });
  });

  it("rejects a name that starts with a digit", () => {
    expect(accepts({ name: "1bad", kind: "brokerage" })).toBe(false);
  });

  it("rejects an empty name", () => {
    expect(accepts({ name: "", kind: "brokerage" })).toBe(false);
  });

  it("rejects a missing name", () => {
    expect(accepts({ kind: "brokerage" })).toBe(false);
  });

  it("accepts a 40-character name and rejects a 41-character one", () => {
    const forty = `a${"b".repeat(39)}`;
    expect(forty).toHaveLength(40);
    expect(accepts({ name: forty, kind: "brokerage" })).toBe(true);
    expect(accepts({ name: `${forty}c`, kind: "brokerage" })).toBe(false);
  });

  it("accepts underscores and digits after the first letter", () => {
    expect(accepts({ name: "Acct_2", kind: "brokerage" })).toBe(true);
  });
});

describe("quotes binding", () => {
  it("exposes a 20-ticker cap", () => {
    expect(QUOTE_TICKERS_MAX).toBe(20);
  });

  it("accepts a single ticker", () => {
    const result = componentBindingSchema.safeParse({
      name: "q",
      kind: "quotes",
      tickers: ["SPY"],
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      name: "q",
      kind: "quotes",
      tickers: ["SPY"],
    });
  });

  it("accepts index, class-share and FX tickers", () => {
    expect(
      accepts({
        name: "watch",
        kind: "quotes",
        tickers: ["SPY", "QQQ", "^GSPC", "BRK.B", "EURUSD=X"],
      }),
    ).toBe(true);
  });

  it("accepts the dash and colon characters", () => {
    expect(
      accepts({ name: "q", kind: "quotes", tickers: ["BF-B", "LSE:VOD"] }),
    ).toBe(true);
  });

  it("accepts exactly QUOTE_TICKERS_MAX tickers", () => {
    expect(
      accepts({
        name: "q",
        kind: "quotes",
        tickers: tickers(QUOTE_TICKERS_MAX),
      }),
    ).toBe(true);
  });

  it("rejects one ticker over the cap", () => {
    expect(
      accepts({
        name: "q",
        kind: "quotes",
        tickers: tickers(QUOTE_TICKERS_MAX + 1),
      }),
    ).toBe(false);
  });

  it("rejects an empty ticker list", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: [] })).toBe(false);
  });

  it("rejects a missing ticker list", () => {
    expect(accepts({ name: "q", kind: "quotes" })).toBe(false);
  });

  it("rejects a lowercase ticker", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: ["spy"] })).toBe(
      false,
    );
  });

  it("rejects a ticker containing a space", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: ["S PY"] })).toBe(
      false,
    );
  });

  it("rejects one bad ticker among good ones", () => {
    expect(
      accepts({ name: "q", kind: "quotes", tickers: ["SPY", "qqq"] }),
    ).toBe(false);
  });

  it("rejects an empty-string ticker", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: [""] })).toBe(false);
  });

  it("accepts a 24-character ticker and rejects a 25-character one", () => {
    const twentyFour = "A".repeat(24);
    expect(accepts({ name: "q", kind: "quotes", tickers: [twentyFour] })).toBe(
      true,
    );
    expect(
      accepts({ name: "q", kind: "quotes", tickers: [`${twentyFour}B`] }),
    ).toBe(false);
  });

  it("rejects a ticker made only of punctuation", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: ["^.="] })).toBe(
      false,
    );
  });

  it("rejects characters outside the allowed set", () => {
    expect(accepts({ name: "q", kind: "quotes", tickers: ["SPY/QQQ"] })).toBe(
      false,
    );
  });

  it("rejects an invalid name", () => {
    expect(accepts({ name: "1bad", kind: "quotes", tickers: ["SPY"] })).toBe(
      false,
    );
  });
});

describe("other binding kinds", () => {
  it("still accepts a json binding", () => {
    expect(accepts({ name: "data", kind: "json", value: [1, 2] })).toBe(true);
  });

  it("rejects an unknown kind", () => {
    expect(accepts({ name: "data", kind: "foo" })).toBe(false);
  });
});
