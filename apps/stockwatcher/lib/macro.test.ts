import { describe, expect, test } from "bun:test";
import type {
  FedPath,
  MacroPoint,
  MarginRow,
  NowcastPoint,
  NowcastQuarter,
  Revision,
  TokenWeek,
} from "./alt/macro/types";
import {
  before,
  decisions,
  labShares,
  leadLag,
  marginView,
  moveOdds,
  nowcastMoves,
  pathBefore,
  revisionsBySector,
  standing,
  strongest,
  targetRange,
  trackRecord,
  typicalMiss,
  within,
  yearChange,
  zScores,
} from "./macro";

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

const monthOf = (start: number, index: number) => {
  const month = start * 12 + index;
  return `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}`;
};

const onDates = (...dates: string[]) =>
  dates.map((date, index): MacroPoint => [date, index]);

const valued = (...values: number[]) =>
  values.map(
    (value, index): MacroPoint => [`${monthOf(2020, index)}-01`, value],
  );

/** Irregular enough that only the true shift lines two copies up. */
const wiggle = (index: number) =>
  Math.sin(index * 1.3) + Math.cos(index * index * 0.7);

const monthly = (count: number, value: (index: number) => number, day = "01") =>
  Array.from(
    { length: count },
    (_, index): MacroPoint => [`${monthOf(2015, index)}-${day}`, value(index)],
  );

describe("within", () => {
  test("keeps exactly the years before the last reading, both ends included", () => {
    const years = [
      ["1Y", "2017-06-15"],
      ["3Y", "2015-06-15"],
      ["5Y", "2013-06-15"],
      ["10Y", "2008-06-15"],
    ] as const;
    for (const [range, edge] of years) {
      const points = onDates(
        shift(edge, -1),
        edge,
        shift(edge, 1),
        "2018-06-15",
      );
      expect(within(points, range), range).toEqual(points.slice(1));
    }
  });

  test("counts back from the last reading of a series that stopped long ago", () => {
    const points = onDates("2001-01-01", "2002-07-01", "2003-01-01");
    expect(within(points, "1Y")).toEqual(points.slice(1));
  });

  test("Max keeps everything", () => {
    const points = onDates("1950-01-01", "1990-01-01", "2020-01-01");
    expect(within(points, "Max")).toEqual(points);
  });

  test("an empty series stays empty in every range", () => {
    for (const range of ["1Y", "3Y", "5Y", "10Y", "Max"] as const)
      expect(within([], range), range).toEqual([]);
  });
});

describe("before", () => {
  const last = "2024-06-10";

  test("takes the latest reading that is old enough", () => {
    const points: MacroPoint[] = [
      [shift(last, -40), 1],
      [shift(last, -30), 2],
      [shift(last, -29), 3],
      [last, 4],
    ];
    expect(before(points, 30)).toBe(2);
    expect(before(points, 31)).toBe(1);
  });

  test("accepts a reading up to 45 days older than the target and no older", () => {
    const at = (age: number): MacroPoint[] => [
      [shift(last, -age), 7],
      [last, 8],
    ];
    expect(before(at(30 + 45), 30)).toBe(7);
    expect(before(at(30 + 46), 30)).toBeNull();
  });

  test("uses the slack it is given", () => {
    const points: MacroPoint[] = [
      [shift(last, -40), 7],
      [last, 8],
    ];
    expect(before(points, 30, 10)).toBe(7);
    expect(before(points, 30, 9)).toBeNull();
  });

  test("a zero reading is a value, not a missing one", () => {
    const points: MacroPoint[] = [
      [shift(last, -30), 0],
      [last, 8],
    ];
    expect(before(points, 30)).toBe(0);
  });

  test("is null without any reading old enough", () => {
    expect(before([], 30)).toBeNull();
    expect(before([[last, 1]], 30)).toBeNull();
    expect(
      before(
        [
          [shift(last, -29), 1],
          [last, 2],
        ],
        30,
      ),
    ).toBeNull();
  });
});

