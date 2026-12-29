import { describe, expect, test } from "bun:test";
import { type SeriesReport, seriesFlows } from "./fund-flows";

const report = (
  date: string,
  net: SeriesReport["net"],
  rest: Partial<SeriesReport> = {},
): SeriesReport => ({
  seriesId: "S1",
  date,
  filed: "2026-12-01",
  netAssets: 1000,
  net,
  ...rest,
});

/** October 2025 to September 2026: 60, 30, -10 and 40 make 120. */
const year = [
  report("2025-12-31", [10, 20, 30], { netAssets: 500, filed: "2026-02-27" }),
  report("2026-03-31", [10, 10, 10], { netAssets: 600, filed: "2026-05-29" }),
  report("2026-06-30", [-30, 10, 10], { netAssets: 700, filed: "2026-08-28" }),
  report("2026-09-30", [5, 15, 20], { netAssets: 800, filed: "2026-11-27" }),
];

describe("a series' latest quarter", () => {
  test("is the sum of three months in percent of net assets", () => {
    expect(seriesFlows([report("2026-09-30", [10, 20, 30])])).toEqual(
      new Map([["S1", { month: "2026-09", quarter: 6, year: null }]]),
    );
  });

  test("can be an outflow, or nothing at all", () => {
    expect(
      seriesFlows([report("2026-09-30", [-100, 20, -45])]).get("S1")?.quarter,
    ).toBe(-12.5);
    expect(
      seriesFlows([report("2026-09-30", [0, 0, 0])]).get("S1")?.quarter,
    ).toBe(0);
  });

  test.each([0, 1, 2])("missing month %i leaves the series out", (missing) => {
    const net: SeriesReport["net"] = [1, 2, 3];
    net[missing] = null;
    expect(seriesFlows([report("2026-09-30", net)]).size).toBe(0);
    expect(
      seriesFlows([...year.slice(0, 3), report("2026-09-30", net)]).size,
    ).toBe(0);
  });

  test.each([0, -5])("net assets of %i leave the series out", (netAssets) => {
    expect(
      seriesFlows([report("2026-09-30", [1, 2, 3], { netAssets })]).size,
    ).toBe(0);
  });

  test("no reports, no flows", () => {
    expect(seriesFlows([]).size).toBe(0);
  });
});

describe("a series' last twelve months", () => {
  test("are summed over the latest net assets", () => {
    // 40 and 120 of 800.
    expect(seriesFlows(year).get("S1")).toEqual({
      month: "2026-09",
      quarter: 5,
      year: 15,
    });
  });

  test("leave out months further back", () => {
    expect(
      seriesFlows([report("2025-09-30", [900, 900, 900]), ...year]).get("S1")
        ?.year,
    ).toBe(15);
  });

  test("are unknown while a quarter is missing", () => {
    for (const missing of [0, 1, 2]) {
      const known = year.filter((_, index) => index !== missing);
      expect([missing, seriesFlows(known).get("S1")]).toEqual([
        missing,
        { month: "2026-09", quarter: 5, year: null },
      ]);
    }
  });

  test("an older quarter does not stand in for a missing one", () => {
    expect(
      seriesFlows([report("2025-09-30", [1, 1, 1]), ...year.slice(1)]).get("S1")
        ?.year,
    ).toBeNull();
  });

  test("are unknown while a single month is missing", () => {
    expect(
      seriesFlows([
        ...year.filter((each) => each.date !== "2026-03-31"),
        report("2026-03-31", [10, null, 10]),
      ]).get("S1"),
    ).toEqual({ month: "2026-09", quarter: 5, year: null });
  });

  test("run across the turn of the year", () => {
    expect(
      seriesFlows([
        report("2025-04-30", [1, 1, 1]),
        report("2025-07-31", [2, 2, 2]),
        report("2025-10-31", [3, 3, 3]),
        report("2026-01-31", [4, 4, 4], { netAssets: 100 }),
      ]).get("S1"),
    ).toEqual({ month: "2026-01", quarter: 12, year: 30 });
  });
});

describe("amended reports", () => {
  const amended = report("2026-09-30", [10, 20, 50], {
    netAssets: 1600,
    filed: "2026-12-15",
  });

  test("the one filed last wins, whichever comes first", () => {
    // 80 of 1600, and 60 + 30 - 10 + 80 = 160 of 1600.
    const expected = { month: "2026-09", quarter: 5, year: 10 };
    expect(seriesFlows([...year, amended]).get("S1")).toEqual(expected);
    expect(seriesFlows([amended, ...year]).get("S1")).toEqual(expected);
  });

  test("an older quarter's amendment counts towards the year", () => {
    // 80 more than before: 200 of 800.
    const older = report("2026-03-31", [50, 50, 10], { filed: "2026-12-15" });
    expect(seriesFlows([older, ...year]).get("S1")).toEqual({
      month: "2026-09",
      quarter: 5,
      year: 25,
    });
  });
});

describe("many reports together", () => {
  test("their order does not matter", () => {
    const expected = seriesFlows(year);
    expect(seriesFlows([...year].reverse())).toEqual(expected);
    expect(seriesFlows([...year.slice(2), ...year.slice(0, 2)])).toEqual(
      expected,
    );
  });

  test("each series has its own", () => {
    const flows = seriesFlows([
      ...year,
      report("2026-10-31", [1, 2, 7], { seriesId: "S2", netAssets: 100 }),
      report("2026-10-31", [1, null, 7], { seriesId: "S3" }),
    ]);
    expect(flows).toEqual(
      new Map([
        ["S1", { month: "2026-09", quarter: 5, year: 15 }],
        ["S2", { month: "2026-10", quarter: 10, year: null }],
      ]),
    );
  });
});
