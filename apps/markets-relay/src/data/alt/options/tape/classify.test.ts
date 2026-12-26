import { describe, expect, test } from "bun:test";
import {
  aggressorOf,
  isBlock,
  isCancel,
  isMultiLeg,
  isSweep,
} from "./classify";
import type { Aggressor } from "./types";

const ORDINARY = 18;
const codes = Array.from({ length: 256 }, (_, code) => code);

describe("aggressorOf", () => {
  const quoted: [string, number, number, number, Aggressor][] = [
    ["at the ask", 1.2, 1, 1.2, "buy"],
    ["above the ask", 1.25, 1, 1.2, "buy"],
    ["at the bid", 1, 1, 1.2, "sell"],
    ["below the bid", 0.95, 1, 1.2, "sell"],
    ["at the midpoint", 1.1, 1, 1.2, "mid"],
    ["just under the ask", 1.19, 1, 1.2, "mid"],
    ["just over the bid", 1.01, 1, 1.2, "mid"],
    ["at the ask over a zero bid", 0.05, 0, 0.05, "buy"],
    ["between a zero bid and the ask", 0.03, 0, 0.05, "mid"],
    ["without an ask", 1, 1, 0, null],
    ["without any quote", 1, 0, 0, null],
    ["in a locked market", 1.2, 1.2, 1.2, null],
    ["above a crossed market", 1.4, 1.3, 1.2, null],
    ["below a crossed market", 1.1, 1.3, 1.2, null],
  ];
  test.each(quoted)("a trade %s", (_name, price, bid, ask, expected) => {
    expect(aggressorOf({ condition: ORDINARY, price, bid, ask })).toBe(
      expected,
    );
  });

  const quotes = [
    { price: 1.2, bid: 1, ask: 1.2 },
    { price: 1, bid: 1, ask: 1.2 },
    { price: 1.1, bid: 1, ask: 1.2 },
    { price: 1.2, bid: 1.2, ask: 1.2 },
    { price: 1, bid: 0, ask: 0 },
  ];
  test("condition 145 is a buy whatever the quote", () => {
    for (const quote of quotes)
      expect(aggressorOf({ condition: 145, ...quote })).toBe("buy");
  });

  test("condition 146 is a sell whatever the quote", () => {
    for (const quote of quotes)
      expect(aggressorOf({ condition: 146, ...quote })).toBe("sell");
  });

  test.each([2, 5, 6, 13, 15, 26, 27, 28, 57, 65])(
    "late or out of sequence condition %d has no side",
    (condition) => {
      for (const quote of quotes)
        expect(aggressorOf({ condition, ...quote })).toBeNull();
    },
  );
});

describe("condition codes", () => {
  test("only 95, 126 and 128 are sweeps", () => {
    expect(codes.filter(isSweep)).toEqual([95, 126, 128]);
  });

  test("only the spread and stock-tied codes are multi-leg", () => {
    expect(codes.filter(isMultiLeg)).toEqual([
      35, 36, 38, 124, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140,
      141, 142, 143, 144, 147,
    ]);
  });

  test("only 40 to 44 are cancels", () => {
    expect(codes.filter(isCancel)).toEqual([40, 41, 42, 43, 44]);
  });
});

describe("isBlock", () => {
  test.each([
    [100, 100_000, true],
    [5_000, 2_000_000, true],
    [99, 100_000, false],
    [100, 99_999.99, false],
    [99, 99_999, false],
    [0, 0, false],
  ])("%d contracts for $%d: %p", (size, premium, expected) => {
    expect(isBlock(size, premium)).toBe(expected);
  });
});
