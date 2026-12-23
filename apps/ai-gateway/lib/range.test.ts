import { describe, expect, test } from "bun:test";
import {
  bucketStarts,
  DAY,
  parseRange,
  RANGE_MS,
  RANGES,
  rangeWindow,
  windowOf,
} from "./range";

const NOW = 1_800_000_123_457;

test("ranges are their names in milliseconds", () => {
  expect(DAY).toBe(86_400_000);
  expect(RANGE_MS).toEqual({
    "1h": 3_600_000,
    "24h": 86_400_000,
    "7d": 604_800_000,
    "30d": 2_592_000_000,
  });
});

test("a range is read by name, anything else is the fallback", () => {
  for (const range of RANGES) expect(parseRange(range)).toBe(range);
  for (const bad of [null, undefined, "", "2h", "toString"]) {
    expect(parseRange(bad, "7d")).toBe("7d");
  }
});

test("a range's window ends now", () => {
  for (const range of RANGES) {
    const { from, to } = rangeWindow(range, NOW);
    expect(to).toBe(NOW);
    expect(from).toBe(NOW - RANGE_MS[range]);
  }
});

describe("buckets", () => {
  test("cover the window, aligned to the epoch and evenly spaced", () => {
    const starts = bucketStarts({ from: 130, to: 455, bucket: 100 });
    expect(starts).toEqual([100, 200, 300, 400]);
  });

  test("stay at or under the limit wherever the window starts", () => {
    for (const span of [90_000, 3_600_000, 5_000_000, DAY, 30 * DAY]) {
      for (const limit of [10, 60, 120]) {
        for (const shift of [0, 1, 29_999, 1_234_567]) {
          const from = 1_800_000_000_000 + shift;
          const window = windowOf(from, from + span, limit);
          expect(bucketStarts(window).length).toBeLessThanOrEqual(limit);
        }
      }
    }
  });
});
