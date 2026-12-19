import { describe, expect, test } from "bun:test";

import { RowHeights } from "./row-heights";

function rows(count: number, estimate = 20): RowHeights {
  const heights = new RowHeights(estimate);
  heights.resize(count);
  return heights;
}

/** Deterministic heights for the reference comparison. */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe("RowHeights estimates", () => {
  test("keeps the estimate it was built with", () => {
    expect(new RowHeights(18).estimate).toBe(18);
  });

  test("starts empty", () => {
    const heights = new RowHeights(20);
    expect(heights.count).toBe(0);
    expect(heights.total).toBe(0);
  });

  test("every row starts at the estimate", () => {
    const heights = rows(5);
    expect(heights.count).toBe(5);
    for (let row = 0; row < 5; row += 1) expect(heights.get(row)).toBe(20);
    expect(heights.total).toBe(100);
  });
});

describe("RowHeights.set", () => {
  test("a new height reports a change and is stored", () => {
    const heights = rows(5);
    expect(heights.set(2, 50)).toBe(true);
    expect(heights.get(2)).toBe(50);
  });

  test("setting the same height again reports no change", () => {
    const heights = rows(5);
    heights.set(2, 50);
    expect(heights.set(2, 50)).toBe(false);
  });

  test("setting a row to the estimate it already has reports no change", () => {
    const heights = rows(5);
    expect(heights.set(0, 20)).toBe(false);
    expect(heights.total).toBe(100);
  });

  test("a measurement only touches its own row", () => {
    const heights = rows(5);
    heights.set(2, 50);
    expect([0, 1, 3, 4].map((row) => heights.get(row))).toEqual([
      20, 20, 20, 20,
    ]);
  });
});

describe("RowHeights offsets", () => {
  test("offsetOf is the sum of every earlier row", () => {
    const heights = rows(5);
    heights.set(1, 35);
    heights.set(2, 50);
    expect(heights.offsetOf(0)).toBe(0);
    expect(heights.offsetOf(1)).toBe(20);
    expect(heights.offsetOf(2)).toBe(55);
    expect(heights.offsetOf(3)).toBe(105);
    expect(heights.offsetOf(4)).toBe(125);
  });

  test("offsetOf one past the last row is the total", () => {
    const heights = rows(5);
    heights.set(4, 60);
    expect(heights.offsetOf(5)).toBe(heights.total);
    expect(heights.total).toBe(140);
  });

  test("total follows every measurement", () => {
    const heights = rows(3);
    heights.set(0, 10);
    expect(heights.total).toBe(50);
    heights.set(0, 40);
    expect(heights.total).toBe(80);
    heights.set(2, 0);
    expect(heights.total).toBe(60);
  });
});

describe("RowHeights.indexAt", () => {
  const heights = rows(5);
  heights.set(2, 50);
  // tops: 0, 20, 40, 90, 110; total 130

  test.each([
    [0, 0],
    [19, 0],
    [20, 1],
    [39.5, 1],
    [40, 2],
    [89, 2],
    [90, 3],
    [110, 4],
    [129, 4],
  ])("pixel %d is row %i", (y, row) => {
    expect(heights.indexAt(y)).toBe(row);
  });

  test("a pixel above the list clamps to the first row", () => {
    expect(heights.indexAt(-1)).toBe(0);
    expect(heights.indexAt(-500)).toBe(0);
  });

  test("a pixel at or below the end clamps to the last row", () => {
    expect(heights.indexAt(130)).toBe(4);
    expect(heights.indexAt(10_000)).toBe(4);
  });

  test("an empty list answers 0", () => {
    const empty = new RowHeights(20);
    expect(empty.indexAt(0)).toBe(0);
    expect(empty.indexAt(100)).toBe(0);
    expect(empty.indexAt(-5)).toBe(0);
  });

  test("a single row covers every pixel", () => {
    const one = rows(1);
    expect(one.indexAt(-1)).toBe(0);
    expect(one.indexAt(10)).toBe(0);
    expect(one.indexAt(1000)).toBe(0);
  });
});

describe("RowHeights.resize", () => {
  test("growing keeps measurements and gives new rows the estimate", () => {
    const heights = rows(3);
    heights.set(1, 70);
    heights.resize(6);
    expect(heights.count).toBe(6);
    expect(heights.get(1)).toBe(70);
    expect([3, 4, 5].map((row) => heights.get(row))).toEqual([20, 20, 20]);
    expect(heights.total).toBe(20 + 70 + 20 + 60);
  });

  test("shrinking drops the rows past the new count", () => {
    const heights = rows(5);
    heights.set(0, 30);
    heights.set(4, 90);
    heights.resize(2);
    expect(heights.count).toBe(2);
    expect(heights.total).toBe(50);
    expect(heights.indexAt(10_000)).toBe(1);
  });

  test("rows regrown after a shrink are new rows at the estimate", () => {
    const heights = rows(5);
    heights.set(3, 90);
    heights.resize(3);
    heights.resize(5);
    expect(heights.get(3)).toBe(20);
    expect(heights.total).toBe(100);
  });

  test("resizing to zero empties the list", () => {
    const heights = rows(4);
    heights.set(1, 50);
    heights.resize(0);
    expect(heights.count).toBe(0);
    expect(heights.total).toBe(0);
    expect(heights.indexAt(30)).toBe(0);
  });

  test("resizing to the same count changes nothing", () => {
    const heights = rows(4);
    heights.set(1, 50);
    heights.resize(4);
    expect(heights.get(1)).toBe(50);
    expect(heights.total).toBe(110);
  });
});

describe("RowHeights.reset", () => {
  test("drops every measurement and sets the count", () => {
    const heights = rows(5);
    heights.set(0, 100);
    heights.set(3, 7);
    heights.reset(4);
    expect(heights.count).toBe(4);
    for (let row = 0; row < 4; row += 1) expect(heights.get(row)).toBe(20);
    expect(heights.total).toBe(80);
    expect(heights.offsetOf(3)).toBe(60);
  });

  test("can grow while resetting", () => {
    const heights = rows(2);
    heights.set(1, 100);
    heights.reset(6);
    expect(heights.count).toBe(6);
    expect(heights.total).toBe(120);
  });
});

describe("RowHeights against a reference", () => {
  test("offsets, total and indexAt match plain prefix sums over many rows", () => {
    const count = 20_000;
    const random = lcg(42);
    const heights = rows(count, 18);
    const reference = Array.from({ length: count }, () => 18);
    for (let i = 0; i < 5_000; i += 1) {
      const row = Math.floor(random() * count);
      const height = 18 + Math.floor(random() * 5) * 18;
      const changed = heights.set(row, height);
      expect(changed).toBe(reference[row] !== height);
      reference[row] = height;
    }
    const prefix = [0];
    for (const h of reference) prefix.push((prefix.at(-1) ?? 0) + h);
    expect(heights.total).toBe(prefix[count] ?? -1);
    for (let i = 0; i < 500; i += 1) {
      const row = Math.floor(random() * count);
      expect(heights.offsetOf(row)).toBe(prefix[row] ?? -1);
      const top = prefix[row] ?? 0;
      const height = reference[row] ?? 0;
      expect(heights.indexAt(top)).toBe(row);
      expect(heights.indexAt(top + height - 1)).toBe(row);
    }
  });
});
