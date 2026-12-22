import { describe, expect, test } from "bun:test";
import type {
  AgencyRating,
  DebtRatings,
  SyntheticRating,
} from "./alt/market/finviz-types";
import {
  hasIssuer,
  investmentNotches,
  ratingGrade,
  ratingGroups,
  ratingNotch,
  ratingNotches,
  ratingSummarySchema,
  summarizeRating,
} from "./debt-ratings";

/** Best first: the S&P/Fitch letter and Moody's equivalent. */
const scale: [string, string][] = [
  ["AAA", "Aaa"],
  ["AA+", "Aa1"],
  ["AA", "Aa2"],
  ["AA-", "Aa3"],
  ["A+", "A1"],
  ["A", "A2"],
  ["A-", "A3"],
  ["BBB+", "Baa1"],
  ["BBB", "Baa2"],
  ["BBB-", "Baa3"],
  ["BB+", "Ba1"],
  ["BB", "Ba2"],
  ["BB-", "Ba3"],
  ["B+", "B1"],
  ["B", "B2"],
  ["B-", "B3"],
  ["CCC+", "Caa1"],
  ["CCC", "Caa2"],
  ["CCC-", "Caa3"],
  ["CC", "Ca"],
];

const stated = (
  agency: AgencyRating["agency"],
  rating: string,
  date: string,
  outlook: string | null = null,
): AgencyRating => ({
  agency,
  rating,
  outlook,
  date,
  quote: `${agency} ${rating}`,
  form: "10-K",
  url: "https://example.com/filing",
});

const synthetic: SyntheticRating = {
  rating: "AA",
  interestCoverage: 9.4,
  spread: 0.7,
  period: "2025-12-31",
  table: "large",
};

const issuer = (
  latest: AgencyRating[],
  estimate: SyntheticRating | null = null,
): DebtRatings => ({
  symbol: "ACME",
  latest,
  history: latest,
  synthetic: estimate,
  syntheticNote: null,
  debt: {
    total: null,
    net: null,
    toEbitda: null,
    toEquity: null,
    currency: null,
  },
});

describe("the shared rating scale", () => {
  test("Moody's letters sit where their S&P equivalents do", () => {
    for (const [sp, moodys] of scale) {
      expect(ratingNotch(sp)).not.toBeNull();
      expect([moodys, ratingNotch(moodys)]).toEqual([moodys, ratingNotch(sp)]);
    }
  });

  test("each step down the scale is exactly one notch, from 0 at the top", () => {
    expect(scale.map(([sp]) => ratingNotch(sp))).toEqual(
      scale.map((_, i) => i),
    );
    expect(ratingNotch("C")).toBe(scale.length);
    expect(ratingNotch("D")).toBe(scale.length + 1);
  });

  test("the letter groups cover every notch", () => {
    expect(ratingGroups.reduce((total, g) => total + g.span, 0)).toBe(
      ratingNotches,
    );
    expect(ratingNotch("D")).toBe(ratingNotches - 1);
  });

  test("BBB-/Baa3 is the last investment grade, BB+/Ba1 the first below it", () => {
    scale.forEach((letters, i) => {
      for (const letter of letters)
        expect([letter, ratingGrade(letter) === "Investment grade"]).toEqual([
          letter,
          i <= 9,
        ]);
    });
    expect(ratingGrade("BB+")).toBe("Speculative grade");
    expect(ratingGrade("Ba1")).toBe("Speculative grade");
    expect(ratingGrade("B-")).toBe("Speculative grade");
    expect(ratingNotch("BBB-")).toBe(investmentNotches - 1);
    expect(ratingNotch("BB+")).toBe(investmentNotches);
  });

  test("D is a default", () => {
    expect(ratingGrade("D")).toBe("Default");
  });

  test("letters no agency uses have no notch and no grade", () => {
    const unknown = [
      "",
      " ",
      "NR",
      "WR",
      "N/A",
      "XYZ",
      "AAA+",
      "AAAA",
      "Aaa1",
      "Baa4",
      "Baa0",
      "BBB1",
      "Aa+",
      "E",
      "stable",
      "constructor",
      "toString",
      "__proto__",
    ];
    for (const letter of unknown) {
      expect([letter, ratingNotch(letter)]).toEqual([letter, null]);
      expect([letter, ratingGrade(letter)]).toEqual([letter, null]);
    }
  });

  test("short-term ratings are not read as long-term ones", () => {
    for (const letter of ["A-1", "A-1+", "A-2", "P-1", "P-2", "F1", "F1+"])
      expect([letter, ratingNotch(letter)]).toEqual([letter, null]);
  });
});

