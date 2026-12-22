import { describe, expect, test } from "bun:test";
import { LARGE_CAP, syntheticRating } from "./synthetic";

const LARGE = 50e9;
const SMALL = 1e9;
const INTEREST = 100e6;
const PERIOD = "2025-12-31";

const at = (coverage: number, marketCap: number) => {
  const found = syntheticRating(
    coverage * INTEREST,
    INTEREST,
    marketCap,
    PERIOD,
  );
  if (!found) throw new Error(`no rating at coverage ${coverage}`);
  return found;
};

const letters = [
  "AAA",
  "AA",
  "A+",
  "A",
  "A-",
  "BBB",
  "BB+",
  "BB",
  "B+",
  "B",
  "B-",
  "CCC",
  "CC",
  "C",
  "D",
];
const rank = (letter: string) => {
  const index = letters.indexOf(letter);
  if (index < 0) throw new Error(`${letter} is not in Damodaran's table`);
  return index;
};
const coverages = Array.from({ length: 300 }, (_, i) => (i + 1) * 0.05);

describe("syntheticRating", () => {
  test("reports EBIT over interest expense as the coverage", () => {
    expect(syntheticRating(900e6, 200e6, LARGE, PERIOD)).toMatchObject({
      interestCoverage: 4.5,
      period: PERIOD,
      table: "large",
    });
  });

  test("rates a large company above 8.5 times AAA", () => {
    expect(at(8.6, LARGE).rating).toBe("AAA");
    expect(at(40, LARGE).rating).toBe("AAA");
    expect(at(8.4, LARGE).rating).not.toBe("AAA");
  });

  test.each([
    [2, "BB"],
    [2.1, "BB"],
    [2.249, "BB"],
    [2.25, "BB+"],
    [2.4, "BB+"],
    [2.499, "BB+"],
    [2.5, "BBB"],
    [2.75, "BBB"],
    [2.999, "BBB"],
    [3, "A-"],
    [3.5, "A-"],
    [4.249, "A-"],
    [4.25, "A"],
    [8.499, "AA"],
    [8.5, "AAA"],
  ])("rates a large company covering %s times %s", (coverage, letter) => {
    expect(at(coverage, LARGE).rating).toBe(letter);
  });

  test("starts a letter at its lower bound, not above it", () => {
    expect(at(1.999, LARGE).rating).not.toBe("BB");
  });

  test("uses the large table from a market cap of 5 billion", () => {
    expect(LARGE_CAP).toBe(5e9);
    expect(at(5, 5e9).table).toBe("large");
    expect(at(5, 5e9 - 1).table).toBe("small");
  });

  test("asks more coverage of a smaller company for the same letter", () => {
    expect(at(9, SMALL).rating).not.toBe("AAA");
    for (const coverage of coverages)
      expect(rank(at(coverage, SMALL).rating)).toBeGreaterThanOrEqual(
        rank(at(coverage, LARGE).rating),
      );
  });

  test.each([
    ["large", LARGE],
    ["small", SMALL],
  ])(
    "never gives a %s company a worse letter for better coverage",
    (_, cap) => {
      const ranks = coverages.map((coverage) => rank(at(coverage, cap).rating));
      expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
    },
  );

  test.each([
    ["large", LARGE],
    ["small", SMALL],
  ])("never lowers a %s company's spread as the letter worsens", (_, cap) => {
    const spreads = coverages.map((coverage) => at(coverage, cap).spread);
    expect(spreads).toEqual([...spreads].sort((a, b) => b - a));
    expect(Math.min(...spreads)).toBeGreaterThan(0);
  });

  test("gives no rating without interest expense", () => {
    expect(syntheticRating(1e9, 0, LARGE, PERIOD)).toBeNull();
    expect(syntheticRating(1e9, 0, SMALL, PERIOD)).toBeNull();
  });

  test("gives no rating, not a D, in a year without operating profit", () => {
    for (const cap of [LARGE, SMALL]) {
      expect(syntheticRating(0, INTEREST, cap, PERIOD)).toBeNull();
      expect(syntheticRating(-1, INTEREST, cap, PERIOD)).toBeNull();
      expect(syntheticRating(-5e9, INTEREST, cap, PERIOD)).toBeNull();
    }
  });
});