describe("yearChange", () => {
  test("subtracts the reading a year earlier and dates it at the later one", () => {
    expect(
      yearChange([
        ["2022-01-01", 100],
        ["2022-02-01", 110],
        ["2023-01-01", 125],
        ["2023-02-01", 104],
      ]),
    ).toEqual([
      ["2023-01-01", 25],
      ["2023-02-01", -6],
    ]);
  });

  test("a missing month drops its own comparison and shifts no other", () => {
    expect(
      yearChange([
        ["2022-01-01", 100],
        ["2022-03-01", 130],
        ["2023-01-01", 101],
        ["2023-02-01", 200],
        ["2023-03-01", 133],
      ]),
    ).toEqual([
      ["2023-01-01", 1],
      ["2023-03-01", 3],
    ]);
  });

  test("the base may be up to 20 days before the anniversary", () => {
    const from = (base: string) =>
      yearChange([
        [base, 10],
        ["2023-06-21", 15],
      ]);
    expect(from("2022-06-01")).toEqual([["2023-06-21", 5]]);
    expect(from("2022-05-31")).toEqual([]);
  });

  test("the base is the latest reading not after the anniversary", () => {
    expect(
      yearChange([
        ["2022-06-07", 1],
        ["2022-06-14", 2],
        ["2022-06-16", 4],
        ["2023-06-15", 10],
      ]),
    ).toEqual([["2023-06-15", 8]]);
  });

  test("less than a year of readings gives nothing", () => {
    expect(yearChange([])).toEqual([]);
    expect(yearChange(valued(1, 2, 3))).toEqual([]);
  });
});

describe("standing", () => {
  test("places the last reading in its own history", () => {
    // Mean 5; squared distances 9+1+1+1+0+0+4+16 = 32 over 8 = 4.
    const now = standing(valued(2, 4, 4, 9, 5, 5, 7, 4));
    expect(now).toMatchObject({ low: 2, high: 9 });
    expect(now?.mean).toBeCloseTo(5, 10);
    expect(now?.deviation).toBeCloseTo(2, 10);
    expect(now?.percentile).toBeCloseTo(50, 10);
    expect(now?.z).toBeCloseTo(-0.5, 10);
  });

  test("the highest reading is at 100 and the lowest counts only itself", () => {
    expect(standing(valued(1, 2, 3, 4))?.percentile).toBeCloseTo(100, 10);
    expect(standing(valued(4, 3, 2, 1))?.percentile).toBeCloseTo(25, 10);
  });

  test("a last reading on the mean scores zero, not null", () => {
    expect(standing(valued(1, 3, 2))?.z).toBeCloseTo(0, 10);
  });

  test("has no score when every reading is equal", () => {
    expect(standing(valued(3))).toEqual({
      low: 3,
      high: 3,
      mean: 3,
      deviation: 0,
      percentile: 100,
      z: null,
    });
    for (const level of [0, 5, 0.1, 4.33])
      expect(
        standing(monthly(30, () => level))?.z,
        `thirty readings of ${level}`,
      ).toBeNull();
  });

  test("is null without readings", () => {
    expect(standing([])).toBeNull();
  });
});

describe("zScores", () => {
  const near = (actual: MacroPoint[], expected: MacroPoint[]) => {
    expect(actual.map(([date]) => date)).toEqual(expected.map(([d]) => d));
    actual.forEach(([, value], index) => {
      expect(value).toBeCloseTo(expected[index]?.[1] ?? Number.NaN, 10);
    });
  };

  test("measures every reading from the mean in deviations", () => {
    const points = valued(2, 4, 4, 4, 5, 5, 7, 9);
    near(
      zScores(points),
      points.map(([date, value]): MacroPoint => [date, (value - 5) / 2]),
    );
  });

  test("still scores the rest when the last reading is the mean", () => {
    const points = valued(1, 3, 2);
    const unit = Math.sqrt(3 / 2);
    near(zScores(points), [
      [points[0]?.[0] ?? "", -unit],
      [points[1]?.[0] ?? "", unit],
      [points[2]?.[0] ?? "", 0],
    ]);
  });

  test("is empty when nothing varies", () => {
    expect(zScores([])).toEqual([]);
    expect(zScores(valued(3))).toEqual([]);
    for (const level of [0, 5, 0.1, 4.33])
      expect(
        zScores(monthly(30, () => level)),
        `thirty readings of ${level}`,
      ).toEqual([]);
  });
});

