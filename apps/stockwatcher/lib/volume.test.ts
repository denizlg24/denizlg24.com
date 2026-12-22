import { describe, expect, test } from "bun:test";
import {
  aggregateVolume,
  hasVolume,
  periodEnd,
  periodStart,
  type VolumeBar,
  type VolumePeriod,
  type VolumeRow,
  volumeChange,
  volumePeriods,
  volumeSummary,
} from "./volume";

const daySeconds = 86_400;

const at = (date: string, clock = "15:00:00") =>
  Date.parse(`${date}T${clock}Z`) / 1000;

const isoDate = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

const bar = (date: string, volume: number | null, close = 100): VolumeBar => ({
  time: at(date),
  close,
  volume,
});

/** Every Monday-to-Friday date from `first` to `last`, inclusive. */
const weekdays = (first: string, last: string): string[] => {
  const dates: string[] = [];
  for (let time = at(first); time <= at(last); time += daySeconds) {
    const weekday = new Date(time * 1000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(isoDate(time));
  }
  return dates;
};

/** Reference grouping, written from the calendar definition of each period. */
const referenceStart = (date: string, period: VolumePeriod): string => {
  const [year, month] = date.split("-").map(Number);
  const pad = (value: number) => String(value).padStart(2, "0");
  switch (period) {
    case "day":
      return date;
    case "week": {
      const sinceMonday = (new Date(at(date) * 1000).getUTCDay() + 6) % 7;
      return isoDate(at(date) - sinceMonday * daySeconds);
    }
    case "month":
      return `${year}-${pad(month)}-01`;
    case "quarter":
      return `${year}-${pad(Math.floor((month - 1) / 3) * 3 + 1)}-01`;
    case "year":
      return `${year}-01-01`;
  }
};

const rowFor = (rows: VolumeRow[], key: string): VolumeRow => {
  const row = rows.find((candidate) => candidate.key === key);
  if (!row)
    throw new Error(`no row ${key} in ${rows.map((r) => r.key).join(", ")}`);
  return row;
};

const total = (values: (number | null)[]) =>
  values.reduce<number>((sum, value) => sum + (value ?? 0), 0);

describe("calendar periods", () => {
  test("weeks start on Monday and end on Sunday", () => {
    expect(periodStart("2026-12-21", "week")).toBe("2026-12-21");
    expect(periodStart("2026-12-20", "week")).toBe("2026-12-14");
    expect(periodEnd("2026-12-14", "week")).toBe("2026-12-20");
  });

  test("a week crossing a year end starts in the old year and ends in the new", () => {
    expect(periodStart("2026-01-01", "week")).toBe("2025-12-29");
    expect(periodEnd("2025-12-29", "week")).toBe("2026-01-04");
  });

  test("months, quarters and years start on their first calendar date", () => {
    expect(periodStart("2026-12-31", "month")).toBe("2026-12-01");
    expect(periodStart("2026-03-31", "quarter")).toBe("2026-01-01");
    expect(periodStart("2026-04-01", "quarter")).toBe("2026-04-01");
    expect(periodStart("2026-12-31", "quarter")).toBe("2026-10-01");
    expect(periodStart("2026-12-31", "year")).toBe("2026-01-01");
  });

  test("February ends on the 29th only in a leap year", () => {
    expect(periodEnd("2028-02-01", "month")).toBe("2028-02-29");
    expect(periodEnd("2026-02-01", "month")).toBe("2026-02-28");
  });

  test("quarters and years end on their last calendar date", () => {
    expect(periodEnd("2026-04-01", "quarter")).toBe("2026-06-30");
    expect(periodEnd("2026-10-01", "quarter")).toBe("2026-12-31");
    expect(periodEnd("2026-01-01", "year")).toBe("2026-12-31");
  });

  test.each([...volumePeriods])(
    "every date belongs to exactly one %s, with no gap to the next",
    (period) => {
      for (
        let time = at("2023-12-01");
        time <= at("2028-03-31");
        time += daySeconds
      ) {
        const date = isoDate(time);
        const start = periodStart(date, period);
        const end = periodEnd(start, period);
        const next = isoDate(at(end) + daySeconds);
        expect(start).toBe(referenceStart(date, period));
        expect(start <= date && date <= end).toBe(true);
        expect(periodStart(end, period)).toBe(start);
        expect(periodStart(next, period)).toBe(next);
      }
    },
  );
});

describe("aggregated volume", () => {
  const history = weekdays("2024-11-20", "2026-04-15").map((date, index) =>
    bar(date, 1_000 + ((index * 7919) % 5_003), 100 + (index % 9)),
  );
  const now = at("2026-04-15", "23:00:00");

  test.each([...volumePeriods])(
    "%s totals hold every bar once, oldest first",
    (period) => {
      const expected = new Map<string, { volume: number; sessions: number }>();
      for (const { time, volume } of history) {
        const key = referenceStart(isoDate(time), period);
        const group = expected.get(key) ?? { volume: 0, sessions: 0 };
        group.volume += volume ?? 0;
        group.sessions += 1;
        expected.set(key, group);
      }

      const rows = aggregateVolume(history, period, { now });

      expect(
        rows.map(({ key, volume, sessions }) => ({ key, volume, sessions })),
      ).toEqual([...expected].map(([key, group]) => ({ key, ...group })));
      expect(total(rows.map((row) => row.volume))).toBe(
        total(history.map((entry) => entry.volume)),
      );
      const keys = rows.map((row) => row.key);
      expect(keys).toEqual([...keys].sort());
    },
  );

  test("the trading days around New Year form one week", () => {
    const rows = aggregateVolume(
      [
        bar("2025-12-29", 1),
        bar("2025-12-30", 2),
        bar("2025-12-31", 4),
        bar("2026-01-02", 8),
        bar("2026-01-05", 16),
      ],
      "week",
      { now: at("2026-02-01") },
    );
    expect(rows.map((row) => [row.key, row.volume])).toEqual([
      ["2025-12-29", 15],
      ["2026-01-05", 16],
    ]);
  });

  test("a week whose Monday is a holiday is still keyed by its Monday", () => {
    const [row] = aggregateVolume(
      [bar("2026-01-20", 5), bar("2026-01-21", 6)],
      "week",
      { now: at("2026-02-01") },
    );
    expect(row?.key).toBe("2026-01-19");
    expect(row?.volume).toBe(11);
    expect(row?.start).toBe(at("2026-01-20"));
    expect(row?.end).toBe(at("2026-01-21"));
  });

  test("no bars give no periods", () => {
    for (const period of volumePeriods)
      expect(aggregateVolume([], period, { now })).toEqual([]);
  });

  test("one bar gives one period with its volume and nothing to compare", () => {
    const rows = aggregateVolume([bar("2026-03-04", 70)], "month", {
      now: at("2026-06-01"),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "2026-03-01",
      volume: 70,
      change: null,
      yearChange: null,
      priceChange: null,
    });
  });

  test("bars without volume are skipped in the sum and the session count", () => {
    const [row] = aggregateVolume(
      [bar("2026-03-02", 10), bar("2026-03-03", null), bar("2026-03-04", 20)],
      "week",
      { now: at("2026-06-01") },
    );
    expect(row).toMatchObject({ volume: 30, sessions: 2, average: 15 });
  });

  test("a period in which nothing reported volume is null, not zero", () => {
    const [row] = aggregateVolume(
      [bar("2026-03-02", null), bar("2026-03-03", null)],
      "week",
      { now: at("2026-06-01") },
    );
    expect(row?.volume).toBeNull();
  });

  test("bars are dated on the exchange's clock", () => {
    // 02:00 UTC on 1 April is still the evening of 31 March in New York.
    const evening: VolumeBar = {
      time: at("2026-04-01", "02:00:00"),
      close: 100,
      volume: 9,
    };
    const key = (timeZone?: string) =>
      aggregateVolume([evening], "month", {
        timeZone,
        now: at("2026-06-01"),
      })[0]?.key;
    expect(key("America/New_York")).toBe("2026-03-01");
    expect(key()).toBe("2026-04-01");
  });

  test("intraday bars of one date total into one session", () => {
    const rows = aggregateVolume(
      ["14:30:00", "15:30:00", "16:30:00"].map((clock, index) => ({
        time: at("2026-03-02", clock),
        close: 100,
        volume: [3, 4, 5][index],
      })),
      "day",
      { now: at("2026-06-01") },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "2026-03-02",
      volume: 12,
      sessions: 1,
    });
  });

  test("volume splits into bars that closed above and below the bar before", () => {
    const rows = aggregateVolume(
      [
        bar("2026-02-27", 1, 100),
        bar("2026-03-02", 10, 101),
        bar("2026-03-03", 20, 99),
        bar("2026-03-04", 40, 99),
        bar("2026-03-05", 80, 103),
      ],
      "week",
      { now: at("2026-06-01") },
    );
    expect(rowFor(rows, "2026-03-02")).toMatchObject({
      volume: 150,
      up: 90,
      down: 20,
    });
  });

  test("a period's price change runs from the close before it", () => {
    const rows = aggregateVolume(
      [
        bar("2026-02-27", 1, 80),
        bar("2026-03-02", 1, 90),
        bar("2026-03-06", 1, 100),
      ],
      "week",
      { now: at("2026-06-01") },
    );
    expect(rowFor(rows, "2026-03-02").priceChange).toBeCloseTo(25, 10);
  });

  test("does not modify the bars it is given", () => {
    const input = history.slice(0, 30).map((entry) => ({ ...entry }));
    const before = structuredClone(input);
    aggregateVolume(input, "week", { now });
    expect(input).toEqual(before);
  });
});

