import { describe, expect, test } from "bun:test";
import {
  count,
  duration,
  exact,
  formatBytes,
  percent,
  rate,
  score,
  shortAge,
  tokensPerSecond,
  usd,
} from "./format";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("missing numbers", () => {
  test("print alike whether null or undefined, never as a number", () => {
    for (const format of [count, exact, duration, usd, percent, rate, score]) {
      expect(format(null)).toBe(format(undefined));
      expect(format(null)).not.toMatch(/\d|null|undefined|NaN/);
    }
  });
});

describe("numbers", () => {
  test("exact keeps every digit", () => {
    expect(exact(1_234_567).replace(/\D/g, "")).toBe("1234567");
    expect(exact(0)).toBe("0");
  });

  test("a small count is written out", () => {
    expect(count(0)).toBe("0");
    expect(count(7)).toBe("7");
    expect(count(999)).toBe("999");
  });

  test("a share reads as a percentage", () => {
    expect(percent(0.5)).toMatch(/^50(\.0+)?\s?%$/);
    expect(percent(1)).toMatch(/^100(\.0+)?\s?%$/);
    expect(percent(0)).toMatch(/^0(\.0+)?\s?%$/);
  });

  test("money is in dollars", () => {
    expect(usd(1.5)).toBe("$1.50");
  });

  test("a short duration is in milliseconds", () => {
    expect(duration(500)).toMatch(/^500\s?ms$/);
  });

  test("no bytes are 0", () => {
    expect(formatBytes(0)).toMatch(/^0\s?B$/);
  });
});

describe("tokens per second", () => {
  test("divides tokens by seconds", () => {
    expect(tokensPerSecond(100, 2000)).toBe(50);
  });

  test("is zero for no tokens over a known time", () => {
    expect(tokensPerSecond(0, 2000)).toBe(0);
  });

  test("is null without both numbers", () => {
    expect(tokensPerSecond(null, 2000)).toBeNull();
    expect(tokensPerSecond(100, null)).toBeNull();
    expect(tokensPerSecond(null, null)).toBeNull();
  });

  test("is never infinite", () => {
    expect(tokensPerSecond(100, 0)).toBeNull();
  });
});

describe("a short age", () => {
  test.each([
    [0, "now"],
    [999, "now"],
    [1000, "1s"],
    [12_000, "12s"],
    [44_000, "44s"],
    [46_000, "1m"],
    [MINUTE, "1m"],
    [4 * MINUTE, "4m"],
    [3 * HOUR, "3h"],
    [2 * DAY, "2d"],
    [30 * DAY, "30d"],
  ])("%d ms ago is %s", (ago, expected) => {
    expect(shortAge(NOW - ago, NOW)).toBe(expected);
  });

  test("looks ahead too", () => {
    expect(shortAge(NOW + 5 * HOUR, NOW)).toBe("in 5h");
    expect(shortAge(NOW + 10 * MINUTE, NOW)).toBe("in 10m");
  });

  test("is a date past two months", () => {
    const age = shortAge(NOW - 100 * DAY, NOW);
    expect(age).not.toMatch(/^\d+[a-z]$/);
    expect(age).toMatch(/\d/);
  });
});