describe("leadLag", () => {
  test("a copy delayed three months is found at lag three", () => {
    const first = monthly(60, wiggle);
    const second = monthly(60, (index) => wiggle(index - 3));
    const best = strongest(leadLag(first, second));
    expect(best?.lag).toBe(3);
    expect(best?.correlation).toBeCloseTo(1, 8);
    expect(best?.months).toBe(57);
  });

  test("swapping the two series turns the lag round", () => {
    const first = monthly(60, wiggle);
    const second = monthly(60, (index) => wiggle(index - 3));
    expect(strongest(leadLag(second, first))?.lag).toBe(-3);
  });

  test("a mirrored series is a correlation of minus one", () => {
    const best = strongest(
      leadLag(
        monthly(60, wiggle),
        monthly(60, (index) => 5 - 2 * wiggle(index)),
      ),
    );
    expect(best?.lag).toBe(0);
    expect(best?.correlation).toBeCloseTo(-1, 8);
  });

  test("covers every lag from minus reach to reach", () => {
    const series = monthly(60, wiggle);
    const span = (reach: number) =>
      Array.from({ length: 2 * reach + 1 }, (_, index) => index - reach);
    const lags = (reach?: number) =>
      leadLag(series, series, reach)
        .map((row) => row.lag)
        .sort((a, b) => a - b);
    expect(lags()).toEqual(span(18));
    expect(lags(2)).toEqual(span(2));
  });

  test("leaves out lags with fewer than 16 shared months", () => {
    const rows = (count: number) => {
      const series = monthly(count, wiggle);
      return leadLag(series, series)
        .map((row) => [row.lag, row.months])
        .sort(([a = 0], [b = 0]) => a - b);
    };
    expect(rows(18)).toEqual([
      [-2, 16],
      [-1, 17],
      [0, 18],
      [1, 17],
      [2, 16],
    ]);
    expect(rows(16)).toEqual([[0, 16]]);
    expect(rows(15)).toEqual([]);
  });

  test("reads the last value of each calendar month", () => {
    const first = monthly(30, wiggle);
    const second = monthly(30, () => 0, "03").flatMap(
      ([date], index): MacroPoint[] => [
        [date, index % 2 === 0 ? 50 : -50],
        [`${date.slice(0, 7)}-27`, wiggle(index)],
      ],
    );
    const level = leadLag(first, second).find((row) => row.lag === 0);
    expect(level?.correlation).toBeCloseTo(1, 8);
    expect(level?.months).toBe(30);
  });

  test("lines months up by date when one is missing", () => {
    const first = monthly(40, wiggle);
    const second = first.filter((_, index) => index !== 12);
    const level = leadLag(first, second).find((row) => row.lag === 0);
    expect(level?.correlation).toBeCloseTo(1, 8);
    expect(level?.months).toBe(39);
  });

  test("a flat or empty series gives no rows", () => {
    const moving = monthly(40, wiggle);
    for (const level of [5, 0.1, 4.33]) {
      const flat = monthly(40, () => level);
      expect(leadLag(flat, moving), `flat ${level} first`).toEqual([]);
      expect(leadLag(moving, flat), `flat ${level} second`).toEqual([]);
    }
    expect(leadLag([], moving)).toEqual([]);
    expect(leadLag(moving, [])).toEqual([]);
  });

  test("strongest goes by size, whatever the sign", () => {
    const rows = [
      { lag: -1, correlation: 0.4, months: 20 },
      { lag: 0, correlation: -0.9, months: 21 },
      { lag: 1, correlation: 0.8, months: 20 },
    ];
    expect(strongest(rows)).toEqual({ lag: 0, correlation: -0.9, months: 21 });
    expect(strongest([])).toBeNull();
  });
});

