import { describe, expect, test } from "bun:test";
import { money, toMinor } from "./format";

describe("money", () => {
  test("shows no cents by default", () => {
    expect(money(4800, "EUR")).toBe("€48");
    expect(money(4820, "EUR")).toBe("€48");
    expect(money(0, "EUR")).toBe("€0");
  });

  test("shows cents when asked", () => {
    expect(money(4820, "EUR", { cents: true })).toBe("€48.20");
    expect(money(4800, "EUR", { cents: true })).toBe("€48.00");
    expect(money(5, "EUR", { cents: true })).toBe("€0.05");
  });
});

describe("toMinor", () => {
  test.each([
    ["12.3", "EUR", 1230],
    ["12", "EUR", 1200],
    ["-0.05", "EUR", -5],
    ["-12.34", "EUR", -1234],
    ["1000", "JPY", 1000],
    ["1.234", "KWD", 1234],
  ])("reads %s %s as %i", (amount, currency, expected) => {
    expect(toMinor(amount, currency)).toBe(expected);
  });

  test("is exact where floating point is not", () => {
    expect(toMinor("1.15", "EUR")).toBe(115);
    expect(toMinor("19.99", "EUR")).toBe(1999);
    expect(toMinor("4.35", "EUR")).toBe(435);
    expect(toMinor("90071992547409.91", "EUR")).toBe(9007199254740991);
  });

  test("allows extra zero decimals", () => {
    expect(toMinor("12.3400", "EUR")).toBe(1234);
    expect(toMinor("1000.00", "JPY")).toBe(1000);
  });

  test.each([
    ["12.345", "EUR"],
    ["0.001", "EUR"],
    ["1000.5", "JPY"],
  ])("refuses the extra precision in %s %s", (amount, currency) => {
    expect(() => toMinor(amount, currency)).toThrow();
  });

  test.each([
    "",
    "abc",
    "12a",
    "1,5",
    "1.2.3",
    "--5",
    "-",
    ".",
    "NaN",
    "Infinity",
  ])("refuses %p", (amount) => {
    expect(() => toMinor(amount, "EUR")).toThrow();
  });

  test.each(["-0", "-0.00", "0"])("reads %s as plain zero", (amount) => {
    expect(Object.is(toMinor(amount, "EUR"), 0)).toBe(true);
  });
});
