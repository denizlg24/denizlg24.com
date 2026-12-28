import { describe, expect, test } from "bun:test";
import { creditCount, money } from "./words";

describe("a number of credits", () => {
  test.each([
    [0, "0 credits"],
    [1, "1 credit"],
    [2, "2 credits"],
    [500, "500 credits"],
    [2_000, "2,000 credits"],
    [1_234_567, "1,234,567 credits"],
    [0.5, "0.5 credits"],
    [1.5, "1.5 credits"],
    [2_000.5, "2,000.5 credits"],
  ])("%p is %p", (credits, words) => {
    expect(creditCount(credits)).toBe(words);
  });

  test.each([
    [1.99, "1.9 credits"],
    [499.999, "499.9 credits"],
    [0.999, "0.9 credits"],
    [0.099, "0 credits"],
    [1_999.96, "1,999.9 credits"],
  ])("%p is not rounded up", (credits, words) => {
    expect(creditCount(credits)).toBe(words);
  });

  test("a balance of whole tenths loses nothing", () => {
    const wrong: string[] = [];
    for (let tenths = 11; tenths < 10_000; tenths++) {
      if (tenths % 10 === 0) continue;
      // Balances are thousandths, divided into credits.
      const said = creditCount((tenths * 100) / 1_000);
      const digits = String(tenths);
      const expected = `${digits.slice(0, -1)}.${digits.slice(-1)} credits`;
      if (said !== expected) wrong.push(`${said}, not ${expected}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("an amount of money", () => {
  test.each([
    [900, "€9"],
    [950, "€9.50"],
    [905, "€9.05"],
    [5, "€0.05"],
    [0, "€0"],
  ])("%p cents is %p", (amount, words) => {
    expect(money(amount, "eur")).toBe(words);
  });
});
