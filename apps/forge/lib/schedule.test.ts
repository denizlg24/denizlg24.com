import { describe, expect, it } from "bun:test";

import { isValidCron } from "./cron";
import {
  describeCron,
  formatFireUtc,
  formatIn,
  scheduleText,
} from "./schedule";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("describeCron", () => {
  it("reads a daily time as Daily at HH:MM", () => {
    expect(describeCron("0 3 * * *")).toBe("Daily at 03:00");
    expect(describeCron("30 14 * * *")).toBe("Daily at 14:30");
  });

  it("reads a minute step as Every N minutes", () => {
    expect(describeCron("*/15 * * * *")).toBe("Every 15 minutes");
    expect(describeCron("*/5 * * * *")).toBe("Every 5 minutes");
  });

  it("reads an hourly minute as Hourly at :MM", () => {
    expect(describeCron("5 * * * *")).toBe("Hourly at :05");
  });

  it("reads weekdays as HH:MM on Mon–Fri", () => {
    expect(describeCron("0 9 * * 1-5")).toBe("09:00 on Mon–Fri");
  });

  it("names the day for an hourly minute on one day of the month", () => {
    expect(describeCron("5 * 1 * *")).toBe("Hourly at :05, day 1");
  });

  it("names the time and the day for a monthly run", () => {
    const text = describeCron("0 3 1 * *");
    expect(text).toContain("03:00");
    expect(text).toMatch(/\b1\b/);
    expect(text).not.toBe("Daily at 03:00");
  });

  it("names a single weekday", () => {
    const text = describeCron("0 9 * * 1");
    expect(text).toContain("09:00");
    expect(text).toContain("Mon");
    expect(text).not.toContain("Fri");
  });

  it("does not mislabel a complex expression as daily", () => {
    expect(describeCron("7,19 3-5 */2 1,6 *") ?? "").not.toMatch(/^Daily/);
  });

  it("does not call an hour list that wraps unevenly past midnight every 5 hours", () => {
    const cases: Array<[string, number[]]> = [
      ["0 1,6,11,16,21 * * *", [1, 6, 11, 16, 21]],
      ["0 0,5,10,15,20 * * *", [0, 5, 10, 15, 20]],
    ];
    for (const [cron, hours] of cases) {
      const text = describeCron(cron);
      if (text === null) throw new Error(`${cron} was not described`);
      expect(text).not.toMatch(/every 5 hours/i);
      for (const hour of hours) {
        expect(text).toMatch(new RegExp(`(^|\\D)0?${hour}(\\D|$)`));
      }
    }
  });

  it("reads an hour list that divides the day evenly as Every N hours", () => {
    expect(describeCron("0 0,3,6,9,12,15,18,21 * * *")).toBe(
      "Every 3 hours at :00",
    );
  });

  it("reads a full day-of-month range with one weekday as daily", () => {
    expect(describeCron("0 9 1-31 * MON")).toBe("Daily at 09:00");
  });

  it("names a weekday given by name", () => {
    expect(describeCron("0 9 * * MON")).toBe("09:00 on Mon");
  });

  it("reads a day of the month with every weekday as daily", () => {
    expect(describeCron("0 9 1 * 0-6")).toBe("Daily at 09:00");
  });

  it("is null for an invalid expression", () => {
    expect(describeCron("0 9 * *")).toBeNull();
    expect(describeCron("not cron")).toBeNull();
    expect(describeCron("")).toBeNull();
  });

  it("is null for every expression the validator rejects", () => {
    for (const expression of [
      "60 * * * *",
      "0 24 * * *",
      "0 0 32 * *",
      "0 0 * 13 *",
      "",
      "   ",
      "a b",
      "0 3 * *",
    ]) {
      expect(isValidCron(expression)).toBe(false);
      expect({ expression, text: describeCron(expression) }).toEqual({
        expression,
        text: null,
      });
    }
  });

  it("only describes expressions the validator accepts", () => {
    for (const expression of [
      "0 3 * * *",
      "*/15 * * * *",
      "0 0 3 * * *",
      "@daily",
      "0 3 * * 7",
      "60 * * * *",
      "0 60 * * *",
      "a b",
      "",
    ]) {
      if (describeCron(expression) !== null) {
        expect({ expression, valid: isValidCron(expression) }).toEqual({
          expression,
          valid: true,
        });
      }
    }
  });

  it("still describes the accepted daily and quarter-hour shapes", () => {
    expect(isValidCron("0 3 * * *")).toBe(true);
    expect(describeCron("0 3 * * *")).toBe("Daily at 03:00");
    expect(isValidCron("*/15 * * * *")).toBe(true);
    expect(describeCron("*/15 * * * *")).toBe("Every 15 minutes");
  });
});

