import { afterEach, describe, expect, test } from "bun:test";
import { type Channel, type Day, squareWave, toChannels } from "./waveform";

const originalZone = process.env.TZ;

afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

/** Consecutive UTC days from `start`. */
function run(start: string, counts: readonly number[]): Day[] {
  const from = Date.parse(`${start}T00:00:00Z`);
  return counts.map((count, i) => ({
    date: new Date(from + i * 86_400_000).toISOString().slice(0, 10),
    count,
  }));
}

function dates(channels: Channel[]) {
  return channels.map(({ days }) => days.map((day) => day?.date ?? null));
}

function levelOf(channels: Channel[], date: string) {
  for (const { days, levels } of channels) {
    const week = days.findIndex((day) => day?.date === date);
    if (week !== -1) return levels[week];
  }
  throw new Error(`${date} has no level`);
}

/** Every day with a level, smallest count first. */
function measured(channels: Channel[]) {
  return channels
    .flatMap(({ days, levels }) =>
      days.flatMap((day, week) => {
        const level = levels[week];
        return day && level !== null ? [{ count: day.count, level }] : [];
      }),
    )
    .toSorted((a, b) => a.count - b.count);
}

describe("toChannels", () => {
  // 2026-12-21 is a Monday.
  const span = run(
    "2026-12-23",
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
  );
  const spanDates = [
    [null, "2026-12-28", "2027-01-04"],
    [null, "2026-12-29", "2027-01-05"],
    ["2026-12-23", "2026-12-30", null],
    ["2026-12-24", "2026-12-31", null],
    ["2026-12-25", "2027-01-01", null],
    ["2026-12-26", "2027-01-02", null],
    ["2026-12-27", "2027-01-03", null],
  ];

  test("has no channels for no days", () => {
    expect(toChannels([])).toEqual([]);
  });

  test("has a channel for each weekday from Monday", () => {
    const weekdays = toChannels(span).map(({ weekday }) => weekday.slice(0, 3));

    expect(weekdays).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });

  test("puts each day in its weekday and week", () => {
    expect(dates(toChannels(span))).toEqual(spanDates);
  });

  test("keeps each day's count", () => {
    const kept = toChannels(span)
      .flatMap(({ days }) => days)
      .filter((day) => day !== null)
      .toSorted((a, b) => (a.date < b.date ? -1 : 1));

    expect(kept).toEqual(span);
  });

  test("has a level exactly where it has a day", () => {
    for (const { days, levels } of toChannels(span)) {
      expect(levels).toHaveLength(days.length);
      expect(levels.map((level) => level === null)).toEqual(
        days.map((day) => day === null),
      );
    }
  });

  test.each([
    ["a Monday", "2026-12-21", 1, 1],
    ["a Sunday", "2026-12-27", 1, 1],
    ["Monday to Sunday", "2026-12-21", 7, 1],
    ["Monday to Monday", "2026-12-21", 8, 2],
    ["Sunday to Monday", "2026-12-27", 2, 2],
    ["the year 2026", "2026-01-01", 365, 53],
  ])("spans the Monday-based weeks of %s", (_, start, length, weeks) => {
    const channels = toChannels(run(start, new Array(length).fill(1)));

    expect(channels).toHaveLength(7);
    for (const { days, levels } of channels) {
      expect(days).toHaveLength(weeks);
      expect(levels).toHaveLength(weeks);
    }
  });

  test("keeps levels within 0..1, rising with the count", () => {
    const counts = Array.from({ length: 365 }, (_, i) => (i * 37) % 23);
    const found = measured(toChannels(run("2026-01-01", counts)));

    expect(found).toHaveLength(365);
    found.forEach(({ count, level }, i) => {
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(1);
      if (count === 0) expect(level).toBe(0);
      if (i > 0) expect(level).toBeGreaterThanOrEqual(found[i - 1].level);
    });
    expect(found[found.length - 1].level).toBeGreaterThan(found[0].level);
  });

  test("clips one huge outlier instead of flattening the year", () => {
    const counts = Array.from({ length: 365 }, (_, i) => 1 + (i % 10));
    counts[180] = 5000;
    const channels = toChannels(run("2026-01-01", counts));

    // Day 5 of the year has a count of 5, half the ordinary maximum.
    expect(levelOf(channels, "2026-01-05")).toBeGreaterThan(0.2);
    expect(levelOf(channels, "2026-06-30")).toBe(1);
  });

  test("keeps a year with one busy day in range", () => {
    const counts = new Array<number>(365).fill(0);
    counts[100] = 3;

    for (const { count, level } of measured(
      toChannels(run("2026-01-01", counts)),
    )) {
      if (count === 0) expect(level).toBe(0);
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(1);
    }
  });

  test("gives an empty year zeros", () => {
    const found = measured(
      toChannels(run("2026-01-01", new Array(365).fill(0))),
    );

    expect(found).toHaveLength(365);
    expect(found.every(({ level }) => level === 0)).toBe(true);
  });

  test.each(["America/Los_Angeles", "Pacific/Auckland", "Europe/Lisbon"])(
    "gives the same channels in %s",
    (zone) => {
      const year = run(
        "2026-01-01",
        Array.from({ length: 365 }, (_, i) => i % 9),
      );
      process.env.TZ = "UTC";
      const expected = toChannels(year);
      process.env.TZ = zone;

      expect(dates(toChannels(span))).toEqual(spanDates);
      expect(toChannels(year)).toEqual(expected);
    },
  );
});

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Reads M, L, H and V, absolute or relative, into separate strokes. */
function strokes(path: string): Segment[][] {
  const result: Segment[][] = [];
  let x = 0;
  let y = 0;
  for (const [, letter, rest] of path.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const values = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    const relative = letter === letter.toLowerCase();
    let command = letter.toUpperCase();
    while (values.length > 0) {
      const from = { x, y };
      const next = (base: number) =>
        (relative ? base : 0) + (values.shift() ?? Number.NaN);
      if (command === "H") x = next(x);
      else if (command === "V") y = next(y);
      else if (command === "M" || command === "L") {
        x = next(x);
        y = next(y);
      } else throw new Error(`Unexpected ${letter} in ${path}`);
      if (command === "M") {
        result.push([]);
        command = "L";
      } else
        result[result.length - 1].push({
          x1: from.x,
          y1: from.y,
          x2: x,
          y2: y,
        });
    }
  }
  return result;
}