const near = (
  actual: { cut: number; hold: number; hike: number } | undefined,
  cut: number,
  hold: number,
  hike: number,
) => {
  expect(actual?.cut).toBeCloseTo(cut, 8);
  expect(actual?.hold).toBeCloseTo(hold, 8);
  expect(actual?.hike).toBeCloseTo(hike, 8);
};

describe("moveOdds", () => {
  test("a full quarter point is certain", () => {
    near(moveOdds(4, 4.25), 0, 0, 1);
    near(moveOdds(4, 3.75), 1, 0, 0);
  });

  test("part of a quarter point is that share of a move", () => {
    near(moveOdds(4, 4.1), 0, 0.6, 0.4);
    near(moveOdds(4, 3.9), 0.4, 0.6, 0);
  });

  test("no move is a certain hold", () => {
    near(moveOdds(4, 4), 0, 1, 0);
  });

  test("more than a quarter point stops at certain", () => {
    near(moveOdds(4, 4.6), 0, 0, 1);
    near(moveOdds(4, 3.4), 1, 0, 0);
  });

  test("the three chances always make one", () => {
    for (let to = 3; to <= 5; to += 0.03) {
      const { cut, hold, hike } = moveOdds(4, to);
      expect(cut + hold + hike).toBeCloseTo(1, 10);
      for (const chance of [cut, hold, hike]) {
        expect(chance).toBeGreaterThanOrEqual(0);
        expect(chance).toBeLessThanOrEqual(1);
      }
    }
  });
});

const fedPath = (part: Partial<FedPath> = {}): FedPath => ({
  effective: 4.1,
  target: { low: 4, high: 4.25 },
  meetings: [],
  history: [],
  kalshi: [],
  ...part,
});

describe("decisions", () => {
  const kalshi = {
    date: "2031-03-19",
    cut: 0.5,
    hold: 0.4,
    hike: 0.1,
    volume: 9,
  };
  const rows = decisions(
    fedPath({
      meetings: [
        { date: "2031-01-29", rate: 4.05, outcomes: [] },
        { date: "2031-03-19", rate: 3.85, outcomes: [] },
        { date: "2031-05-07", rate: 3.95, outcomes: [] },
      ],
      kalshi: [
        kalshi,
        { date: "2031-06-18", cut: 0, hold: 1, hike: 0, volume: 1 },
      ],
    }),
  );

  test("keeps every meeting in order with its rate", () => {
    expect(rows.map((row) => [row.date, row.rate])).toEqual([
      ["2031-01-29", 4.05],
      ["2031-03-19", 3.85],
      ["2031-05-07", 3.95],
    ]);
  });

  test("prices each decision against the meeting before, the first against today", () => {
    near(rows[0]?.odds, 0.2, 0.8, 0);
    near(rows[1]?.odds, 0.8, 0.2, 0);
    near(rows[2]?.odds, 0, 0.6, 0.4);
  });

  test("totals the basis points from today's effective rate", () => {
    [-5, -25, -15].forEach((total, index) => {
      expect(rows[index]?.total).toBeCloseTo(total, 6);
    });
  });

  test("attaches the Kalshi market of the same date only", () => {
    expect(rows.map((row) => row.kalshi)).toEqual([null, kalshi, null]);
  });

  test("no meetings, no decisions", () => {
    expect(decisions(fedPath())).toEqual([]);
  });
});

test("target ranges move in quarter points from today's", () => {
  const path = fedPath();
  expect(targetRange(path, 0)).toBe("4.00–4.25");
  expect(targetRange(path, 1)).toBe("4.25–4.50");
  expect(targetRange(path, -1)).toBe("3.75–4.00");
  expect(targetRange(path, -4)).toBe("3.00–3.25");
});

