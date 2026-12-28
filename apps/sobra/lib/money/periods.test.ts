import { describe, expect, test } from "bun:test";
import {
  distinctPaydays,
  type MonthRule,
  periodLength,
  periodOf,
  previousPeriod,
  recentPeriods,
  within,
} from "./periods";

const DAY = 86_400_000;

/** Reference calendar, independent of the module's own date helpers. */
function shift(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);
}

function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

describe("a month that starts on a fixed day", () => {
  test("is the calendar month from the 1st", () => {
    expect(periodOf({ startDay: 1 }, "2026-02-14")).toEqual({
      start: "2026-02-01",
      end: "2026-02-28",
    });
  });

  test("opens on the start day and closes the day before it", () => {
    const rule = { startDay: 25 };
    expect(periodOf(rule, "2026-12-24")).toEqual({
      start: "2026-11-25",
      end: "2026-12-24",
    });
    expect(periodOf(rule, "2026-12-25")).toEqual({
      start: "2026-12-25",
      end: "2027-01-24",
    });
  });

  test("runs from 28 February to 27 March when it starts on the 28th", () => {
    expect(periodOf({ startDay: 28 }, "2026-03-01")).toEqual({
      start: "2026-02-28",
      end: "2026-03-27",
    });
  });
});

describe("a month that starts on payday", () => {
  const rule: MonthRule = {
    paydays: ["2026-09-25", "2026-10-23", "2026-11-27"],
  };

  test("runs from a payday to the day before the next", () => {
    const october = { start: "2026-10-23", end: "2026-11-26" };
    expect(periodOf(rule, "2026-10-23")).toEqual(october);
    expect(periodOf(rule, "2026-11-26")).toEqual(october);
    expect(periodOf(rule, "2026-11-27").start).toBe("2026-11-27");
    expect(periodOf(rule, "2026-10-22")).toEqual({
      start: "2026-09-25",
      end: "2026-10-22",
    });
  });

  test("repeats monthly after the last known payday", () => {
    expect(periodOf(rule, "2026-12-26")).toEqual({
      start: "2026-11-27",
      end: "2026-12-26",
    });
    expect(periodOf(rule, "2027-02-01")).toEqual({
      start: "2027-01-27",
      end: "2027-02-26",
    });
  });

  test("repeats monthly backwards before the first known payday", () => {
    expect(periodOf(rule, "2026-09-24")).toEqual({
      start: "2026-08-25",
      end: "2026-09-24",
    });
    expect(periodOf(rule, "2026-07-01")).toEqual({
      start: "2026-06-25",
      end: "2026-07-24",
    });
  });

  test("returns to the 31st after a shorter month", () => {
    const late: MonthRule = { paydays: ["2026-01-31"] };
    expect(periodOf(late, "2026-02-27")).toEqual({
      start: "2026-01-31",
      end: "2026-02-27",
    });
    expect(periodOf(late, "2026-02-28")).toEqual({
      start: "2026-02-28",
      end: "2026-03-30",
    });
    expect(periodOf(late, "2026-03-31").start).toBe("2026-03-31");
  });
});

describe("a payday missing from the list", () => {
  const starts = (first: string, second: string) => {
    const rule: MonthRule = { paydays: [first, second] };
    const found: string[] = [];
    for (let date = first; date < second; date = shift(date, 1)) {
      const { start } = periodOf(rule, date);
      if (found.at(-1) !== start) found.push(start);
    }
    return found;
  };

  test("does not make a double month", () => {
    const rule: MonthRule = { paydays: ["2026-05-25", "2026-07-24"] };
    const first = { start: "2026-05-25", end: "2026-06-24" };
    const second = { start: "2026-06-25", end: "2026-07-23" };
    expect(periodOf(rule, "2026-06-24")).toEqual(first);
    expect(periodOf(rule, "2026-06-25")).toEqual(second);
    expect(periodOf(rule, "2026-07-23")).toEqual(second);
    expect(periodOf(rule, "2026-07-24").start).toBe("2026-07-24");
    expect(previousPeriod(rule, second)).toEqual(first);
    expect(recentPeriods(rule, "2026-07-25", 3).slice(0, 2)).toEqual([
      first,
      second,
    ]);
  });

  test("leaves paydays 32 or 40 days apart as one period", () => {
    for (const gap of [32, 40]) {
      const second = shift("2026-05-25", gap);
      expect(starts("2026-05-25", second)).toEqual(["2026-05-25"]);
    }
  });

  test("ends a month 15 days before the next payday, not 14", () => {
    expect(starts("2026-03-10", "2026-04-25")).toEqual([
      "2026-03-10",
      "2026-04-10",
    ]);
    expect(starts("2026-03-10", "2026-04-24")).toEqual(["2026-03-10"]);
  });

  test("fills in several, each from the known one", () => {
    expect(starts("2026-01-31", "2026-05-29")).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
  });
});

