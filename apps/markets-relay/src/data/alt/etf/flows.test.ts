import { describe, expect, test } from "bun:test";
import { dailyFlows, splitFactor } from "./flows";
import type { Observation } from "./types";

const flows = (observations: Observation[]) =>
  dailyFlows(observations).map(({ flow }) => flow);

describe("dailyFlows", () => {
  test("values the change in shares at the day's NAV", () => {
    // (1,050 - 1,000) x 102 and (1,020 - 1,050) x 99
    expect(
      flows([
        ["2026-03-02", 100, 1_000],
        ["2026-03-03", 102, 1_050],
        ["2026-03-04", 99, 1_020],
      ]),
    ).toEqual([null, 5_100, -2_970]);
  });

  test("shows zero when the share count does not move", () => {
    expect(
      flows([
        ["2026-03-02", 100, 1_000],
        ["2026-03-03", 104, 1_000],
      ]),
    ).toEqual([null, 0]);
  });

  test("carries the observation and its net assets", () => {
    expect(dailyFlows([["2026-03-02", 50, 2_000]])).toEqual([
      {
        date: "2026-03-02",
        nav: 50,
        sharesOutstanding: 2_000,
        netAssets: 100_000,
        flow: null,
      },
    ]);
  });

  test("returns nothing for no observations", () => {
    expect(dailyFlows([])).toEqual([]);
  });

  test("returns unsorted days oldest first with the same flows", () => {
    const days: Observation[] = [
      ["2026-01-30", 100, 1_000],
      ["2026-02-02", 101, 1_010],
      ["2026-02-03", 102, 1_030],
      ["2026-02-04", 103, 1_000],
    ];
    const [a, b, c, d] = days;
    if (!a || !b || !c || !d) throw new Error("four days expected");
    const shuffled = dailyFlows([c, a, d, b]);
    expect(shuffled.map(({ date }) => date)).toEqual([
      "2026-01-30",
      "2026-02-02",
      "2026-02-03",
      "2026-02-04",
    ]);
    expect(shuffled).toEqual(dailyFlows(days));
  });

  test("shows no flow on a 2-for-1 split", () => {
    expect(
      flows([
        ["2026-03-02", 200, 1_000_000],
        ["2026-03-03", 100, 2_000_000],
      ])[1],
    ).toBeCloseTo(0, 6);
  });

  test("shows no flow on a 2-for-1 split when the market also moves", () => {
    expect(
      flows([
        ["2026-03-02", 200, 1_000_000],
        ["2026-03-03", 101.5, 2_000_000],
      ])[1],
    ).toBeCloseTo(0, 6);
  });

  test("shows no flow on a 1-for-2 reverse split", () => {
    expect(
      flows([
        ["2026-03-02", 10, 2_000_000],
        ["2026-03-03", 20, 1_000_000],
      ])[1],
    ).toBeCloseTo(0, 6);
  });

  test("shows only the creation on a 3-for-1 split day", () => {
    // 1,000,000 shares become 3,000,000; the other 30,000 are created at 100.
    expect(
      flows([
        ["2026-03-02", 300, 1_000_000],
        ["2026-03-03", 100, 3_030_000],
      ])[1],
    ).toBeCloseTo(3_000_000, 4);
  });

  test("resumes ordinary flows the day after a split", () => {
    expect(
      flows([
        ["2026-03-02", 200, 1_000],
        ["2026-03-03", 100, 2_000],
        ["2026-03-04", 100, 2_010],
      ])[2],
    ).toBeCloseTo(1_000, 6);
  });

  test("keeps a 10% creation as an inflow", () => {
    expect(
      flows([
        ["2026-03-02", 100, 1_000_000],
        ["2026-03-03", 100, 1_100_000],
      ])[1],
    ).toBeCloseTo(10_000_000, 4);
  });

  test("keeps a 10% creation on a day the NAV falls as much", () => {
    // 100,000 x 91; a 1.1 share ratio beside a 1 / 1.1 NAV ratio is no split.
    expect(
      flows([
        ["2026-03-02", 100, 1_000_000],
        ["2026-03-03", 91, 1_100_000],
      ])[1],
    ).toBeCloseTo(9_100_000, 4);
  });

  test("keeps a doubling of the shares at a flat NAV as an inflow", () => {
    expect(
      flows([
        ["2026-03-02", 25, 1_000],
        ["2026-03-03", 25, 2_000],
      ])[1],
    ).toBeCloseTo(25_000, 6);
  });
});

describe("splitFactor", () => {
  test("is 1 without a split", () => {
    expect(splitFactor(["a", 100, 1_000], ["b", 101, 1_000])).toBe(1);
    expect(splitFactor(["a", 100, 1_000], ["b", 100, 1_100])).toBe(1);
  });

  test("is the ratio the split moves the share count by", () => {
    expect(splitFactor(["a", 200, 1_000], ["b", 100, 2_000])).toBe(2);
    expect(splitFactor(["a", 300, 1_000], ["b", 100, 3_030])).toBe(3);
    expect(splitFactor(["a", 10, 2_000], ["b", 20, 1_000])).toBe(0.5);
  });
});
