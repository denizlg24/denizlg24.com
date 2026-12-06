import { describe, expect, test } from "bun:test";
import {
  iosWeekday,
  localDayAt,
  parseClock,
  parseLocalDateTime,
} from "./local-time";

const localParts = (date: Date) => ({
  year: date.getFullYear(),
  month: date.getMonth() + 1,
  day: date.getDate(),
  hour: date.getHours(),
  minute: date.getMinutes(),
  second: date.getSeconds(),
});

describe("parseLocalDateTime", () => {
  test("reads a local date and time to the minute", () => {
    const date = parseLocalDateTime("2026-12-05T07:30");
    expect(date).not.toBeNull();
    if (!date) return;
    expect(localParts(date)).toEqual({
      year: 2026,
      month: 12,
      day: 5,
      hour: 7,
      minute: 30,
      second: 0,
    });
    expect(date.getTime()).toBe(new Date(2026, 11, 5, 7, 30).getTime());
  });

  test("accepts optional seconds", () => {
    const date = parseLocalDateTime("2026-12-05T07:30:15");
    expect(date).not.toBeNull();
    if (!date) return;
    expect(localParts(date)).toEqual({
      year: 2026,
      month: 12,
      day: 5,
      hour: 7,
      minute: 30,
      second: 15,
    });
  });

  test("accepts the first and last minute of a day", () => {
    expect(parseLocalDateTime("2026-12-05T00:00")?.getTime()).toBe(
      new Date(2026, 11, 5, 0, 0).getTime(),
    );
    expect(parseLocalDateTime("2026-12-31T23:59")?.getTime()).toBe(
      new Date(2026, 11, 31, 23, 59).getTime(),
    );
  });

  test("accepts a leap day in a leap year", () => {
    expect(parseLocalDateTime("2028-02-29T12:00")?.getTime()).toBe(
      new Date(2028, 1, 29, 12, 0).getTime(),
    );
  });

  test.each([
    "2026-12-05T07:30Z",
    "2026-12-05T07:30:00Z",
    "2026-12-05T07:30+01:00",
    "2026-12-05T07:30:00-05:00",
    "2026-12-05 07:30",
    "2026-12-05",
    "2026-12-5T07:30",
    "2026-12-05T7:30",
    "26-12-05T07:30",
    "",
    "tomorrow at seven",
  ])("rejects malformed input %p", (value) => {
    expect(parseLocalDateTime(value)).toBeNull();
  });

  test.each([
    "2026-02-30T10:00",
    "2027-02-29T10:00",
    "2026-04-31T10:00",
    "2026-12-05T24:00",
    "2026-13-01T10:00",
    "2026-00-10T10:00",
    "2026-12-00T10:00",
  ])("rejects the impossible date %p", (value) => {
    expect(parseLocalDateTime(value)).toBeNull();
  });
});

describe("localDayAt", () => {
  test("matches parsing the joined local date-time", () => {
    const joined = parseLocalDateTime("2026-12-05T07:30");
    expect(localDayAt("2026-12-05", "07:30")?.getTime()).toBe(
      joined?.getTime(),
    );
    expect(localDayAt("2026-12-05", "07:30")?.getTime()).toBe(
      new Date(2026, 11, 5, 7, 30).getTime(),
    );
  });

  test.each(["2026-12-5", "05-12-2026", "2026/12/05", "", "2026-12-05T"])(
    "returns null for the malformed day %p",
    (day) => {
      expect(localDayAt(day, "07:30")).toBeNull();
    },
  );
});

describe("parseClock", () => {
  test("reads a 24-hour clock time", () => {
    expect(parseClock("07:05")).toEqual({ hour: 7, minute: 5 });
    expect(parseClock("00:00")).toEqual({ hour: 0, minute: 0 });
    expect(parseClock("23:59")).toEqual({ hour: 23, minute: 59 });
  });

  test.each(["7:05", "24:00", "12:60", "ab", "", "07:5", "07:05:00"])(
    "rejects %p",
    (value) => {
      expect(parseClock(value)).toBeNull();
    },
  );
});

describe("iosWeekday", () => {
  test("numbers Sunday 1 through Saturday 7", () => {
    const sunday = new Date(2026, 11, 6, 12, 0);
    expect(sunday.getDay()).toBe(0);
    const expected = [1, 2, 3, 4, 5, 6, 7];
    const actual = expected.map((_, offset) =>
      iosWeekday(new Date(2026, 11, 6 + offset, 12, 0)),
    );
    expect(actual).toEqual(expected);
  });

  test("uses the local day at both ends of it", () => {
    expect(iosWeekday(new Date(2026, 11, 5, 0, 0))).toBe(7);
    expect(iosWeekday(new Date(2026, 11, 5, 23, 59))).toBe(7);
  });
});
