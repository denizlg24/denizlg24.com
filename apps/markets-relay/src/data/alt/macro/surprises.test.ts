import { describe, expect, test } from "bun:test";
import type { Reading } from "./calendar";
import {
  type Surprise,
  type SurprisePoint,
  scoreSurprises,
  surpriseIndex,
} from "./surprises";

const DAY = 86_400_000;
const dayAfter = (start: string, days: number) =>
  new Date(Date.parse(start) + days * DAY).toISOString().slice(0, 10);

const FORECAST = 100;
let nextId = 1;

const reading = (
  miss: number | null,
  released: string,
  rest: Partial<Reading> = {},
): Reading => ({
  id: nextId++,
  event: "Factory Orders",
  released,
  period: null,
  actual: FORECAST + (miss ?? 0),
  forecast: miss === null ? null : FORECAST,
  previous: null,
  importance: 2,
  higherIsBetter: true,
  ...rest,
});

const weekly = (misses: (number | null)[], rest: Partial<Reading> = {}) =>
  misses.map((miss, week) =>
    reading(miss, dayAfter("2025-01-06", week * 7), rest),
  );

const alternating = (count: number, size = 1) =>
  Array.from({ length: count }, (_, index) => (index % 2 ? -size : size));

const lastScore = (rows: Reading[]) =>
  scoreSurprises(rows).at(-1)?.score ?? Number.NaN;

describe("scoring a release", () => {
  test("needs eight earlier misses of the same event", () => {
    expect(scoreSurprises([])).toEqual([]);
    expect(scoreSurprises(weekly(alternating(8)))).toEqual([]);
    expect(scoreSurprises(weekly(alternating(9)))).toHaveLength(1);
    expect(scoreSurprises(weekly(alternating(12)))).toHaveLength(4);
  });

  test("releases without a forecast neither score nor count as history", () => {
    const blanks = [null, null, null, null];
    expect(scoreSurprises(weekly([...alternating(7), ...blanks, 1]))).toEqual(
      [],
    );
    expect(
      scoreSurprises(weekly([...alternating(8), ...blanks, 1])),
    ).toHaveLength(1);
  });

  test("events that never missed have no usual size to score against", () => {
    expect(scoreSurprises(weekly([...Array(10).fill(0), 1]))).toEqual([]);
  });

  test("carries the release's own figures", () => {
    const [scored] = scoreSurprises(weekly([...alternating(8, 2), 1]));
    expect(scored).toMatchObject({
      event: "Factory Orders",
      released: "2025-03-03",
      kind: "growth",
      actual: 101,
      forecast: 100,
      weight: 2,
    });
    expect(scored?.score).toBeCloseTo(0.5, 6);
  });

  test("a steady one-sided miss counts at full size", () => {
    expect(lastScore(weekly(Array(9).fill(1)))).toBeCloseTo(1, 6);
  });

  test("usual size is the root mean square without the largest tenth", () => {
    const history = [...alternating(10, 3), ...alternating(10, 4)];
    const usual = Math.sqrt((10 * 3 ** 2 + 8 * 4 ** 2) / 18);
    expect(lastScore(weekly([...history, 5]))).toBeCloseTo(5 / usual, 3);
  });

  test("the current miss is not part of its own yardstick", () => {
    expect(lastScore(weekly([...alternating(8), 2.5]))).toBeCloseTo(2.5, 6);
  });

  test("scores stop at three either way", () => {
    expect(lastScore(weekly([...alternating(8), 40]))).toBe(3);
    expect(lastScore(weekly([...alternating(8), -40]))).toBe(-3);
  });

  test("one absurd typo hardly moves later scores", () => {
    const clean = alternating(12);
    const typo = clean.map((miss, week) => (week === 4 ? 5000 : miss));
    expect(lastScore(weekly([...typo, 1.5]))).toBeCloseTo(
      lastScore(weekly([...clean, 1.5])),
      1,
    );
  });

  test("later releases never change earlier scores", () => {
    const rows = weekly([...alternating(9), 0.3, -2, 7, 0.1, -60, 1, 2]);
    const full = scoreSurprises(rows);
    for (let count = 9; count <= rows.length; count++)
      expect(scoreSurprises(rows.slice(0, count))).toEqual(
        full.slice(0, count - 8),
      );
  });

  test("each event is measured against its own history", () => {
    const quiet = weekly([...alternating(8, 1), 1], { event: "Durable Goods" });
    const noisy = weekly([...alternating(8, 10), 10], {
      event: "Housing Starts",
    });
    const rows = quiet.flatMap((row, index) => {
      const other = noisy[index];
      return other ? [row, other] : [row];
    });
    const scored = scoreSurprises(rows);
    expect(scored.map(({ event }) => event).sort()).toEqual([
      "Durable Goods",
      "Housing Starts",
    ]);
    for (const { score } of scored) expect(score).toBeCloseTo(1, 6);
  });
});

