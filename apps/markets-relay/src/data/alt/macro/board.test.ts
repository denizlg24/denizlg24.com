import { describe, expect, test } from "bun:test";
import { changes, recessionSpans } from "./board";

const monthsFrom = (start: string, values: number[]) =>
  values.map((value, index) => {
    const date = new Date(`${start}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + index);
    return { date: date.toISOString().slice(0, 10), value };
  });

const rounded = (rows: { date: string; value: number }[]) =>
  rows.map(({ date, value }) => [date, Math.round(value * 1e6) / 1e6]);

describe("change on the period before", () => {
  test("each reading less the previous one, without the first", () => {
    expect(
      rounded(
        changes(monthsFrom("2026-11-01", [150, 162, 158, 158]), "period"),
      ),
    ).toEqual([
      ["2026-12-01", 12],
      ["2027-01-01", -4],
      ["2027-02-01", 0],
    ]);
  });

  test("nothing to compare gives nothing", () => {
    expect(changes([], "period")).toEqual([]);
    expect(changes(monthsFrom("2026-01-01", [5]), "period")).toEqual([]);
  });

  test("quarterly readings are compared with the quarter before", () => {
    expect(
      rounded(
        changes(
          [
            { date: "2026-01-01", value: 10 },
            { date: "2026-04-01", value: 13 },
            { date: "2026-07-01", value: 11 },
          ],
          "period",
        ),
      ),
    ).toEqual([
      ["2026-04-01", 3],
      ["2026-07-01", -2],
    ]);
  });

  test("a missing month leaves the next one out too", () => {
    const rows = monthsFrom("2026-01-01", [10, 11, 99, 14, 16, 19]).filter(
      ({ date }) => date !== "2026-03-01",
    );
    expect(rounded(changes(rows, "period"))).toEqual([
      ["2026-02-01", 1],
      ["2026-05-01", 2],
      ["2026-06-01", 3],
    ]);
  });
});

describe("change on the year before", () => {
  const rows = monthsFrom(
    "2025-01-01",
    [100, 200, 50, 10, 10, 10, 10, 10, 10, 10, 10, 10, 103, 190, 50],
  );

  test("is the percent against the same month a year earlier", () => {
    expect(rounded(changes(rows, "year"))).toEqual([
      ["2026-01-01", 3],
      ["2026-02-01", -5],
      ["2026-03-01", 0],
    ]);
  });

  test("leaves out a month whose year-earlier reading is missing", () => {
    expect(
      rounded(
        changes(
          rows.filter(({ date }) => date !== "2025-02-01"),
          "year",
        ),
      ),
    ).toEqual([
      ["2026-01-01", 3],
      ["2026-03-01", 0],
    ]);
  });

  test("less than a year of readings gives nothing", () => {
    expect(changes(rows.slice(0, 12), "year")).toEqual([]);
  });
});

describe("recessions", () => {
  test("each run of flagged months is one span", () => {
    expect(
      recessionSpans(monthsFrom("2026-01-01", [0, 1, 1, 1, 0, 0, 1, 0])),
    ).toEqual([
      ["2026-02-01", "2026-04-01"],
      ["2026-07-01", "2026-07-01"],
    ]);
  });

  test("one still running ends at the last month", () => {
    expect(recessionSpans(monthsFrom("2026-01-01", [0, 0, 1, 1]))).toEqual([
      ["2026-03-01", "2026-04-01"],
    ]);
  });

  test("one under way at the start begins with the first month", () => {
    expect(recessionSpans(monthsFrom("2026-01-01", [1, 1, 0]))).toEqual([
      ["2026-01-01", "2026-02-01"],
    ]);
  });

  test("quiet or empty histories have none", () => {
    expect(recessionSpans([])).toEqual([]);
    expect(recessionSpans(monthsFrom("2026-01-01", [0, 0, 0]))).toEqual([]);
  });
});