describe("running and complete periods", () => {
  // 2 March 2026 and 9 March 2026 are Mondays.
  const lastWeek = weekdays("2026-03-02", "2026-03-06").map((date) =>
    bar(date, 100),
  );

  test("a complete week is compared with the week before it", () => {
    const rows = aggregateVolume(
      [
        ...lastWeek,
        ...weekdays("2026-03-09", "2026-03-13").map((date) => bar(date, 150)),
      ],
      "week",
      { now: at("2026-03-16") },
    );
    const row = rowFor(rows, "2026-03-09");
    expect(row.partial).toBe(false);
    expect(row.change).toBeCloseTo(50, 10);
  });

  test("the week in progress is marked partial and the one before is not", () => {
    const rows = aggregateVolume(
      [...lastWeek, bar("2026-03-09", 200)],
      "week",
      { now: at("2026-03-10", "12:00:00") },
    );
    expect(rows.map((row) => [row.key, row.partial])).toEqual([
      ["2026-03-02", false],
      ["2026-03-09", true],
    ]);
  });

  test("a running week is compared like for like over its completed sessions", () => {
    const rows = aggregateVolume(
      [
        ...lastWeek,
        bar("2026-03-09", 200),
        bar("2026-03-10", 200),
        bar("2026-03-11", 10),
      ],
      "week",
      { now: at("2026-03-11", "16:00:00"), sessionClosed: false },
    );
    // Monday and Tuesday, 400, against last Monday and Tuesday, 200.
    expect(rowFor(rows, "2026-03-09").change).toBeCloseTo(100, 10);
  });

  test("a running week with no completed session yet has no comparison", () => {
    const rows = aggregateVolume([...lastWeek, bar("2026-03-09", 10)], "week", {
      now: at("2026-03-09", "16:00:00"),
      sessionClosed: false,
    });
    expect(rowFor(rows, "2026-03-09")).toMatchObject({
      volume: 10,
      partial: true,
      change: null,
    });
  });

  test("today is partial until its session has closed", () => {
    const bars = [bar("2026-03-09", 100), bar("2026-03-10", 150)];
    const today = (sessionClosed: boolean) =>
      rowFor(
        aggregateVolume(bars, "day", {
          now: at("2026-03-10", "22:00:00"),
          sessionClosed,
        }),
        "2026-03-10",
      );
    expect(today(false)).toMatchObject({ partial: true, change: null });
    expect(today(true).partial).toBe(false);
    expect(today(true).change).toBeCloseTo(50, 10);
  });

  test.each([
    ["month", "2026-03-01"],
    ["quarter", "2026-01-01"],
    ["year", "2026-01-01"],
  ] as const)("the current %s is partial while days remain", (period, key) => {
    const rows = aggregateVolume(
      weekdays("2024-12-02", "2026-03-10").map((date) => bar(date, 100)),
      period,
      { now: at("2026-03-10", "23:00:00"), sessionClosed: true },
    );
    expect(rowFor(rows, key).partial).toBe(true);
    // Every session traded the same volume, so like for like nothing changed.
    expect(rowFor(rows, key).change).toBeCloseTo(0, 10);
    expect(rows.at(-2)?.partial).toBe(false);
  });

  describe("a week the loaded history starts inside", () => {
    // History opens on a Wednesday.
    const rows = aggregateVolume(
      weekdays("2026-03-04", "2026-03-13").map((date) => bar(date, 100)),
      "week",
      { now: at("2026-03-16") },
    );

    test("is marked partial", () => {
      expect(rowFor(rows, "2026-03-02").partial).toBe(true);
    });

    test("is no base for the next week", () => {
      // 500 against a truncated 300 would read as +67% on unchanged volume.
      expect(rowFor(rows, "2026-03-09").change).toBeNull();
    });
  });

  test("a month is compared with the same month a year earlier", () => {
    const march2025 = weekdays("2025-03-03", "2025-03-31");
    const march2026 = weekdays("2026-03-02", "2026-03-31");
    const rows = aggregateVolume(
      weekdays("2025-01-01", "2026-04-10").map((date) =>
        bar(date, date < "2026-01-01" ? 100 : 150),
      ),
      "month",
      { now: at("2026-04-10", "23:00:00") },
    );
    const expected =
      ((march2026.length * 150) / (march2025.length * 100) - 1) * 100;
    expect(rowFor(rows, "2026-03-01").yearChange).toBeCloseTo(expected, 8);
    expect(rowFor(rows, "2025-06-01").yearChange).toBeNull();
  });

  test("a period after one with zero volume has no change", () => {
    const rows = aggregateVolume(
      [
        ...weekdays("2026-03-02", "2026-03-06").map((date) => bar(date, 0)),
        ...weekdays("2026-03-09", "2026-03-13").map((date) => bar(date, 100)),
      ],
      "week",
      { now: at("2026-03-16") },
    );
    expect(rowFor(rows, "2026-03-09").change).toBeNull();
  });
});

