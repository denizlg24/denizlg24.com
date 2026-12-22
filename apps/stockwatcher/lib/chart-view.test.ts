import { describe, expect, test } from "bun:test";
import {
  type BarClock,
  barClocks,
  barGeometry,
  type ChartWindow,
  candlePaths,
  clampWindow,
  extent,
  histogramPaths,
  linearTicks,
  linePath,
  logTicks,
  MIN_BARS,
  panWindow,
  timeTicks,
  zoomWindow,
} from "./chart-view";

const size = (window: ChartWindow) => window.to - window.from;

const expectInside = (window: ChartWindow, total: number) => {
  expect(Number.isInteger(window.from)).toBe(true);
  expect(Number.isInteger(window.to)).toBe(true);
  expect(window.from).toBeGreaterThanOrEqual(0);
  expect(window.to).toBeLessThanOrEqual(total);
  expect(size(window)).toBeGreaterThanOrEqual(Math.min(MIN_BARS, total));
};

const totals = [0, 1, 2, MIN_BARS - 1, MIN_BARS, MIN_BARS + 1, 100, 5_000];

describe("window bounds", () => {
  test("a clamped window is inside the data and never below the minimum", () => {
    for (const total of totals)
      for (const from of [-1_000, -1, 0, 0.4, 7, 99, 4_999, 5_000, 90_000])
        for (const count of [-5, 0, 1, MIN_BARS, 12.6, 80, 5_000, 90_000])
          expectInside(clampWindow(from, count, total), total);
  });

  test("a window that already fits is left alone", () => {
    expect(clampWindow(40, 30, 100)).toEqual({ from: 40, to: 70 });
    expect(clampWindow(0, 100, 100)).toEqual({ from: 0, to: 100 });
  });

  test("a window past an edge moves in without changing size", () => {
    expect(clampWindow(-10, 30, 100)).toEqual({ from: 0, to: 30 });
    expect(clampWindow(90, 30, 100)).toEqual({ from: 70, to: 100 });
  });

  test("fewer bars than the minimum are all shown", () => {
    expect(clampWindow(3, 2, 5)).toEqual({ from: 0, to: 5 });
  });

  test("no bars give an empty window and one bar shows itself", () => {
    expect(clampWindow(0, 50, 0)).toEqual({ from: 0, to: 0 });
    expect(clampWindow(0, 50, 1)).toEqual({ from: 0, to: 1 });
  });

  test("any chain of zooms and pans stays inside the data", () => {
    for (const total of totals) {
      let window = clampWindow(0, total, total);
      for (let step = 0; step < 400; step += 1) {
        const factor = [0.5, 1.25, 0.9, 3, 0.1, 1.1][step % 6];
        const fraction = ((step * 37) % 101) / 100;
        window = zoomWindow(window, total, factor, fraction);
        expectInside(window, total);
        window = panWindow(window, total, ((step * 53) % 211) - 105);
        expectInside(window, total);
      }
    }
  });
});

describe("zoom", () => {
  test("halving about a quarter keeps that bar a quarter of the way in", () => {
    // Bar 450 sits at 0.25 of [400, 600); of 100 bars that puts the left edge at 425.
    expect(zoomWindow({ from: 400, to: 600 }, 1_000, 0.5, 0.25)).toEqual({
      from: 425,
      to: 525,
    });
  });

  test.each([0, 0.2, 0.5, 0.8, 1])(
    "the anchor at %d of the width stays put, to within a bar",
    (fraction) => {
      const before = { from: 1_000, to: 1_400 };
      const anchor = before.from + size(before) * fraction;
      for (const factor of [0.25, 0.5, 0.77, 0.9, 1.1, 1.5, 2]) {
        const after = zoomWindow(before, 5_000, factor, fraction);
        expect(Math.abs(size(after) - 400 * factor)).toBeLessThanOrEqual(1);
        expect(
          Math.abs(after.from + size(after) * fraction - anchor),
        ).toBeLessThanOrEqual(1);
      }
    },
  );

  test("zooming in and back out returns to about the same window", () => {
    const before = { from: 1_000, to: 1_400 };
    for (const factor of [0.5, 0.7, 0.8, 0.9])
      for (const fraction of [0, 0.3, 0.5, 1]) {
        const back = zoomWindow(
          zoomWindow(before, 5_000, factor, fraction),
          5_000,
          1 / factor,
          fraction,
        );
        expect(Math.abs(back.from - before.from)).toBeLessThanOrEqual(2);
        expect(Math.abs(back.to - before.to)).toBeLessThanOrEqual(2);
      }
  });

  test("zooming in stops at the minimum and then stays where it is", () => {
    let window: ChartWindow = { from: 400, to: 600 };
    for (let step = 0; step < 30; step += 1)
      window = zoomWindow(window, 1_000, 0.7, 0.5);
    expect(size(window)).toBe(MIN_BARS);
    for (const fraction of [0, 0.5, 1])
      expect(zoomWindow(window, 1_000, 0.5, fraction)).toEqual(window);
  });

  test("zooming out stops at all the data", () => {
    expect(zoomWindow({ from: 400, to: 600 }, 1_000, 100, 0.5)).toEqual({
      from: 0,
      to: 1_000,
    });
  });

  test("zooming out at an edge grows into the data", () => {
    expect(zoomWindow({ from: 0, to: 100 }, 1_000, 2, 0.5)).toEqual({
      from: 0,
      to: 200,
    });
    expect(zoomWindow({ from: 900, to: 1_000 }, 1_000, 2, 0.5)).toEqual({
      from: 800,
      to: 1_000,
    });
  });

  test("a gentle zoom step always changes the size, even near the minimum", () => {
    for (let count = MIN_BARS + 1; count <= 60; count += 1) {
      const window = { from: 100, to: 100 + count };
      expect(size(zoomWindow(window, 1_000, 0.9, 0.5))).toBeLessThan(count);
      expect(size(zoomWindow(window, 1_000, 1.1, 0.5))).toBeGreaterThan(count);
    }
  });
});

