import { describe, expect, it } from "bun:test";

import {
  linePath,
  nearestIndex,
  niceTicks,
  seriesStyle,
  timeTicks,
} from "./chart";

describe("seriesStyle", () => {
  it("gives the first four series four different colours", () => {
    const colours = [0, 1, 2, 3].map((i) => seriesStyle(i).color);
    expect(new Set(colours).size).toBe(4);
  });

  it("cycles the colours every four series", () => {
    for (let i = 0; i < 12; i++) {
      expect(seriesStyle(i + 4).color).toBe(seriesStyle(i).color);
    }
  });

  it("draws solid, then dashed, then dotted, four series each", () => {
    expect([0, 1, 2, 3].map((i) => seriesStyle(i).dash)).toEqual([
      "",
      "",
      "",
      "",
    ]);
    expect([4, 5, 6, 7].map((i) => seriesStyle(i).dash)).toEqual([
      "5 3",
      "5 3",
      "5 3",
      "5 3",
    ]);
    expect([8, 9, 10, 11].map((i) => seriesStyle(i).dash)).toEqual([
      "1.5 2.5",
      "1.5 2.5",
      "1.5 2.5",
      "1.5 2.5",
    ]);
  });

  it("repeats after twelve series", () => {
    for (let i = 0; i < 12; i++) {
      expect(seriesStyle(i + 12)).toEqual(seriesStyle(i));
      expect(seriesStyle(i + 24)).toEqual(seriesStyle(i));
    }
  });

  it("treats a negative index as 0", () => {
    expect(seriesStyle(-1)).toEqual(seriesStyle(0));
    expect(seriesStyle(-5)).toEqual(seriesStyle(0));
  });
});

function isNiceStep(step: number): boolean {
  if (!(step > 0)) return false;
  const power = 10 ** Math.floor(Math.log10(step));
  const mantissa = step / power;
  return [1, 2, 2.5, 5, 10].some(
    (candidate) => Math.abs(mantissa - candidate) < 1e-9,
  );
}

function expectNiceCover(ticks: number[], min: number, max: number): void {
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  const first = ticks[0] ?? Number.NaN;
  const last = ticks.at(-1) ?? Number.NaN;
  const step = (ticks[1] ?? Number.NaN) - first;
  expect(isNiceStep(step)).toBe(true);
  for (let i = 1; i < ticks.length; i++) {
    const gap = (ticks[i] ?? Number.NaN) - (ticks[i - 1] ?? Number.NaN);
    expect(gap).toBeGreaterThan(0);
    expect(Math.abs(gap - step)).toBeLessThan(step * 1e-6);
  }
  const slack = step * 1e-9;
  expect(first).toBeLessThanOrEqual(min + slack);
  expect(last).toBeGreaterThanOrEqual(max - slack);
}

describe("niceTicks", () => {
  it("covers ranges with ascending ticks on 1/2/2.5/5 steps", () => {
    const ranges: [number, number][] = [
      [0, 100],
      [0, 1],
      [3, 97],
      [-5, 5],
      [0.001, 0.0037],
      [1e9, 3.5e9],
      [12.3, 12.9],
      [-100, -20],
      [0, 7],
      [99.5, 100.2],
      [0, 0.03],
    ];
    for (const [min, max] of ranges) {
      expectNiceCover(niceTicks(min, max), min, max);
    }
  });

  it("covers ranges for other tick counts", () => {
    for (const count of [2, 6, 10]) {
      expectNiceCover(niceTicks(0, 1234, count), 0, 1234);
      expectNiceCover(niceTicks(-0.5, 0.75, count), -0.5, 0.75);
    }
  });

  it("widens a flat range around its value", () => {
    for (const value of [5, -3, 1000, 0.25]) {
      const ticks = niceTicks(value, value);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      const first = ticks[0] ?? Number.NaN;
      const last = ticks.at(-1) ?? Number.NaN;
      expect(first).toBeLessThan(last);
      expect(first).toBeLessThanOrEqual(value);
      expect(last).toBeGreaterThanOrEqual(value);
    }
  });

  it("never widens a flat non-negative range below 0", () => {
    for (const value of [0, 0.5, 1, 3]) {
      const ticks = niceTicks(value, value);
      expect(ticks[0] ?? Number.NaN).toBeGreaterThanOrEqual(0);
      expect(ticks.at(-1) ?? Number.NaN).toBeGreaterThan(ticks[0] ?? 0);
    }
  });

  it("returns [0, 1] for non-finite bounds", () => {
    expect(niceTicks(Number.NaN, 1)).toEqual([0, 1]);
    expect(niceTicks(0, Number.POSITIVE_INFINITY)).toEqual([0, 1]);
    expect(niceTicks(Number.NEGATIVE_INFINITY, 0)).toEqual([0, 1]);
  });
});