describe("direction and kind", () => {
  test("a lower reading is stronger growth where lower is better", () => {
    const event = { event: "Unemployment Rate", higherIsBetter: false };
    const below = scoreSurprises(weekly([...alternating(8), -1], event));
    expect(below).toHaveLength(1);
    expect(below[0]?.kind).toBe("growth");
    expect(below[0]?.score).toBeCloseTo(1, 6);
    expect(lastScore(weekly([...alternating(8), 1], event))).toBeCloseTo(-1, 6);
  });

  for (const event of ["CPI", "PPI MoM", "Average Hourly Earnings MoM"])
    for (const higherIsBetter of [true, false, null])
      test(`${event} above forecast is hotter inflation when higherIsBetter is ${higherIsBetter}`, () => {
        const above = scoreSurprises(
          weekly([...alternating(8), 1], { event, higherIsBetter }),
        );
        expect(above).toHaveLength(1);
        expect(above[0]?.kind).toBe("inflation");
        expect(above[0]?.score).toBeCloseTo(1, 6);
        expect(
          lastScore(weekly([...alternating(8), -1], { event, higherIsBetter })),
        ).toBeCloseTo(-1, 6);
      });

  test("growth events that cut both ways are ignored", () => {
    expect(
      scoreSurprises(weekly(alternating(12), { higherIsBetter: null })),
    ).toEqual([]);
  });

  test.each([
    ["10-Year Note Auction"],
    ["Fed Chair Speech"],
    ["EIA Crude Oil Stocks Change"],
    ["Atlanta Fed GDPNow"],
    ["Jobless Claims 4-week Average"],
  ])("%s is ignored", (event) => {
    expect(scoreSurprises(weekly(alternating(12), { event }))).toEqual([]);
  });
});

describe("weights", () => {
  const together = (events: string[], importance: number) => {
    const series = events.map((event) =>
      weekly(alternating(9), { event, importance }),
    );
    return scoreSurprises(
      alternating(9).flatMap((_, week) =>
        series.flatMap((rows) => rows[week] ?? []),
      ),
    ).map(({ event, weight }) => [event, weight]);
  };

  test("versions of one release share its weight", () => {
    expect(together(["CPI MoM", "CPI YoY"], 3)).toEqual([
      ["CPI MoM", 1.5],
      ["CPI YoY", 1.5],
    ]);
  });

  test("a release on its own keeps its full importance", () => {
    expect(together(["CPI YoY"], 3)).toEqual([["CPI YoY", 3]]);
  });

  test("different releases on the same day do not share", () => {
    expect(together(["Retail Sales MoM", "Housing Starts"], 3)).toEqual([
      ["Retail Sales MoM", 3],
      ["Housing Starts", 3],
    ]);
  });
});