describe("pan", () => {
  const window = { from: 400, to: 460 };

  test("moves by whole bars, positive towards the latest", () => {
    expect(panWindow(window, 1_000, 25)).toEqual({ from: 425, to: 485 });
    expect(panWindow(window, 1_000, -25)).toEqual({ from: 375, to: 435 });
    expect(panWindow(window, 1_000, 0)).toEqual(window);
  });

  test("stops at either edge with its size unchanged", () => {
    expect(panWindow(window, 1_000, 10_000)).toEqual({ from: 940, to: 1_000 });
    expect(panWindow(window, 1_000, -10_000)).toEqual({ from: 0, to: 60 });
  });

  test("the whole history has nowhere to pan", () => {
    const all = { from: 0, to: 300 };
    expect(panWindow(all, 300, 50)).toEqual(all);
    expect(panWindow(all, 300, -50)).toEqual(all);
  });
});

describe("empty data and a single bar", () => {
  const candle = { open: 10, high: 12, low: 9, close: 11 };
  const flat = { open: 10, high: 10, low: 10, close: 10 };
  const toY = (price: number) => 200 - price;

  test("zoom and pan have nothing to do", () => {
    for (const total of [0, 1]) {
      const window = { from: 0, to: total };
      expect(zoomWindow(window, total, 0.5, 0.5)).toEqual(window);
      expect(zoomWindow(window, total, 2, 1)).toEqual(window);
      expect(panWindow(window, total, 5)).toEqual(window);
      expect(panWindow(window, total, -5)).toEqual(window);
    }
  });

  test("paths never contain NaN", () => {
    for (const bars of [[], [candle], [flat]]) {
      const window = { from: 0, to: bars.length };
      const close = (index: number) => bars[index]?.close ?? null;
      const paths = [
        linePath(close, window, bars.length, 8, toY),
        ...(["candles", "hollow", "bars"] as const).flatMap((mode) =>
          Object.values(candlePaths(bars, window, 8, toY, mode)),
        ),
        ...Object.values(histogramPaths(close, () => true, window, 8, toY)),
      ];
      for (const path of paths) expect(path).not.toMatch(/NaN|Infinity/);
    }
  });

  test("a single candle is drawn", () => {
    const paths = candlePaths([candle], { from: 0, to: 1 }, 8, toY);
    expect(paths.upBody + paths.upWick).not.toBe("");
    expect(paths.downBody + paths.downWick).toBe("");
  });

  test("axis ticks stay finite when all values are equal", () => {
    for (const ticks of [
      linearTicks(10, 10, 5),
      linearTicks(0, 0, 5),
      logTicks(10, 10, 5),
    ])
      expect(ticks.every(Number.isFinite)).toBe(true);
  });

  test("time labels cover one bar and vanish with none", () => {
    const none: BarClock[] = barClocks([]);
    expect(none).toEqual([]);
    expect(timeTicks(none, { from: 0, to: 0 }, 8)).toEqual([]);
    const one = barClocks([Date.parse("2026-03-02T14:30:00Z") / 1000]);
    expect(one).toEqual([{ year: 2026, month: 3, day: 2, minutes: 870 }]);
    for (const tick of timeTicks(one, { from: 0, to: 1 }, 8)) {
      expect(tick.index).toBe(0);
      expect(tick.label).not.toMatch(/NaN|undefined|Invalid/);
    }
  });

  test("the extent of nothing is null and skips missing values", () => {
    expect(extent([])).toBeNull();
    expect(extent([null, null])).toBeNull();
    expect(extent([null, 4, -2, null])).toEqual({ low: -2, high: 4 });
    expect(extent([5])).toEqual({ low: 5, high: 5 });
  });

  test("bar bodies are odd whole pixels at any zoom", () => {
    for (const slot of [0.2, 1, 2, 3.7, 8, 41, 900]) {
      const { body } = barGeometry(slot);
      expect(Number.isInteger(body)).toBe(true);
      expect(body % 2).toBe(1);
    }
  });
});
