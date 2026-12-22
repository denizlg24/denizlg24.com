import { describe, expect, test } from "bun:test";

import {
  dstWarnings,
  isValidCronExpression,
  isValidTimeZone,
  nextCronRuns,
  type ParsedCron,
  parseCron,
} from "./index";

function parsed(expression: string): ParsedCron {
  const result = parseCron(expression);
  if (!result.ok) throw new Error(`${expression}: ${result.error}`);
  return result.cron;
}

function sorted(values: readonly number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function range(from: number, to: number, step = 1): number[] {
  const out: number[] = [];
  for (let value = from; value <= to; value += step) out.push(value);
  return out;
}

function isoList(dates: readonly Date[]): string[] {
  return dates.map((date) => date.toISOString());
}

describe("parseCron", () => {
  test("a plain 5-field expression expands each field", () => {
    const cron = parsed("0 9 * * 1");
    expect(sorted(cron.minutes)).toEqual([0]);
    expect(sorted(cron.hours)).toEqual([9]);
    expect(sorted(cron.daysOfMonth)).toEqual(range(1, 31));
    expect(sorted(cron.months)).toEqual(range(1, 12));
    expect(sorted(cron.daysOfWeek)).toEqual([1]);
  });

  test("a list names exactly its members", () => {
    expect(sorted(parsed("5,1,30 * * * *").minutes)).toEqual([1, 5, 30]);
  });

  test("a range includes both ends", () => {
    expect(sorted(parsed("0 9-17 * * *").hours)).toEqual(range(9, 17));
  });

  test("a step over * starts at the field minimum", () => {
    expect(sorted(parsed("*/15 * * * *").minutes)).toEqual([0, 15, 30, 45]);
  });

  test("a step over a range starts at the range start", () => {
    expect(sorted(parsed("0-30/10 * * * *").minutes)).toEqual([0, 10, 20, 30]);
  });

  test("a step over the day-of-month field starts at 1", () => {
    expect(sorted(parsed("0 0 */10 * *").daysOfMonth)).toEqual([1, 11, 21, 31]);
  });

  test("month names read as their month numbers", () => {
    expect(sorted(parsed("0 0 1 JAN,JUL *").months)).toEqual([1, 7]);
  });

  test("a range of month names expands", () => {
    expect(sorted(parsed("0 0 1 MAR-MAY *").months)).toEqual([3, 4, 5]);
  });

  test("weekday names read as 0 (Sunday) to 6 (Saturday)", () => {
    expect(sorted(parsed("0 0 * * SUN,SAT").daysOfWeek)).toEqual([0, 6]);
  });

  test("a range of weekday names expands", () => {
    expect(sorted(parsed("0 0 * * MON-FRI").daysOfWeek)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  test("a day field that is exactly * is a wildcard", () => {
    const cron = parsed("0 0 * * *");
    expect(cron.dayOfMonthWildcard).toBe(true);
    expect(cron.dayOfWeekWildcard).toBe(true);
  });

  test("a day field that is exactly ? is a wildcard", () => {
    const cron = parsed("0 0 ? * 1");
    expect(cron.dayOfMonthWildcard).toBe(true);
    expect(cron.dayOfWeekWildcard).toBe(false);
  });

  test("a stepped * in a day field is not a wildcard", () => {
    const cron = parsed("0 0 */2 * 1");
    expect(cron.dayOfMonthWildcard).toBe(false);
  });

  test("every field at its maximum is accepted", () => {
    expect(parseCron("59 23 31 12 6").ok).toBe(true);
  });

  test("every field at its minimum is accepted", () => {
    expect(parseCron("0 0 1 1 0").ok).toBe(true);
  });

  test("a failure carries an error message", () => {
    const result = parseCron("not a cron");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });
});

describe("isValidCronExpression", () => {
  const VALID = [
    "* * * * *",
    "0 9 * * 1",
    "*/5 * * * *",
    "0 0-6/2 * * *",
    "15,45 8-18 * * MON-FRI",
    "0 0 1 JAN *",
    "30 1 13 * 5",
  ];
  for (const expression of VALID) {
    test(`accepts ${JSON.stringify(expression)}`, () => {
      expect(isValidCronExpression(expression)).toBe(true);
    });
  }

  const INVALID: [string, string][] = [
    ["a 6-field expression", "0 0 9 * * 1"],
    ["a 4-field expression", "0 9 * *"],
    ["an empty string", ""],
    ["whitespace only", "   "],
    ["minute 60", "60 * * * *"],
    ["hour 24", "0 24 * * *"],
    ["day of month 0", "0 0 0 * *"],
    ["day of month 32", "0 0 32 * *"],
    ["month 0", "0 0 1 0 *"],
    ["month 13", "0 0 1 13 *"],
    ["weekday 7", "0 0 * * 7"],
    ["weekday 8", "0 0 * * 8"],
    ["a weekday range ending at 7", "0 0 * * 5-7"],
    ["a negative minute", "-1 * * * *"],
    ["a zero step", "*/0 * * * *"],
    ["a non-numeric token", "a b c d e"],
    ["garbage", "every day at nine"],
    ["an unknown month name", "0 0 1 FOO *"],
    ["an unknown weekday name", "0 0 * * FUNDAY"],
    ["a CRON_TZ prefix", "CRON_TZ=Europe/Lisbon 0 9 * * 1"],
    ["a TZ prefix", "TZ=UTC 0 9 * * 1"],
    ["a CRON_TZ prefix naming UTC", "CRON_TZ=UTC 0 9 * * 1"],
  ];
  for (const [label, expression] of INVALID) {
    test(`refuses ${label}`, () => {
      expect(isValidCronExpression(expression)).toBe(false);
    });
  }

  test("parseCron and isValidCronExpression agree", () => {
    for (const expression of [...VALID, ...INVALID.map(([, value]) => value)]) {
      expect(parseCron(expression).ok).toBe(isValidCronExpression(expression));
    }
  });
});

describe("isValidTimeZone", () => {
  for (const zone of [
    "Europe/Lisbon",
    "UTC",
    "America/New_York",
    "Asia/Kolkata",
  ]) {
    test(`accepts ${zone}`, () => {
      expect(isValidTimeZone(zone)).toBe(true);
    });
  }

  test("refuses Mars/Base", () => {
    expect(isValidTimeZone("Mars/Base")).toBe(false);
  });

  test("refuses an empty string", () => {
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("nextCronRuns", () => {
  test("Monday 09:00 in Lisbon in summer is 08:00Z", () => {
    // 2026-07-05 is a Sunday; Lisbon is on WEST (UTC+1).
    const runs = nextCronRuns(
      "0 9 * * 1",
      "Europe/Lisbon",
      new Date("2026-07-05T12:00:00Z"),
      3,
    );
    expect(isoList(runs)).toEqual([
      "2026-07-06T08:00:00.000Z",
      "2026-07-13T08:00:00.000Z",
      "2026-07-20T08:00:00.000Z",
    ]);
  });

  test("Monday 09:00 in Lisbon in winter is 09:00Z", () => {
    // 2026-12-06 is a Sunday; Lisbon is on WET (UTC+0).
    const runs = nextCronRuns(
      "0 9 * * 1",
      "Europe/Lisbon",
      new Date("2026-12-06T12:00:00Z"),
      3,
    );
    expect(isoList(runs)).toEqual([
      "2026-12-07T09:00:00.000Z",
      "2026-12-14T09:00:00.000Z",
      "2026-12-21T09:00:00.000Z",
    ]);
  });

  test("the wall-clock time holds across the October DST change", () => {
    // Lisbon leaves summer time on Sunday 2026-10-25.
    const runs = nextCronRuns(
      "0 9 * * 1",
      "Europe/Lisbon",
      new Date("2026-10-18T12:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2026-10-19T08:00:00.000Z",
      "2026-10-26T09:00:00.000Z",
    ]);
  });

  test("the wall-clock time holds across the March DST change", () => {
    // Lisbon enters summer time on Sunday 2027-03-28.
    const runs = nextCronRuns(
      "0 9 * * 1",
      "Europe/Lisbon",
      new Date("2027-03-21T12:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2027-03-22T09:00:00.000Z",
      "2027-03-29T08:00:00.000Z",
    ]);
  });

  test("returns exactly count runs", () => {
    const runs = nextCronRuns(
      "*/15 * * * *",
      "UTC",
      new Date("2026-01-01T00:00:00Z"),
      5,
    );
    expect(runs.length).toBe(5);
  });

  test("a count of zero returns nothing", () => {
    expect(
      nextCronRuns("* * * * *", "UTC", new Date("2026-01-01T00:00:00Z"), 0),
    ).toEqual([]);
  });

  test("runs are strictly after the given instant", () => {
    const runs = nextCronRuns(
      "0 9 * * 1",
      "Europe/Lisbon",
      new Date("2026-07-06T08:00:00Z"),
      1,
    );
    expect(isoList(runs)).toEqual(["2026-07-13T08:00:00.000Z"]);
  });

  test("every-minute runs in UTC are consecutive minutes", () => {
    const runs = nextCronRuns(
      "* * * * *",
      "UTC",
      new Date("2026-01-01T00:00:30Z"),
      3,
    );
    expect(isoList(runs)).toEqual([
      "2026-01-01T00:01:00.000Z",
      "2026-01-01T00:02:00.000Z",
      "2026-01-01T00:03:00.000Z",
    ]);
  });

  test("runs are strictly increasing", () => {
    const runs = nextCronRuns(
      "7,37 */3 * * *",
      "Europe/Lisbon",
      new Date("2026-10-24T00:00:00Z"),
      20,
    );
    for (let index = 1; index < runs.length; index += 1) {
      const previous = runs[index - 1];
      const current = runs[index];
      if (!previous || !current) throw new Error("missing run");
      expect(current.getTime()).toBeGreaterThan(previous.getTime());
    }
  });

  test("a restricted day of month and day of week fire on a day matching either", () => {
    // "the 13th, or any Friday". November 2026 starts on a Sunday, so its
    // Fridays are 6, 13, 20, 27; December's are 4, 11, 18 and the 13th is a Sunday.
    const runs = nextCronRuns(
      "0 0 13 * 5",
      "UTC",
      new Date("2026-11-01T00:00:00Z"),
      7,
    );
    expect(isoList(runs)).toEqual([
      "2026-11-06T00:00:00.000Z",
      "2026-11-13T00:00:00.000Z",
      "2026-11-20T00:00:00.000Z",
      "2026-11-27T00:00:00.000Z",
      "2026-12-04T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
      "2026-12-13T00:00:00.000Z",
    ]);
  });

  test("a stepped day of month with a restricted weekday fires on either", () => {
    // */2 in day-of-month is the odd days; Mondays in November 2026 are 2, 9, 16, 23, 30.
    const runs = nextCronRuns(
      "0 0 */2 * 1",
      "UTC",
      new Date("2026-11-01T00:00:00Z"),
      10,
    );
    expect(isoList(runs)).toEqual(
      [2, 3, 5, 7, 9, 11, 13, 15, 16, 17].map(
        (day) => `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`,
      ),
    );
  });

  test("a ? day of month with a restricted weekday fires on the weekday only", () => {
    const runs = nextCronRuns(
      "0 0 ? * 1",
      "UTC",
      new Date("2026-11-01T00:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2026-11-02T00:00:00.000Z",
      "2026-11-09T00:00:00.000Z",
    ]);
  });

  test("a restricted day of month alone ignores the weekday", () => {
    const runs = nextCronRuns(
      "0 0 1 * *",
      "UTC",
      new Date("2026-11-15T00:00:00Z"),
      3,
    );
    expect(isoList(runs)).toEqual([
      "2026-12-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
      "2027-02-01T00:00:00.000Z",
    ]);
  });

  test("a restricted day of week alone ignores the day of month", () => {
    // 2026-11-01 is a Sunday.
    const runs = nextCronRuns(
      "0 0 * * 0",
      "UTC",
      new Date("2026-10-31T12:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2026-11-01T00:00:00.000Z",
      "2026-11-08T00:00:00.000Z",
    ]);
  });

  test("the 31st skips months that have no 31st", () => {
    const runs = nextCronRuns(
      "0 12 31 * *",
      "UTC",
      new Date("2027-01-31T13:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2027-03-31T12:00:00.000Z",
      "2027-05-31T12:00:00.000Z",
    ]);
  });

  test("a month restriction is honoured", () => {
    const runs = nextCronRuns(
      "0 6 1 JAN,JUL *",
      "UTC",
      new Date("2026-02-01T00:00:00Z"),
      2,
    );
    expect(isoList(runs)).toEqual([
      "2026-07-01T06:00:00.000Z",
      "2027-01-01T06:00:00.000Z",
    ]);
  });

  test("a non-UTC zone east of Greenwich shifts the instant back", () => {
    // Asia/Kolkata is UTC+05:30 with no DST.
    const runs = nextCronRuns(
      "0 9 * * *",
      "Asia/Kolkata",
      new Date("2026-06-01T00:00:00Z"),
      1,
    );
    expect(isoList(runs)).toEqual(["2026-06-01T03:30:00.000Z"]);
  });
});

describe("dstWarnings", () => {
  const FROM = new Date("2026-06-01T00:00:00Z");

  test("01:30 daily in Lisbon warns", () => {
    expect(
      dstWarnings("30 1 * * *", "Europe/Lisbon", FROM).length,
    ).toBeGreaterThan(0);
  });

  test("01:30 daily in Lisbon names the October overlap and the March gap", () => {
    const text = dstWarnings("30 1 * * *", "Europe/Lisbon", FROM).join("\n");
    expect(text).toContain("2026-10-25");
    expect(text).toContain("2027-03-28");
  });

  test("12:30 daily in Lisbon does not warn", () => {
    expect(dstWarnings("30 12 * * *", "Europe/Lisbon", FROM)).toEqual([]);
  });

  test("01:30 daily in UTC does not warn", () => {
    expect(dstWarnings("30 1 * * *", "UTC", FROM)).toEqual([]);
  });

  test("a horizon that ends before the October change does not warn", () => {
    // 2026-06-01 plus 30 days stops in early July.
    expect(dstWarnings("30 1 * * *", "Europe/Lisbon", FROM, 30)).toEqual([]);
  });

  test("a horizon that covers October but not March warns only about October", () => {
    // 2026-06-01 plus 200 days ends mid-December.
    const text = dstWarnings("30 1 * * *", "Europe/Lisbon", FROM, 200).join(
      "\n",
    );
    expect(text).toContain("2026-10-25");
    expect(text).not.toContain("2027-03-28");
  });

  test("a job that fires only on days with no DST change does not warn", () => {
    // Weekdays only: both changes in the horizon fall on a Sunday.
    expect(dstWarnings("30 1 * * MON-FRI", "Europe/Lisbon", FROM)).toEqual([]);
  });
});