describe("the index", () => {
  const surprise = (
    released: string,
    score: number,
    rest: Partial<Surprise> = {},
  ): Surprise => ({
    event: "Factory Orders",
    released,
    kind: "growth",
    actual: 1,
    forecast: 1,
    score,
    weight: 1,
    ...rest,
  });
  const at = (points: SurprisePoint[], date: string) =>
    points.find((point) => point.date === date);

  test("nothing scored gives no points", () => {
    expect(surpriseIndex([], "2026-06-01")).toEqual([]);
  });

  test("runs on weekdays from ninety days after the first release to the end date", () => {
    const points = surpriseIndex(
      [surprise("2026-01-01", 1), surprise("2026-03-02", 1)],
      "2026-04-15",
    );
    expect(points.map(({ date }) => date)).toEqual([
      "2026-04-01",
      "2026-04-02",
      "2026-04-03",
      "2026-04-06",
      "2026-04-07",
      "2026-04-08",
      "2026-04-09",
      "2026-04-10",
      "2026-04-13",
      "2026-04-14",
      "2026-04-15",
    ]);
  });

  test("a start that falls on a weekend waits for Monday", () => {
    const scored = [surprise("2026-01-04", 1), surprise("2026-03-02", 1)];
    expect(surpriseIndex(scored, "2026-04-10")[0]?.date).toBe("2026-04-06");
  });

  test("has no points before ninety days of releases", () => {
    expect(surpriseIndex([surprise("2026-01-01", 1)], "2026-03-31")).toEqual(
      [],
    );
  });

  test("all scores of one read 100, whatever their age and weight", () => {
    const scored = Array.from({ length: 20 }, (_, week) =>
      surprise(dayAfter("2026-01-01", week * 7), 1, {
        kind: week % 2 ? "inflation" : "growth",
        weight: 1 + (week % 3),
      }),
    );
    const points = surpriseIndex(scored, "2026-05-15");
    expect(points.length).toBeGreaterThan(20);
    for (const point of points) {
      expect(point.growth).toBe(100);
      expect(point.inflation).toBe(100);
    }
  });

  test("a release thirty days older pulls half as much", () => {
    const points = surpriseIndex(
      [
        surprise("2026-01-01", 3),
        surprise("2026-03-01", -1),
        surprise("2026-03-31", 1),
      ],
      "2026-04-20",
    );
    expect(at(points, "2026-04-08")?.growth).toBe(33.3);
    expect(at(points, "2026-04-20")?.growth).toBe(33.3);
  });

  test("weights count within a day", () => {
    const points = surpriseIndex(
      [
        surprise("2026-01-01", 0),
        surprise("2026-03-31", 1, { weight: 3 }),
        surprise("2026-03-31", -1, { weight: 1 }),
      ],
      "2026-04-08",
    );
    expect(at(points, "2026-04-08")?.growth).toBe(50);
  });

  test("growth and inflation are averaged apart", () => {
    const points = surpriseIndex(
      [
        surprise("2026-01-01", 0),
        surprise("2026-03-20", 2),
        surprise("2026-03-20", -1.5, { event: "CPI", kind: "inflation" }),
      ],
      "2026-04-08",
    );
    expect(at(points, "2026-04-08")).toEqual({
      date: "2026-04-08",
      growth: 200,
      inflation: -150,
    });
  });

  test("a kind with nothing in the last ninety days is null", () => {
    const points = surpriseIndex(
      [
        surprise("2026-01-01", 1),
        surprise("2026-04-20", 1, { event: "CPI", kind: "inflation" }),
      ],
      "2026-04-30",
    );
    expect(at(points, "2026-04-10")).toEqual({
      date: "2026-04-10",
      growth: null,
      inflation: null,
    });
    expect(at(points, "2026-04-30")).toEqual({
      date: "2026-04-30",
      growth: null,
      inflation: 100,
    });
  });

  test("releases after a point do not reach back to it", () => {
    const early = [surprise("2026-01-01", 1), surprise("2026-03-10", 0.5)];
    const before = surpriseIndex(early, "2026-04-10");
    const after = surpriseIndex(
      [...early, surprise("2026-04-14", -3)],
      "2026-04-20",
    );
    expect(before).toHaveLength(8);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(at(after, "2026-04-20")?.growth).toBeLessThan(0);
  });
});
