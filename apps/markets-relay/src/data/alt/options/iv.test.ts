import { describe, expect, test } from "bun:test";
import { mergeIv, parseCboeHistory } from "./iv";

describe("parseCboeHistory", () => {
  const HEADER = "DATE,OPEN,HIGH,LOW,CLOSE";

  test("reads the close as a fraction on an ISO date", () => {
    const points = parseCboeHistory(
      `${HEADER}\n01/07/2011,32.10,33.05,31.20,31.57\n01/10/2011,31.90,32.40,30.80,32.00\n`,
    );
    expect(points.map(({ date }) => date)).toEqual([
      "2011-01-07",
      "2011-01-10",
    ]);
    expect(points[0]?.iv).toBeCloseTo(0.3157, 10);
    expect(points[1]?.iv).toBeCloseTo(0.32, 10);
  });

  test("reads CRLF line endings", () => {
    const points = parseCboeHistory(
      `${HEADER}\r\n01/07/2011,32.10,33.05,31.20,31.57\r\n`,
    );
    expect(points).toHaveLength(1);
    expect(points[0]?.iv).toBeCloseTo(0.3157, 10);
  });

  test.each([
    ["no close", "01/10/2011,31.90,32.40,30.80"],
    ["an empty close", "01/10/2011,31.90,32.40,30.80,"],
    ["a close that is not a number", "01/10/2011,31.90,32.40,30.80,N/A"],
    ["no date", ",31.90,32.40,30.80,32.00"],
    ["a date that is not a date", "yesterday,31.90,32.40,30.80,32.00"],
    ["a thirteenth month", "13/45/2011,31.90,32.40,30.80,32.00"],
    ["nothing in it", ""],
  ])("skips a row with %s", (_, malformed) => {
    const points = parseCboeHistory(
      `${HEADER}\n${malformed}\n01/11/2011,30.00,31.00,29.00,30.50`,
    );
    expect(points.map(({ date }) => date)).toEqual(["2011-01-11"]);
  });

  test("returns nothing without rows", () => {
    expect(parseCboeHistory("")).toEqual([]);
    expect(parseCboeHistory(HEADER)).toEqual([]);
  });
});

describe("mergeIv", () => {
  const archive = {
    source: "archive" as const,
    points: [{ date: "2026-03-04", iv: 0.21 }],
  };
  const alphaquery = {
    source: "alphaquery" as const,
    points: [
      { date: "2026-03-04", iv: 0.22 },
      { date: "2026-03-03", iv: 0.23 },
    ],
  };
  const cboe = {
    source: "cboe" as const,
    points: [
      { date: "2026-03-02", iv: 0.26 },
      { date: "2026-03-04", iv: 0.24 },
      { date: "2026-03-03", iv: 0.25 },
    ],
  };
  const merged = [
    { date: "2026-03-02", iv: 0.26, source: "cboe" as const },
    { date: "2026-03-03", iv: 0.23, source: "alphaquery" as const },
    { date: "2026-03-04", iv: 0.21, source: "archive" as const },
  ];

  test.each([
    ["best source first", [archive, alphaquery, cboe]],
    ["best source last", [cboe, alphaquery, archive]],
    ["best source in the middle", [alphaquery, archive, cboe]],
  ])("keeps the best source of each date, by date, given %s", (_, series) => {
    expect(mergeIv(series)).toEqual(merged);
  });

  test("falls through an empty source", () => {
    expect(
      mergeIv([{ source: "archive", points: [] }, alphaquery]).map(
        ({ source }) => source,
      ),
    ).toEqual(["alphaquery", "alphaquery"]);
  });

  test("returns nothing for no points", () => {
    expect(mergeIv([])).toEqual([]);
  });
});