describe("volume change", () => {
  test("is the percent difference from the previous volume", () => {
    expect(volumeChange(150, 100)).toBeCloseTo(50, 10);
    expect(volumeChange(50, 100)).toBeCloseTo(-50, 10);
    expect(volumeChange(0, 100)).toBeCloseTo(-100, 10);
    expect(volumeChange(100, 100)).toBeCloseTo(0, 10);
  });

  test("is null when a side is missing or the base is zero", () => {
    expect(volumeChange(null, 100)).toBeNull();
    expect(volumeChange(undefined, 100)).toBeNull();
    expect(volumeChange(100, null)).toBeNull();
    expect(volumeChange(100, undefined)).toBeNull();
    expect(volumeChange(100, 0)).toBeNull();
    expect(volumeChange(0, 0)).toBeNull();
  });
});

describe("volume presence", () => {
  test("needs at least one bar above zero", () => {
    expect(hasVolume([])).toBe(false);
    expect(hasVolume([{ volume: null }, { volume: 0 }])).toBe(false);
    expect(hasVolume([{ volume: null }, { volume: 1 }])).toBe(true);
  });
});

describe("volume summary", () => {
  const dates = weekdays("2023-06-01", "2026-03-10");
  const windowOf = (bars: VolumeBar[], key: string, closed: boolean) => {
    const found = volumeSummary(bars, {
      now: at("2026-03-10", "16:00:00"),
      sessionClosed: closed,
    }).find((window) => window.key === key);
    if (!found) throw new Error(`no window ${key}`);
    return found;
  };

  test("the last five completed sessions are set against the five before", () => {
    const bars = dates.map((date, index) =>
      bar(date, index >= dates.length - 5 ? 150 : 100),
    );
    const week = windowOf(bars, "1W", true);
    expect(week).toMatchObject({
      sessions: 5,
      volume: 750,
      average: 150,
      partial: false,
      through: "2026-03-10",
    });
    expect(week.change).toBeCloseTo(50, 10);
  });

  test.each(["1W", "1M", "3M", "1Y"])(
    "the %s window sums its own sessions and compares the equal window before",
    (key) => {
      const volumes = dates.map((_, index) => 1_000 + ((index * 7919) % 5_003));
      const window = windowOf(
        dates.map((date, index) => bar(date, volumes[index])),
        key,
        true,
      );
      const current = total(volumes.slice(-window.sessions));
      const before = total(
        volumes.slice(-2 * window.sessions, -window.sessions),
      );
      expect(window.volume).toBe(current);
      expect(window.average).toBeCloseTo(current / window.sessions, 6);
      expect(window.change).toBeCloseTo((current / before - 1) * 100, 8);
    },
  );

  test("a running session stays out of the trailing windows and is not compared", () => {
    const bars = dates.map((date, index) =>
      bar(date, index === dates.length - 1 ? 25 : 100),
    );
    const today = windowOf(bars, "today", false);
    expect(today).toMatchObject({ volume: 25, partial: true, change: null });
    expect(today.ofPrevious).toBeCloseTo(25, 10);
    expect(windowOf(bars, "1W", false)).toMatchObject({
      volume: 500,
      partial: false,
      through: "2026-03-09",
    });
    expect(windowOf(bars, "1W", false).change).toBeCloseTo(0, 10);
  });

  test("windows the history cannot fill are null", () => {
    const short = weekdays("2026-03-05", "2026-03-10").map((date) =>
      bar(date, 100),
    );
    for (const key of ["1W", "1M", "3M", "1Y"])
      expect(windowOf(short, key, true)).toMatchObject({
        volume: null,
        average: null,
        change: null,
      });
  });

  test("no bars give no NaN and no figures", () => {
    for (const window of volumeSummary([], { now: at("2026-03-10") }))
      expect(window).toMatchObject({
        volume: null,
        average: null,
        change: null,
        ofPrevious: null,
        through: null,
      });
  });
});