describe("pathBefore", () => {
  const history = [
    { date: "2031-01-01", rates: [4.1, null] },
    { date: "2031-01-10", rates: [4.0, 3.9] },
    { date: "2031-01-20", rates: [3.9, 3.8] },
  ];

  test("takes the latest row that is at least that many days older", () => {
    const path = fedPath({ history });
    expect(pathBefore(path, 7)).toEqual({
      date: "2031-01-10",
      rates: [4.0, 3.9],
    });
    expect(pathBefore(path, 10)?.date).toBe("2031-01-10");
    expect(pathBefore(path, 11)?.date).toBe("2031-01-01");
    expect(pathBefore(path, 19)?.date).toBe("2031-01-01");
  });

  test("a last row without prices does not get in the way", () => {
    const path = fedPath({
      history: [...history, { date: "2031-01-21", rates: [null, null] }],
    });
    expect(pathBefore(path, 7)?.date).toBe("2031-01-10");
  });

  test("passes over rows without any price", () => {
    const [first, , last] = history;
    if (!first || !last) throw new Error("the history needs three rows");
    const unpriced = { date: "2031-01-10", rates: [null, null] };
    expect(
      pathBefore(fedPath({ history: [first, unpriced, last] }), 7),
    ).toEqual(first);
    expect(pathBefore(fedPath({ history: [unpriced, last] }), 7)).toBeNull();
  });

  test("is null without a row old enough", () => {
    expect(pathBefore(fedPath({ history }), 20)).toBeNull();
    expect(pathBefore(fedPath(), 7)).toBeNull();
    expect(
      pathBefore(
        fedPath({ history: [{ date: "2031-01-01", rates: [null] }] }),
        0,
      ),
    ).toBeNull();
  });
});

describe("the nowcast's record", () => {
  const quarter = (
    name: string,
    points: NowcastPoint[],
    actual: NowcastQuarter["actual"],
  ): NowcastQuarter => ({ quarter: name, points, actual });

  test("judges the last forecast on or before the official figure", () => {
    const record = trackRecord([
      quarter(
        "2030Q1",
        [
          { date: "2030-04-01", value: 1 },
          { date: "2030-04-26", value: 2.5 },
          { date: "2030-05-02", value: 9 },
        ],
        { date: "2030-04-28", value: 2 },
      ),
      quarter(
        "2030Q2",
        [
          { date: "2030-07-20", value: 1 },
          { date: "2030-07-30", value: 1.5 },
        ],
        { date: "2030-07-30", value: 3 },
      ),
    ]);
    expect(record).toEqual([
      { quarter: "2030Q1", forecast: 2.5, actual: 2, error: -0.5 },
      { quarter: "2030Q2", forecast: 1.5, actual: 3, error: 1.5 },
    ]);
  });

  test("skips quarters without an official figure but keeps one of zero", () => {
    const points = [{ date: "2030-10-01", value: 2 }];
    expect(
      trackRecord([
        quarter("2030Q3", points, { date: "2030-10-30", value: 0 }),
        quarter("2030Q4", points, null),
      ]),
    ).toEqual([{ quarter: "2030Q3", forecast: 2, actual: 0, error: -2 }]);
    expect(trackRecord([])).toEqual([]);
  });

  test("skips a quarter with no forecast by its official date", () => {
    const actual = { date: "2030-04-28", value: 2 };
    expect(
      trackRecord([
        quarter("2030Q1", [{ date: "2030-04-29", value: 1 }], actual),
        quarter("2030Q2", [], actual),
        quarter("2030Q3", [{ date: "2030-04-28", value: 1 }], actual),
      ]),
    ).toEqual([{ quarter: "2030Q3", forecast: 1, actual: 2, error: 1 }]);
  });

  test("the typical miss is the median size of the errors", () => {
    const missed = (...errors: number[]) =>
      errors.map((error, index) => ({
        quarter: `203${index}Q1`,
        forecast: 0,
        actual: error,
        error,
      }));
    expect(typicalMiss(missed(-3, 0.5, 1))).toBeCloseTo(1, 10);
    expect(typicalMiss(missed(-30, 1, -2, 0.5))).toBeCloseTo(1.5, 10);
    expect(typicalMiss(missed(-0.7))).toBeCloseTo(0.7, 10);
    expect(typicalMiss([])).toBeNull();
  });

  test("each forecast carries its move from the one before", () => {
    const points = [
      { date: "2030-04-01", value: 2, release: "Invented release" },
      { date: "2030-04-03", value: 2.5 },
      { date: "2030-04-09", value: 2.5 },
      { date: "2030-04-11", value: 1.25 },
    ];
    expect(nowcastMoves(points)).toEqual([
      {
        date: "2030-04-01",
        value: 2,
        release: "Invented release",
        move: null,
      },
      { date: "2030-04-03", value: 2.5, move: 0.5 },
      { date: "2030-04-09", value: 2.5, move: 0 },
      { date: "2030-04-11", value: 1.25, move: -1.25 },
    ]);
    expect(nowcastMoves([])).toEqual([]);
  });
});

