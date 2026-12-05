import { describe, expect, test } from "bun:test";
import { dateKey } from "./timeline-order";

describe("dateKey", () => {
  test("earlier years sort first", () => {
    expect(dateKey("2019")).toBeLessThan(dateKey("2020"));
    expect(dateKey("2020")).toBeLessThan(dateKey("2021"));
  });

  test("a year-only value gives a finite key", () => {
    expect(Number.isFinite(dateKey("2021"))).toBe(true);
    expect(Number.isFinite(dateKey("Sep 2021"))).toBe(true);
    expect(Number.isFinite(dateKey("September 2019"))).toBe(true);
  });

  test("months order within a year and before the next year", () => {
    expect(dateKey("Jan 2020")).toBeLessThan(dateKey("Sep 2020"));
    expect(dateKey("Sep 2020")).toBeLessThan(dateKey("2021"));
  });

  test("December of one year sorts before January of the next", () => {
    expect(dateKey("Dec 2020")).toBeLessThan(dateKey("Jan 2021"));
  });

  test("every abbreviated month orders correctly within a year", () => {
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    for (let i = 1; i < months.length; i += 1) {
      expect(dateKey(`${months[i - 1]} 2022`)).toBeLessThan(
        dateKey(`${months[i]} 2022`),
      );
    }
  });

  test("full month names order like their abbreviations", () => {
    expect(dateKey("August 2019")).toBeLessThan(dateKey("September 2019"));
    expect(dateKey("September 2019")).toBeLessThan(dateKey("October 2019"));
    expect(dateKey("September 2019")).toBeLessThan(dateKey("Sep 2021"));
  });

  test("a value with no 4-digit year sorts last", () => {
    expect(dateKey("Present")).toBe(Number.POSITIVE_INFINITY);
    expect(dateKey("")).toBe(Number.POSITIVE_INFINITY);
    expect(dateKey("Sep")).toBe(Number.POSITIVE_INFINITY);
    expect(dateKey("Sep 21")).toBe(Number.POSITIVE_INFINITY);
  });

  test("sorting by the key puts dates in chronological order, yearless last", () => {
    const input = [
      "2021",
      "Present",
      "Sep 2020",
      "Jan 2020",
      "2019",
      "Mar 2018",
    ];
    const ordered = [...input].sort((a, b) => dateKey(a) - dateKey(b));
    expect(ordered).toEqual([
      "Mar 2018",
      "2019",
      "Jan 2020",
      "Sep 2020",
      "2021",
      "Present",
    ]);
  });
});