describe("formatFireUtc", () => {
  it("formats a fire time in UTC, en-GB, 24-hour, without a comma", () => {
    expect(formatFireUtc(new Date("2025-12-11T03:00:00.000Z"))).toBe(
      "Thu 11 Dec 03:00",
    );
  });

  it("formats midnight as 00, not 24", () => {
    expect(formatFireUtc(new Date("2025-12-11T00:05:00.000Z"))).toBe(
      "Thu 11 Dec 00:05",
    );
  });

  it("formats the afternoon in 24-hour time", () => {
    expect(formatFireUtc(new Date("2025-12-11T15:30:00.000Z"))).toBe(
      "Thu 11 Dec 15:30",
    );
  });

  it("uses UTC whatever offset the instant was written in", () => {
    expect(formatFireUtc(new Date("2025-12-11T23:30:00.000-05:00"))).toBe(
      "Fri 12 Dec 04:30",
    );
  });
});

describe("scheduleText", () => {
  it("reads a phrasable cron", () => {
    expect(
      scheduleText({ cronExpression: "0 3 * * *", scheduledAt: null }),
    ).toBe("Daily at 03:00");
  });

  it("matches describeCron for any valid cron", () => {
    for (const cron of ["*/15 * * * *", "0 9 * * 1-5", "7,19 3-5 */2 1,6 *"]) {
      expect(scheduleText({ cronExpression: cron, scheduledAt: null })).toBe(
        describeCron(cron) ?? cron,
      );
    }
  });

  it("falls back to the raw expression when it cannot be read", () => {
    expect(
      scheduleText({ cronExpression: "not cron", scheduledAt: null }),
    ).toBe("not cron");
  });

  it("starts with Once for a one-off", () => {
    expect(
      scheduleText({
        cronExpression: null,
        scheduledAt: "2025-12-11T03:00:00.000Z",
      }),
    ).toStartWith("Once");
  });

  it("prefers the cron when both are set", () => {
    expect(
      scheduleText({
        cronExpression: "0 3 * * *",
        scheduledAt: "2025-12-11T03:00:00.000Z",
      }),
    ).toBe("Daily at 03:00");
  });

  it("is Manual with neither", () => {
    expect(scheduleText({ cronExpression: null, scheduledAt: null })).toBe(
      "Manual",
    );
  });
});

describe("formatIn", () => {
  it("is now under a second", () => {
    expect(formatIn(0)).toBe("now");
    expect(formatIn(999)).toBe("now");
  });

  it("is now for negative input", () => {
    expect(formatIn(-1)).toBe("now");
    expect(formatIn(-5 * HOUR)).toBe("now");
  });

  it("counts seconds under a minute", () => {
    expect(formatIn(SECOND)).toBe("1s");
    expect(formatIn(45 * SECOND)).toBe("45s");
    expect(formatIn(59 * SECOND)).toBe("59s");
  });

  it("counts floored minutes under an hour", () => {
    expect(formatIn(MINUTE)).toBe("1m");
    expect(formatIn(31 * MINUTE + 59 * SECOND)).toBe("31m");
    expect(formatIn(59 * MINUTE + 59 * SECOND)).toBe("59m");
  });

  it("counts hours and minutes under two days", () => {
    expect(formatIn(14 * HOUR + 44 * MINUTE)).toBe("14h 44m");
    expect(formatIn(47 * HOUR + 59 * MINUTE)).toBe("47h 59m");
    expect(formatIn(HOUR + MINUTE + 30 * SECOND)).toBe("1h 1m");
  });

  it("drops zero minutes", () => {
    expect(formatIn(HOUR)).toBe("1h");
    expect(formatIn(5 * HOUR + 30 * SECOND)).toBe("5h");
    expect(formatIn(24 * HOUR)).toBe("24h");
  });

  it("counts days and hours from two days", () => {
    expect(formatIn(2 * DAY)).toBe("2d");
    expect(formatIn(3 * DAY + 4 * HOUR)).toBe("3d 4h");
    expect(formatIn(3 * DAY + 4 * HOUR + 59 * MINUTE)).toBe("3d 4h");
    expect(formatIn(5 * DAY + 30 * MINUTE)).toBe("5d");
  });
});