describe("marginView", () => {
  const row = (
    month: string,
    debt: number,
    credit = 100,
    stocks: number | null = null,
  ): MarginRow => ({ month, debt, credit, stocks });

  test("measures growth over exactly twelve months", () => {
    const rows = marginView([
      row("2029-05", 200, 100, 50),
      row("2030-05", 250, 125, 40),
    ]);
    expect(rows.map((r) => r.date)).toEqual(["2029-05-01", "2030-05-01"]);
    expect(rows[0]).toEqual({
      date: "2029-05-01",
      debt: 200,
      stocks: 50,
      debtGrowth: null,
      stocksGrowth: null,
      leverage: 2,
    });
    expect(rows[1]?.debtGrowth).toBeCloseTo(25, 10);
    expect(rows[1]?.stocksGrowth).toBeCloseTo(-20, 10);
    expect(rows[1]?.leverage).toBeCloseTo(2, 10);
  });

  test("a gap leaves its own month blank and shifts no other", () => {
    const months = Array.from({ length: 25 }, (_, index) =>
      row(monthOf(2028, index), 100 + index),
    ).filter((r) => r.month !== "2028-06");
    const grown = new Map(
      marginView(months).map((r) => [r.date, r.debtGrowth]),
    );
    expect(grown.size).toBe(24);
    expect(grown.get("2028-12-01")).toBeNull();
    expect(grown.get("2029-01-01")).toBeCloseTo((12 / 100) * 100, 10);
    expect(grown.get("2029-05-01")).toBeCloseTo((12 / 104) * 100, 10);
    expect(grown.get("2029-06-01")).toBeNull();
    expect(grown.get("2029-07-01")).toBeCloseTo((12 / 106) * 100, 10);
    expect(grown.get("2030-01-01")).toBeCloseTo((12 / 112) * 100, 10);
  });

  test("missing stock prices only blank the stock growth", () => {
    const [, after, later] = marginView([
      row("2028-03", 100, 100, null),
      row("2029-03", 110, 100, 60),
      row("2030-03", 121, 100, null),
    ]);
    expect(after?.stocksGrowth).toBeNull();
    expect(after?.debtGrowth).toBeCloseTo(10, 10);
    expect(later?.stocks).toBeNull();
    expect(later?.stocksGrowth).toBeNull();
    expect(later?.debtGrowth).toBeCloseTo(10, 10);
  });

  test("there is no leverage without free credit", () => {
    expect(marginView([row("2030-01", 100, 0)])[0]?.leverage).toBeNull();
    expect(marginView([])).toEqual([]);
  });
});

