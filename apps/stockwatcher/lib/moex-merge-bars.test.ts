import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { ChartPoint } from "./models";

mock.module("server-only", () => ({}));

type Moex = typeof import("./moex");
let mergeBars: Moex["mergeBars"];

beforeAll(async () => {
  ({ mergeBars } = await import("./moex"));
});

const minute = 60;
const ten = Date.parse("2026-03-02T10:00:00Z") / 1000;

const point = (
  time: number,
  [open, high, low, close]: [number, number, number, number],
  volume: number | null,
): ChartPoint => ({ time, open, high, low, close, volume });

const ohlcv = ({ time, open, high, low, close, volume }: ChartPoint) => ({
  time,
  open,
  high,
  low,
  close,
  volume,
});

describe("merging bars into a larger interval", () => {
  test("takes the first open, highest high, lowest low, last close and total volume", () => {
    const merged = mergeBars(
      [
        point(ten, [10, 12, 9, 11], 100),
        point(ten + 10 * minute, [11, 15, 10, 14], 200),
        point(ten + 20 * minute, [14, 14, 7, 8], 300),
      ],
      30,
    );
    expect(merged.map(ohlcv)).toEqual([
      { time: ten, open: 10, high: 15, low: 7, close: 8, volume: 600 },
    ]);
  });

  test("starts a new bar on each clock boundary", () => {
    const merged = mergeBars(
      [
        point(ten + 50 * minute, [1, 3, 1, 2], 5),
        point(ten + 60 * minute, [2, 4, 2, 3], 7),
        point(ten + 110 * minute, [3, 9, 3, 8], 11),
      ],
      60,
    );
    expect(
      merged.map(({ open, close, volume }) => [open, close, volume]),
    ).toEqual([
      [1, 2, 5],
      [2, 8, 18],
    ]);
  });

  test("hours without trading add no bars", () => {
    const merged = mergeBars(
      [
        point(ten, [1, 1, 1, 1], 5),
        point(ten + 24 * 60 * minute, [2, 2, 2, 2], 6),
      ],
      60,
    );
    expect(merged.map((entry) => entry.volume)).toEqual([5, 6]);
  });

  test("keeps total volume, the extremes and the order over a long series", () => {
    const points = Array.from({ length: 500 }, (_, index) => {
      const open = 100 + ((index * 37) % 23);
      const close = 100 + ((index * 53) % 29);
      return point(
        ten + index * 10 * minute,
        [
          open,
          Math.max(open, close) + (index % 5),
          Math.min(open, close) - (index % 7),
          close,
        ],
        1 + (index % 13),
      );
    });
    const merged = mergeBars(points, 60);
    const sum = (series: ChartPoint[]) =>
      series.reduce((total, entry) => total + (entry.volume ?? 0), 0);
    expect(merged).toHaveLength(Math.ceil(500 / 6));
    expect(sum(merged)).toBe(sum(points));
    expect(Math.max(...merged.map((entry) => entry.high))).toBe(
      Math.max(...points.map((entry) => entry.high)),
    );
    expect(Math.min(...merged.map((entry) => entry.low))).toBe(
      Math.min(...points.map((entry) => entry.low)),
    );
    expect(merged[0]?.open).toBe(points[0]?.open);
    expect(merged.at(-1)?.close).toBe(points.at(-1)?.close);
    const times = merged.map((entry) => entry.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test("merging to the size bars already have changes nothing", () => {
    const points = [
      point(ten, [10, 12, 9, 11], 100),
      point(ten + 10 * minute, [11, 15, 10, 14], 200),
    ];
    expect(mergeBars(points, 10).map(ohlcv)).toEqual(points);
  });

  test("does not modify the bars it is given", () => {
    const points = [
      point(ten, [10, 12, 9, 11], 100),
      point(ten + 10 * minute, [11, 15, 10, 14], 200),
    ];
    const before = structuredClone(points);
    mergeBars(points, 60);
    expect(points).toEqual(before);
  });

  test("no bars merge to no bars", () => {
    expect(mergeBars([], 60)).toEqual([]);
  });
});