describe("timeTicks", () => {
  it("returns nothing when end is not after start", () => {
    expect(timeTicks(10_000, 10_000, 5)).toEqual([]);
    expect(timeTicks(10_000, 5_000, 5)).toEqual([]);
  });

  it("keeps ticks ascending within [start, end]", () => {
    const start = new Date(2026, 11, 18, 10, 7, 13, 456).getTime();
    for (const span of [5 * 60_000, 3_600_000, 6 * 3_600_000, 7 * 86_400_000]) {
      const ticks = timeTicks(start, start + span, 5);
      expect(ticks.length).toBeGreaterThan(0);
      for (const tick of ticks) {
        expect(tick).toBeGreaterThanOrEqual(start);
        expect(tick).toBeLessThanOrEqual(start + span);
      }
      for (let i = 1; i < ticks.length; i++) {
        expect(ticks[i] ?? 0).toBeGreaterThan(ticks[i - 1] ?? 0);
      }
    }
  });

  it("lands on whole local minutes for an hour", () => {
    const start = new Date(2026, 11, 18, 10, 7, 13, 456).getTime();
    for (const tick of timeTicks(start, start + 3_600_000, 4)) {
      const date = new Date(tick);
      expect(date.getSeconds()).toBe(0);
      expect(date.getMilliseconds()).toBe(0);
    }
  });

  it("lands on whole local hours for a week", () => {
    const start = new Date(2026, 11, 11, 10, 7, 13, 456).getTime();
    for (const tick of timeTicks(start, start + 7 * 86_400_000, 6)) {
      const date = new Date(tick);
      expect(date.getMinutes()).toBe(0);
      expect(date.getSeconds()).toBe(0);
      expect(date.getMilliseconds()).toBe(0);
    }
  });
});

describe("nearestIndex", () => {
  const points = [{ ts: 0 }, { ts: 10 }, { ts: 20 }];

  it("returns -1 for no points", () => {
    expect(nearestIndex([], 5)).toBe(-1);
  });

  it("finds the closest point", () => {
    expect(nearestIndex(points, 4)).toBe(0);
    expect(nearestIndex(points, 6)).toBe(1);
    expect(nearestIndex(points, 20)).toBe(2);
  });

  it("prefers the earlier point on a tie", () => {
    expect(nearestIndex(points, 5)).toBe(0);
    expect(nearestIndex(points, 15)).toBe(1);
  });

  it("clamps to the ends outside the range", () => {
    expect(nearestIndex(points, -100)).toBe(0);
    expect(nearestIndex(points, 1000)).toBe(2);
  });

  it("works with a single point", () => {
    expect(nearestIndex([{ ts: 42 }], 0)).toBe(0);
  });
});

type Command = { op: "M" | "L"; x: number; y: number };

function commands(path: string): Command[] {
  const result: Command[] = [];
  const pattern =
    /([ML])\s*(-?[\d.]+(?:e[-+]?\d+)?)[\s,]+(-?[\d.]+(?:e[-+]?\d+)?)/g;
  for (const match of path.matchAll(pattern)) {
    const op = match[1] === "M" ? "M" : "L";
    result.push({ op, x: Number(match[2]), y: Number(match[3]) });
  }
  return result;
}

const identity = (value: number): number => value;

describe("linePath", () => {
  it("returns an empty path for no points", () => {
    expect(linePath([], identity, identity, 100)).toBe("");
  });

  it("moves to the first point and draws lines through the rest", () => {
    const path = linePath(
      [
        { ts: 0, value: 1 },
        { ts: 10, value: 2 },
        { ts: 20, value: 3 },
      ],
      identity,
      identity,
      15,
    );
    expect(commands(path)).toEqual([
      { op: "M", x: 0, y: 1 },
      { op: "L", x: 10, y: 2 },
      { op: "L", x: 20, y: 3 },
    ]);
  });

  it("draws a single point as a lone move", () => {
    expect(
      commands(linePath([{ ts: 5, value: 7 }], identity, identity, 10)),
    ).toEqual([{ op: "M", x: 5, y: 7 }]);
  });

  it("maps points through the x and y scales", () => {
    const path = linePath(
      [
        { ts: 1, value: 10 },
        { ts: 2, value: 20 },
      ],
      (ts) => ts * 2,
      (value) => 100 - value,
      10,
    );
    expect(commands(path)).toEqual([
      { op: "M", x: 2, y: 90 },
      { op: "L", x: 4, y: 80 },
    ]);
  });

  it("lifts the pen across a gap longer than gapMs", () => {
    const path = linePath(
      [
        { ts: 0, value: 1 },
        { ts: 10, value: 2 },
        { ts: 40, value: 3 },
        { ts: 50, value: 4 },
      ],
      identity,
      identity,
      15,
    );
    expect(commands(path)).toEqual([
      { op: "M", x: 0, y: 1 },
      { op: "L", x: 10, y: 2 },
      { op: "M", x: 40, y: 3 },
      { op: "L", x: 50, y: 4 },
    ]);
  });

  it("keeps drawing across a gap of exactly gapMs", () => {
    const path = linePath(
      [
        { ts: 0, value: 1 },
        { ts: 15, value: 2 },
      ],
      identity,
      identity,
      15,
    );
    expect(commands(path).map((c) => c.op)).toEqual(["M", "L"]);
  });

  it("skips non-finite values and starts a new segment after them", () => {
    const path = linePath(
      [
        { ts: 0, value: 1 },
        { ts: 10, value: Number.NaN },
        { ts: 20, value: 3 },
        { ts: 30, value: Number.POSITIVE_INFINITY },
        { ts: 40, value: 5 },
        { ts: 50, value: 6 },
      ],
      identity,
      identity,
      100,
    );
    expect(commands(path)).toEqual([
      { op: "M", x: 0, y: 1 },
      { op: "M", x: 20, y: 3 },
      { op: "M", x: 40, y: 5 },
      { op: "L", x: 50, y: 6 },
    ]);
  });

  it("starts at the first finite value", () => {
    const path = linePath(
      [
        { ts: 0, value: Number.NaN },
        { ts: 10, value: 2 },
        { ts: 20, value: 3 },
      ],
      identity,
      identity,
      100,
    );
    expect(commands(path)).toEqual([
      { op: "M", x: 10, y: 2 },
      { op: "L", x: 20, y: 3 },
    ]);
  });
});
