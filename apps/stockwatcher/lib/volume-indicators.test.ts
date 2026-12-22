import { describe, expect, test } from "bun:test";
import { relativeVolume, volumeRoc } from "./indicators";

type Series = (number | null)[];

const volumes: Series = Array.from(
  { length: 80 },
  (_, index) => 500 + ((index * 7919) % 1_009),
);

const matches = (actual: Series, expected: Series) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => {
    const reading = actual[index];
    if (value === null || reading === null) expect(reading).toBe(value);
    else expect(reading).toBeCloseTo(value, 8);
  });
};

describe("rate of change of volume", () => {
  test("100 to 150 is +50", () => {
    matches(volumeRoc([100, 150], 1), [null, 50]);
  });

  test("a fall is negative and a fall to nothing is -100", () => {
    matches(volumeRoc([200, 50, 0], 1), [null, -75, -100]);
  });

  test("compares with exactly n bars earlier and is null for the first n", () => {
    matches(volumeRoc([100, 200, 400, 150, 100, 800], 3), [
      null,
      null,
      null,
      50,
      -50,
      100,
    ]);
  });

  test("is null where the base is zero or missing", () => {
    matches(volumeRoc([0, 100, null, 100], 1), [null, null, null, null]);
  });

  test("is null where the bar's own volume is missing", () => {
    matches(volumeRoc([100, null, 120], 1), [null, null, null]);
  });

  test("one missing bar only blanks itself and the bar that uses it as a base", () => {
    matches(volumeRoc([100, 100, null, 200, 200, 300], 2), [
      null,
      null,
      null,
      100,
      null,
      50,
    ]);
  });

  test("a series no longer than n is all null", () => {
    matches(volumeRoc([], 3), []);
    matches(volumeRoc([100], 3), [null]);
    matches(volumeRoc([100, 200, 300], 3), [null, null, null]);
  });

  test("follows the definition on every bar of a longer series", () => {
    const period = 14;
    matches(
      volumeRoc(volumes, period),
      volumes.map((value, index) => {
        const base = volumes[index - period];
        if (value === null || base === undefined || base === null) return null;
        return ((value - base) / base) * 100;
      }),
    );
  });
});

describe("relative volume", () => {
  test("twice the usual volume is 2", () => {
    matches(relativeVolume([100, 100, 100, 200], 3), [null, null, null, 2]);
  });

  test("averages the bars before, not the bar itself", () => {
    // Mean of 100, 200, 300 is 200; including the 400 would give 1.33 or 1.6.
    matches(relativeVolume([100, 200, 300, 400], 3), [null, null, null, 2]);
  });

  test("only the preceding window counts, not older bars", () => {
    matches(relativeVolume([9_000, 100, 300, 50], 2), [
      null,
      null,
      300 / 4_550,
      0.25,
    ]);
  });

  test("a bar with no trading reads 0", () => {
    matches(relativeVolume([100, 100, 0], 2), [null, null, 0]);
  });

  test("is null when the average is zero", () => {
    matches(relativeVolume([0, 0, 500], 2), [null, null, null]);
  });

  test("is null while the window is not full", () => {
    matches(relativeVolume([], 3), []);
    matches(relativeVolume([100, 100, 100], 3), [null, null, null]);
  });

  test("is null while a missing bar is inside the window, then recovers", () => {
    matches(relativeVolume([100, null, 100, 100, 300], 2), [
      null,
      null,
      null,
      null,
      3,
    ]);
  });

  test("is null for a bar without volume", () => {
    matches(relativeVolume([100, 100, null], 2), [null, null, null]);
  });

  test("follows the definition on every bar of a longer series", () => {
    const period = 20;
    matches(
      relativeVolume(volumes, period),
      volumes.map((value, index) => {
        if (index < period || value === null) return null;
        const mean =
          volumes
            .slice(index - period, index)
            .reduce<number>((sum, entry) => sum + (entry ?? 0), 0) / period;
        return value / mean;
      }),
    );
  });
});