describe("one rating for an issuer", () => {
  test("the most recently stated agency rating wins when they disagree", () => {
    const summary = summarizeRating(
      issuer([
        stated("Moody's", "Ba1", "2026-02-20", "negative"),
        stated("S&P", "BBB", "2025-08-01", "stable"),
        stated("Fitch", "BBB+", "2024-02-20"),
      ]),
    );
    expect(summary).toEqual({
      kind: "agency",
      agency: "Moody's",
      rating: "Ba1",
      outlook: "negative",
      date: "2026-02-20",
      grade: "Speculative grade",
      interestCoverage: null,
    });
  });

  test("S&P wins when several were stated on the same day", () => {
    const summary = summarizeRating(
      issuer([
        stated("Fitch", "A", "2026-02-20"),
        stated("Moody's", "A1", "2026-02-20"),
        stated("S&P", "A-", "2026-02-20"),
      ]),
    );
    expect(summary?.agency).toBe("S&P");
    expect(summary?.rating).toBe("A-");
    expect(summary?.grade).toBe("Investment grade");
  });

  test("an older S&P rating does not beat a newer one from another agency", () => {
    const summary = summarizeRating(
      issuer([
        stated("Fitch", "A", "2026-02-20"),
        stated("S&P", "BB", "2026-02-19"),
      ]),
    );
    expect(summary?.agency).toBe("Fitch");
  });

  test("an agency rating is preferred to a better estimate", () => {
    const summary = summarizeRating(
      issuer([stated("S&P", "BB", "2023-02-20")], synthetic),
    );
    expect(summary?.kind).toBe("agency");
    expect(summary?.rating).toBe("BB");
  });

  test("an estimate is marked as one and names no agency", () => {
    const summary = summarizeRating(issuer([], synthetic));
    expect(summary?.kind).toBe("estimate");
    expect(summary?.agency).toBeNull();
    expect(summary?.outlook).toBeNull();
    expect(summary?.rating).toBe("AA");
    expect(summary?.grade).toBe("Investment grade");
    expect(summary?.interestCoverage).toBe(9.4);
  });

  test("neither an agency nor an estimate gives nothing", () => {
    expect(summarizeRating(issuer([]))).toBeNull();
  });

  test("summaries satisfy their wire schema", () => {
    for (const ratings of [
      issuer([stated("Moody's", "Baa3", "2026-02-20")]),
      issuer([], synthetic),
    ]) {
      const summary = summarizeRating(ratings);
      expect(ratingSummarySchema.parse(summary)).toEqual(
        ratingSummarySchema.parse(JSON.parse(JSON.stringify(summary))),
      );
    }
  });
});

describe("symbols with an issuer", () => {
  test("companies have one, share classes and foreign listings included", () => {
    for (const symbol of ["AAPL", "BRK-B", "0700.HK", "VOD.L"])
      expect([symbol, hasIssuer(symbol)]).toEqual([symbol, true]);
  });

  test("indices, currencies, futures and crypto do not", () => {
    for (const symbol of ["^GSPC", "EURUSD=X", "ES=F", "BTC-USD", "ETH-EUR"])
      expect([symbol, hasIssuer(symbol)]).toEqual([symbol, false]);
  });
});
