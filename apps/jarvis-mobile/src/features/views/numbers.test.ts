import { describe, expect, test } from "bun:test";
import { compactNumber, niceTicks } from "./numbers";

describe("compactNumber", () => {
  test("leaves small whole numbers as they are", () => {
    expect(compactNumber(12)).toBe("12");
    expect(compactNumber(0)).toBe("0");
    expect(compactNumber(999)).toBe("999");
  });

  test("writes thousands with a k suffix", () => {
    expect(compactNumber(1500)).toBe("1.5k");
  });

  test("writes an exact thousand without a trailing decimal", () => {
    expect(compactNumber(1000)).toBe("1k");
  });

  test("writes millions with an M suffix", () => {
    expect(compactNumber(2_000_000)).toBe("2M");
  });

  test("marks negative numbers with a typographic minus sign", () => {
    expect(compactNumber(-12)).toBe("\u221212");
    expect(compactNumber(-1500)).toBe("\u22121.5k");
    expect(compactNumber(-2_000_000)).toBe("\u22122M");
  });

  test("never prints NaN or Infinity for non-finite input", () => {
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const out = compactNumber(value);
      expect(typeof out).toBe("string");
      expect(out).not.toContain("NaN");
      expect(out).not.toContain("Infinity");
    }
  });
});

const EPS = 1e-9;

const isNiceStep = (step: number): boolean => {
  if (!(step > 0) || !Number.isFinite(step)) return false;
  const power = 10 ** Math.floor(Math.log10(step));
  const mantissa = step / power;
  return [1, 2, 2.5, 5, 10].some((nice) => Math.abs(mantissa - nice) < 1e-6);
};

const expectNiceCover = (
  ticks: number[],
  min: number,
  max: number,
  count: number,
) => {
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  for (const tick of ticks) expect(Number.isFinite(tick)).toBe(true);

  const first = ticks[0] ?? Number.NaN;
  const last = ticks[ticks.length - 1] ?? Number.NaN;
  expect(first).toBeLessThanOrEqual(min + EPS);
  expect(last).toBeGreaterThanOrEqual(max - EPS);

  const step = (ticks[1] ?? Number.NaN) - first;
  expect(isNiceStep(step)).toBe(true);

  for (let i = 1; i < ticks.length; i++) {
    const gap = (ticks[i] ?? Number.NaN) - (ticks[i - 1] ?? Number.NaN);
    expect(Math.abs(gap - step)).toBeLessThan(step * 1e-6);
  }

  for (const tick of ticks) {
    const multiple = tick / step;
    expect(Math.abs(multiple - Math.round(multiple))).toBeLessThan(1e-6);
  }

  const intervals = ticks.length - 1;
  expect(intervals).toBeGreaterThanOrEqual(1);
  expect(intervals).toBeLessThanOrEqual(count * 2);
};

describe("niceTicks", () => {
  test("covers 0..100 with round, evenly spaced ticks", () => {
    expectNiceCover(niceTicks(0, 100), 0, 100, 3);
  });

  test("covers an awkward positive range", () => {
    expectNiceCover(niceTicks(3, 97), 3, 97, 3);
  });

  test("covers a range that crosses zero", () => {
    expectNiceCover(niceTicks(-7, 13), -7, 13, 3);
  });

  test("covers an all-negative range", () => {
    expectNiceCover(niceTicks(-480, -20), -480, -20, 3);
  });

  test("covers a fractional range", () => {
    expectNiceCover(niceTicks(0.013, 0.087), 0.013, 0.087, 3);
  });

  test("covers a large range", () => {
    expectNiceCover(niceTicks(1_234_567, 9_876_543), 1_234_567, 9_876_543, 3);
  });

  test("honours a larger tick count", () => {
    const ticks = niceTicks(0, 1000, 10);
    expectNiceCover(ticks, 0, 1000, 10);
    expect(ticks.length - 1).toBeGreaterThanOrEqual(5);
  });

  test("returns ascending ticks", () => {
    const ticks = niceTicks(12, 345);
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i] ?? Number.NaN).toBeGreaterThan(
        ticks[i - 1] ?? Number.NaN,
      );
    }
  });

  test("still returns a tick span containing the value when min equals max", () => {
    for (const value of [0, 42, -3.5]) {
      const ticks = niceTicks(value, value);
      expect(ticks.length).toBeGreaterThanOrEqual(1);
      for (const tick of ticks) expect(Number.isNaN(tick)).toBe(false);
      expect(ticks[0] ?? Number.NaN).toBeLessThanOrEqual(value);
      expect(ticks[ticks.length - 1] ?? Number.NaN).toBeGreaterThanOrEqual(
        value,
      );
    }
  });
});