describe("labShares", () => {
  const week = (
    index: number,
    tokens: [lab: string, model: string, tokens: number][],
    other = 0,
    total = other + tokens.reduce((sum, [, , count]) => sum + count, 0),
  ): TokenWeek => ({
    week: shift("2030-01-07", index * 7),
    total,
    other,
    models: tokens.map(([lab, model, count]) => ({
      lab,
      model,
      tokens: count,
    })),
  });

  test("ranks labs by the last four weeks only", () => {
    const weeks = [
      week(0, [["Faded", "f1", 500]]),
      ...[1, 2, 3, 4].map((index) =>
        week(index, [
          ["Small", "s1", 2],
          ["Large", "l1", 3],
          ["Large", "l2", 4],
          ["Middle", "m1", 5],
        ]),
      ),
    ];
    expect(labShares(weeks, 3).labs).toEqual(["Large", "Middle", "Small"]);
    expect(labShares(weeks, 2).labs).toEqual(["Large", "Middle"]);
  });

  test("the fourth week back still counts", () => {
    const weeks = [
      week(0, [["Early", "e1", 100]]),
      ...[1, 2, 3].map((index) => week(index, [["Late", "a1", 1]])),
    ];
    expect(labShares(weeks, 1).labs).toEqual(["Early"]);
  });

  test("names seven labs unless told otherwise", () => {
    const tokens = Array.from(
      { length: 9 },
      (_, index): [string, string, number] => [
        `Lab ${index}`,
        `model ${index}`,
        90 - index,
      ],
    );
    const shares = labShares([week(0, tokens)]);
    expect(shares.labs).toEqual(tokens.slice(0, 7).map(([lab]) => lab));
    expect(shares.rows[0]?.other).toBeCloseTo(83 + 82, 10);
  });

  test("every week splits its total between the named labs and the rest", () => {
    const { labs, rows } = labShares(
      [
        week(
          0,
          [
            ["Birch", "b1", 1],
            ["Cedar", "c1", 2],
          ],
          4,
        ),
        week(
          1,
          [
            ["Alder", "a1", 10],
            ["Alder", "a2", 5],
            ["Birch", "b1", 6],
            ["Cedar", "c1", 1],
          ],
          3,
        ),
      ],
      2,
    );
    expect(labs).toEqual(["Alder", "Birch"]);
    expect(rows).toEqual([
      {
        date: "2030-01-07",
        total: 7,
        tokens: { Alder: 0, Birch: 1 },
        other: 6,
      },
      {
        date: "2030-01-14",
        total: 25,
        tokens: { Alder: 15, Birch: 6 },
        other: 4,
      },
    ]);
  });

  test("a total below its own parts leaves nothing over", () => {
    const { rows } = labShares([week(0, [["Alder", "a1", 10]], 0, 9.5)]);
    expect(rows[0]?.other).toBe(0);
  });

  test("no weeks give no labs and no rows", () => {
    expect(labShares([])).toEqual({ labs: [], rows: [] });
  });
});

describe("revisionsBySector", () => {
  const company = (
    sector: string,
    up: number,
    down: number,
    marketCap = 1,
    change90: number | null = null,
  ): Revision => ({
    symbol: `${sector}${up}${down}`,
    name: "Invented Co",
    sector,
    marketCap,
    up,
    down,
    change30: null,
    change90,
  });

  test("sums each sector and weights the change by market cap", () => {
    const [only, ...rest] = revisionsBySector([
      company("Energy", 6, 1, 300, 10),
      company("Energy", 3, 0, 100, -10),
      company("Energy", 0, 2, 5000, null),
    ]);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      sector: "Energy",
      companies: 3,
      up: 9,
      down: 3,
    });
    expect(only?.breadth).toBeCloseTo(50, 10);
    expect(only?.change90).toBeCloseTo(5, 10);
  });

  test("puts the best breadth first and sectors without changes last", () => {
    const rows = revisionsBySector([
      company("Quiet", 0, 0, 10, 2),
      company("Falling", 0, 4),
      company("Mixed", 2, 2),
      company("Rising", 3, 1),
    ]);
    expect(rows.map((row) => [row.sector, row.breadth])).toEqual([
      ["Rising", 50],
      ["Mixed", 0],
      ["Falling", -100],
      ["Quiet", null],
    ]);
  });

  test("has no change when no company reports one, and zero when it is zero", () => {
    const change = (value: number | null) =>
      revisionsBySector([company("Energy", 1, 0, 10, value)])[0]?.change90;
    expect(change(null)).toBeNull();
    expect(change(0)).toBe(0);
    expect(revisionsBySector([])).toEqual([]);
  });
});