describe("walking periods", () => {
  test("the previous period ends the day before this one starts", () => {
    const rule = { startDay: 25 };
    expect(previousPeriod(rule, periodOf(rule, "2027-01-05"))).toEqual({
      start: "2026-11-25",
      end: "2026-12-24",
    });
  });

  test("recent periods come oldest first and the last holds the date", () => {
    expect(recentPeriods({ startDay: 1 }, "2027-01-10", 3)).toEqual([
      { start: "2026-11-01", end: "2026-11-30" },
      { start: "2026-12-01", end: "2026-12-31" },
      { start: "2027-01-01", end: "2027-01-31" },
    ]);
    expect(recentPeriods({ startDay: 1 }, "2027-01-10", 1)).toEqual([
      { start: "2027-01-01", end: "2027-01-31" },
    ]);
  });

  test("length counts both ends", () => {
    expect(periodLength({ start: "2026-02-01", end: "2026-02-28" })).toBe(28);
    expect(periodLength({ start: "2026-12-05", end: "2026-12-05" })).toBe(1);
  });

  test("both ends are within, the days around them are not", () => {
    const period = { start: "2026-12-01", end: "2026-12-31" };
    expect(within(period, "2026-12-01")).toBe(true);
    expect(within(period, "2026-12-31")).toBe(true);
    expect(within(period, "2026-11-30")).toBe(false);
    expect(within(period, "2027-01-01")).toBe(false);
  });
});

describe("distinctPaydays", () => {
  test("sorts", () => {
    expect(distinctPaydays(["2026-11-25", "2026-09-25", "2026-10-25"])).toEqual(
      ["2026-09-25", "2026-10-25", "2026-11-25"],
    );
  });

  test("folds a payment 9 days later into the first and keeps one 10 days later", () => {
    expect(distinctPaydays(["2026-10-10", "2026-10-01"])).toEqual([
      "2026-10-01",
    ]);
    expect(distinctPaydays(["2026-10-11", "2026-10-01"])).toEqual([
      "2026-10-01",
      "2026-10-11",
    ]);
  });

  test("folds the same day given twice, and accepts no payments", () => {
    expect(distinctPaydays(["2026-10-01", "2026-10-01"])).toEqual([
      "2026-10-01",
    ]);
    expect(distinctPaydays([])).toEqual([]);
  });
});

test("every date belongs to exactly one period, and periods touch", () => {
  const pick = random(20261228);
  for (let round = 0; round < 400; round++) {
    let rule: MonthRule = { startDay: 1 + pick(28) };
    if (round % 2 === 0) {
      let payday = shift("2026-01-01", pick(60));
      const paydays: [string, ...string[]] = [payday];
      for (let more = pick(8); more > 0; more--) {
        payday = shift(payday, 10 + pick(round % 4 === 0 ? 120 : 35));
        paydays.push(payday);
      }
      rule = { paydays };
    }
    const date = shift("2025-06-01", pick(900));
    const period = periodOf(rule, date);
    const hint = JSON.stringify({ rule, date, period });

    expect(period.start <= date && date <= period.end, hint).toBe(true);
    expect(periodOf(rule, period.start), hint).toEqual(period);
    expect(periodOf(rule, period.end), hint).toEqual(period);
    expect(periodOf(rule, shift(period.end, 1)).start, hint).toBe(
      shift(period.end, 1),
    );
    const before = previousPeriod(rule, period);
    expect(before.end, hint).toBe(shift(period.start, -1));
    expect(periodOf(rule, before.end), hint).toEqual(before);
  }
});