/** The heights of the flat parts over `x`. */
function heightsAt(path: string, x: number) {
  return strokes(path)
    .flat()
    .filter(({ x1, x2 }) => x1 !== x2 && x1 <= x && x <= x2)
    .map(({ y1, y2 }) => {
      expect(y1).toBe(y2);
      return y1;
    });
}

describe("squareWave", () => {
  test("draws nothing for no levels", () => {
    expect(squareWave([], 10)).toBe("");
  });

  test.each([
    [1, 0],
    [0, 20],
    [0.5, 10],
    [0.25, 15],
  ])("draws level %p at y %p", (level, y) => {
    const path = squareWave([level], 20);

    for (const x of [0.1, 0.5, 0.9]) {
      const heights = heightsAt(path, x);
      expect(heights).toHaveLength(1);
      expect(heights[0]).toBeCloseTo(y, 2);
    }
  });

  test("holds each level for one unit, in one stroke", () => {
    const levels = [0, 1, 1, 0.5, 0];
    const path = squareWave(levels, 10);

    levels.forEach((level, i) => {
      for (const x of [i + 0.1, i + 0.9]) {
        const heights = heightsAt(path, x);
        expect(heights).toHaveLength(1);
        expect(heights[0]).toBeCloseTo(10 * (1 - level), 2);
      }
    });
    expect(strokes(path)).toHaveLength(1);
    const xs = strokes(path)
      .flat()
      .flatMap(({ x1, x2 }) => [x1, x2]);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(5);
  });

  test("starts a new stroke after a gap", () => {
    const path = squareWave([1, null, null, 0, 1], 10);

    expect(path.match(/M/gi)).toHaveLength(2);
    expect(heightsAt(path, 0.5)).toEqual([0]);
    expect(heightsAt(path, 1.5)).toEqual([]);
    expect(heightsAt(path, 2.5)).toEqual([]);
    expect(heightsAt(path, 3.5)).toEqual([10]);
    expect(heightsAt(path, 4.5)).toEqual([0]);
  });

  test("keeps its place after a leading gap", () => {
    const path = squareWave([null, 1, null], 10);

    expect(heightsAt(path, 0.5)).toEqual([]);
    expect(heightsAt(path, 1.5)).toEqual([0]);
    expect(heightsAt(path, 2.5)).toEqual([]);
  });

  test("draws no line where every level is missing", () => {
    expect(strokes(squareWave([null, null], 10)).flat()).toEqual([]);
  });

  test("draws the channels of a year", () => {
    const channels = toChannels(
      run(
        "2026-01-01",
        Array.from({ length: 365 }, (_, i) => i % 7),
      ),
    );

    for (const { levels } of channels) {
      const path = squareWave(levels, 12);
      expect(path).not.toContain("NaN");
      levels.forEach((level, week) => {
        const heights = heightsAt(path, week + 0.5);
        expect(heights).toHaveLength(level === null ? 0 : 1);
        if (level !== null) expect(heights[0]).toBeCloseTo(12 * (1 - level), 1);
      });
    }
  });
});
