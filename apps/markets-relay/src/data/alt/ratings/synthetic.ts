import type { SyntheticRating } from "./types";

/**
 * Aswath Damodaran's interest-coverage to synthetic rating tables, data as of
 * January 2026 (pages.stern.nyu.edu/~adamodar/pc/ratings.xlsx). Each step is
 * [coverage from, letter, default spread in percent].
 */
export const TABLE_DATE = "2026-01";

type Step = [number, string, number];
const spreads: [string, number][] = [
  ["AAA", 0.4],
  ["AA", 0.55],
  ["A+", 0.7],
  ["A", 0.78],
  ["A-", 0.89],
  ["BBB", 1.11],
  ["BB+", 1.38],
  ["BB", 1.84],
  ["B+", 2.75],
  ["B", 3.21],
  ["B-", 5.09],
  ["CCC", 8.85],
  ["CC", 12.61],
  ["C", 16],
  ["D", 19],
];
const steps = (thresholds: number[]): Step[] =>
  spreads.map(([rating, spread], index) => [
    thresholds[index] ?? Number.NEGATIVE_INFINITY,
    rating,
    spread,
  ]);

const tables = {
  large: steps([
    8.5, 6.5, 5.5, 4.25, 3, 2.5, 2.25, 2, 1.75, 1.5, 1.25, 0.8, 0.65, 0.2,
  ]),
  small: steps([
    12.5, 9.5, 7.5, 6, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1.25, 0.8, 0.5,
  ]),
};

export const LARGE_CAP = 5e9;

/**
 * Null without interest to cover, or in a year with an operating loss: the
 * table would call that D, which one bad year does not support.
 */
export function syntheticRating(
  ebit: number,
  interestExpense: number,
  marketCap: number,
  period: string,
): SyntheticRating | null {
  if (!interestExpense || ebit <= 0) return null;
  const table = marketCap >= LARGE_CAP ? "large" : "small";
  const coverage = ebit / Math.abs(interestExpense);
  const [, rating, spread] =
    tables[table].find(([above]) => coverage >= above) ?? tables[table].at(-1)!;
  return { rating, interestCoverage: coverage, spread, period, table };
}
