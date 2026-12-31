import { describe, expect, test } from "bun:test";
import { figure, periodStart, weeksToRead } from "./calendar";

const DAY = 86_400_000;
const FIRST_MONDAY = Date.parse("2021-01-04T00:00:00Z");

const mondaysThrough = (last: string) => {
  const mondays: string[] = [];
  for (
    let at = FIRST_MONDAY;
    at <= Date.parse(`${last}T00:00:00Z`);
    at += 7 * DAY
  )
    mondays.push(new Date(at).toISOString().slice(0, 10));
  return mondays;
};

const readAfter = (monday: string, elapsed: number) =>
  Date.parse(`${monday}T00:00:00Z`) + elapsed;

describe("printed figures", () => {
  test.each([
    ["1,234", 1234],
    ["1,234,567", 1_234_567],
    ["0", 0],
    ["0.0%", 0],
    ["-0.4%", -0.4],
    ["3.5%", 3.5],
    ["$-12.5B", -12.5e9],
    ["-$12.5B", -12.5e9],
    ["$12.5B", 12.5e9],
    ["231K", 231_000],
    ["1.35M", 1_350_000],
    ["81Bcf", 81e9],
  ])("reads %p as %p", (text, expected) => {
    const value = figure(text);
    expect(value).not.toBeNull();
    expect(value ?? Number.NaN).toBeCloseTo(expected, 3);
  });

  test.each([[null], [""], [" "], ["-"], ["%"], ["n/a"]])(
    "has no number for %p",
    (text) => {
      expect(figure(text)).toBeNull();
    },
  );
});

describe("the month a release covers", () => {
  test.each([
    ["Oct", "2026-11-05", "2026-10-01"],
    ["Dec", "2027-01-08", "2026-12-01"],
    ["Nov", "2026-11-25", "2026-11-01"],
    ["Nov", "2026-11-01", "2026-11-01"],
    ["Jan", "2027-01-31", "2027-01-01"],
    ["Dec", "2026-11-30", "2025-12-01"],
    ["Feb", "2027-01-15", "2026-02-01"],
    ["October", "2026-11-05", "2026-10-01"],
  ])("%s released on %s starts %s", (period, released, expected) => {
    expect(periodStart(period, released)).toBe(expected);
  });

  test.each([[null], [""], ["Q3"], ["Week 3"], ["2026"]])(
    "%p is not a month",
    (period) => {
      expect(periodStart(period, "2026-11-05")).toBeNull();
    },
  );
});

describe("weeks of the calendar to read", () => {
  const thursday = Date.parse("2026-12-31T12:00:00Z");
  const all = mondaysThrough("2026-12-28");

  test("an empty store needs every Monday since January 2021, newest first", () => {
    expect(weeksToRead(new Map(), thursday)).toEqual([...all].reverse());
  });

  test("the first week is the only one while it is running", () => {
    expect(weeksToRead(new Map(), Date.parse("2021-01-06T12:00:00Z"))).toEqual([
      "2021-01-04",
    ]);
  });

  test("a new week joins on its Monday, not the day before", () => {
    expect(weeksToRead(new Map(), Date.parse("2026-12-27T12:00:00Z"))[0]).toBe(
      "2026-12-21",
    );
    expect(weeksToRead(new Map(), Date.parse("2026-12-28T12:00:00Z"))[0]).toBe(
      "2026-12-28",
    );
  });

  test("only missing weeks and ones read too early come back", () => {
    const stored = new Map(
      all.map((monday) => [monday, readAfter(monday, 9 * DAY)]),
    );
    stored.delete("2022-03-07");
    stored.set("2024-07-01", readAfter("2024-07-01", 3 * DAY));
    stored.set("2026-12-28", readAfter("2026-12-28", 3 * DAY));
    expect(weeksToRead(stored, thursday)).toEqual([
      "2026-12-28",
      "2024-07-01",
      "2022-03-07",
    ]);
  });

  test("a week settles exactly eight days after its Monday", () => {
    const stored = new Map(
      all.map((monday) => [monday, readAfter(monday, 8 * DAY)]),
    );
    stored.set("2025-05-05", readAfter("2025-05-05", 8 * DAY - 1));
    stored.delete("2026-12-28");
    expect(weeksToRead(stored, thursday)).toEqual(["2026-12-28", "2025-05-05"]);
  });

  test("a settled week is never read again, however old the reading", () => {
    const stored = new Map(
      all.map((monday) => [monday, readAfter(monday, 8 * DAY)]),
    );
    expect(weeksToRead(stored, Date.parse("2027-01-03T12:00:00Z"))).toEqual([]);
  });
});
