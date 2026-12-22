import { z } from "zod";
import type { AgencyRating, DebtRatings } from "./alt/market/finviz-types";

/** S&P and Fitch letters, best first; Moody's are matched by position. */
const letters = [
  "AAA",
  "AA+",
  "AA",
  "AA-",
  "A+",
  "A",
  "A-",
  "BBB+",
  "BBB",
  "BBB-",
  "BB+",
  "BB",
  "BB-",
  "B+",
  "B",
  "B-",
  "CCC+",
  "CCC",
  "CCC-",
  "CC",
  "C",
  "D",
];
const moodys = [
  "Aaa",
  "Aa1",
  "Aa2",
  "Aa3",
  "A1",
  "A2",
  "A3",
  "Baa1",
  "Baa2",
  "Baa3",
  "Ba1",
  "Ba2",
  "Ba3",
  "B1",
  "B2",
  "B3",
  "Caa1",
  "Caa2",
  "Caa3",
  "Ca",
  "C",
];
const defaulted = ["SD", "RD", "DD", "DDD"];

export const ratingNotches = letters.length;
/** The scale's letter groups with the notches each spans, best first. */
export const ratingGroups = [
  { label: "AAA", span: 1 },
  { label: "AA", span: 3 },
  { label: "A", span: 3 },
  { label: "BBB", span: 3 },
  { label: "BB", span: 3 },
  { label: "B", span: 3 },
  { label: "CCC", span: 3 },
  { label: "CC–D", span: 3 },
] as const;
/** Notches from the top that are investment grade (AAA to BBB-). */
export const investmentNotches = 10;

/**
 * Position on the shared scale, 0 for AAA/Aaa; null for a letter no agency
 * uses. "C" is Moody's lowest and S&P's second lowest: both sit at C.
 */
export function ratingNotch(rating: string): number | null {
  const text = rating.trim().replace(/^\(P\)\s*/i, "");
  const index = moodys.indexOf(text);
  if (index >= 0 && text !== "C") return index;
  if (defaulted.includes(text)) return letters.length - 1;
  const notch = letters.indexOf(text);
  return notch < 0 ? null : notch;
}

export type RatingGrade = "Investment grade" | "Speculative grade" | "Default";
export function ratingGrade(rating: string): RatingGrade | null {
  const notch = ratingNotch(rating);
  if (notch == null) return null;
  if (notch === letters.length - 1) return "Default";
  return notch < investmentNotches ? "Investment grade" : "Speculative grade";
}

/** What a badge or a table cell shows for one issuer. */
export const ratingSummarySchema = z.object({
  /** An agency's letter from a filing, or the interest-coverage estimate. */
  kind: z.enum(["agency", "estimate"]),
  rating: z.string(),
  agency: z.string().nullable(),
  outlook: z.string().nullable(),
  /** Filing date for an agency rating; the financial period for an estimate. */
  date: z.string(),
  grade: z
    .enum(["Investment grade", "Speculative grade", "Default"])
    .nullable(),
  interestCoverage: z.number().nullable(),
});
export type RatingSummary = z.infer<typeof ratingSummarySchema>;

const preference: AgencyRating["agency"][] = ["S&P", "Moody's", "Fitch"];

/** The most recently stated agency rating (S&P first on a tie), else the estimate. */
export function summarizeRating(ratings: DebtRatings): RatingSummary | null {
  const latest = ratings.latest.toSorted(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      preference.indexOf(a.agency) - preference.indexOf(b.agency),
  )[0];
  if (latest)
    return {
      kind: "agency",
      rating: latest.rating,
      agency: latest.agency,
      outlook: latest.outlook,
      date: latest.date,
      grade: ratingGrade(latest.rating),
      interestCoverage: null,
    };
  if (ratings.synthetic)
    return {
      kind: "estimate",
      rating: ratings.synthetic.rating,
      agency: null,
      outlook: null,
      date: ratings.synthetic.period,
      grade: ratingGrade(ratings.synthetic.rating),
      interestCoverage: ratings.synthetic.interestCoverage,
    };
  return null;
}

export const ratingsResponseSchema = z.object({
  ratings: z.record(z.string(), ratingSummarySchema.nullable()),
  /** Still being read from filings; ask again shortly. */
  pending: z.array(z.string()),
});
export type RatingsResponse = z.infer<typeof ratingsResponseSchema>;
export const MAX_RATING_SYMBOLS = 60;
/** Indices, currencies, futures and crypto have no issuer. */
export const hasIssuer = (symbol: string) =>
  !/^\^|=|-(USD|USDT|EUR|GBP|BTC)$/.test(symbol);
