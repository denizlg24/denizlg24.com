import { describe, expect, test } from "bun:test";
import { alignOnto } from "./chart-studio";
import type { ChartPoint } from "./models";

const at = (date: string, clock = "00:00:00") =>
  Date.parse(`${date}T${clock}Z`) / 1000;

const point = (time: number, close: number): ChartPoint => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: null,
});

const bars = (...dates: string[]) => dates.map((date) => ({ time: at(date) }));

describe("aligning one dated series onto another", () => {
  test("each date takes the latest value at or before it", () => {
    expect(
      alignOnto(bars("2026-03-02", "2026-03-04", "2026-03-06", "2026-03-10"), [
        point(at("2026-03-02"), 10),
        point(at("2026-03-03"), 20),
        point(at("2026-03-05"), 30),
        point(at("2026-03-06"), 40),
      ]),
    ).toEqual([10, 20, 40, 40]);
  });

  test("dates before the first value are null", () => {
    expect(
      alignOnto(bars("2026-03-02", "2026-03-03", "2026-03-04"), [
        point(at("2026-03-04"), 7),
      ]),
    ).toEqual([null, null, 7]);
  });

  test("a value one second in the future is not used", () => {
    const main = [{ time: 1_000 }];
    expect(alignOnto(main, [point(1_001, 5)])).toEqual([null]);
    expect(alignOnto(main, [point(999, 4), point(1_001, 5)])).toEqual([4]);
    expect(alignOnto(main, [point(1_000, 5)])).toEqual([5]);
  });

  test("changing later values never changes earlier dates", () => {
    const main = Array.from({ length: 60 }, (_, index) => ({
      time: index * 100,
    }));
    const other = Array.from({ length: 40 }, (_, index) =>
      point(index * 150 + 50, index + 1),
    );
    const cutoff = 3_000;
    const altered = other.map((entry) =>
      entry.time > cutoff ? point(entry.time, -1) : entry,
    );
    const known = main.filter((entry) => entry.time <= cutoff).length;
    expect(alignOnto(main, altered).slice(0, known)).toEqual(
      alignOnto(main, other).slice(0, known),
    );
  });

  test("matches a plain search on every date", () => {
    const main = Array.from({ length: 90 }, (_, index) => ({
      time: 500 + index * 70,
    }));
    const other = Array.from({ length: 50 }, (_, index) =>
      point(1_000 + index * 110, index + 1),
    );
    expect(alignOnto(main, other)).toEqual(
      main.map(
        ({ time }) =>
          other.filter((entry) => entry.time <= time).at(-1)?.close ?? null,
      ),
    );
  });

  test("a value of zero is carried, not treated as missing", () => {
    expect(
      alignOnto(bars("2026-03-02", "2026-03-03"), [point(at("2026-03-02"), 0)]),
    ).toEqual([0, 0]);
  });

  test("the result has one entry per date, whatever the other series holds", () => {
    expect(alignOnto([], [point(1, 1)])).toEqual([]);
    expect(alignOnto(bars("2026-03-02", "2026-03-03"), [])).toEqual([
      null,
      null,
    ]);
  });

  test("tolerance matches the same date stamped at a later open, and no further", () => {
    // London opens at 08:00 UTC, New York at 14:30.
    const london = [
      { time: at("2026-03-02", "08:00:00") },
      { time: at("2026-03-03", "08:00:00") },
    ];
    const newYork = [
      point(at("2026-03-02", "14:30:00"), 1),
      point(at("2026-03-03", "14:30:00"), 2),
    ];
    expect(alignOnto(london, newYork)).toEqual([null, 1]);
    expect(alignOnto(london, newYork, 12 * 3_600)).toEqual([1, 2]);
  });
});

describe("aligning with no tolerance", () => {
  test("uses a value stamped at the same second but not one second later", () => {
    const main = [{ time: 1_000 }];
    expect(alignOnto(main, [point(1_000, 5)], 0)).toEqual([5]);
    expect(alignOnto(main, [point(1_001, 5)], 0)).toEqual([null]);
    expect(alignOnto(main, [point(999, 4), point(1_001, 5)], 0)).toEqual([4]);
  });

  test("matches a plain search on every intraday bar", () => {
    const main = Array.from({ length: 90 }, (_, index) => ({
      time: 500 + index * 70,
    }));
    const other = Array.from({ length: 50 }, (_, index) =>
      point(1_000 + index * 110, index + 1),
    );
    expect(alignOnto(main, other, 0)).toEqual(
      main.map(
        ({ time }) =>
          other.filter((entry) => entry.time <= time).at(-1)?.close ?? null,
      ),
    );
  });
});
