import { z } from "zod";

/** Yahoo's (Morningstar's) letter buckets, best first. */
export const ratingBuckets = [
  "aaa",
  "aa",
  "a",
  "bbb",
  "bb",
  "b",
  "below_b",
] as const;
export type RatingBucket = (typeof ratingBuckets)[number];

const notchLadder = [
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
] as const;

/** Each bucket at its middle notch; below B at CCC. */
const bucketNotch: Record<RatingBucket, number> = {
  aaa: 0,
  aa: 2,
  a: 5,
  bbb: 8,
  bb: 11,
  b: 14,
  below_b: 17,
};

export const bucketLabel: Record<RatingBucket | "other", string> = {
  aaa: "AAA",
  aa: "AA",
  a: "A",
  bbb: "BBB",
  bb: "BB",
  b: "B",
  below_b: "Below B",
  other: "Not rated",
};

export type BondRating =
  | {
      kind: "fund";
      symbol: string;
      /** Value-weighted average across the rated holdings, to the notch. */
      average: string;
      /** Share of the rated holdings at BBB- or better, 0–1. */
      investmentGrade: number;
      /** Fractions of the fund, buckets plus "other" summing to about 1. */
      breakdown: Partial<Record<RatingBucket | "other", number>>;
      duration: number | null;
      maturity: number | null;
    }
  | {
      kind: "sovereign";
      symbol: string;
      average: string;
      issuer: string;
      agencies: { agency: string; rating: string }[];
      asOf: string;
    };

/**
 * The United States' long-term foreign-currency ratings: S&P since August
 * 2011, Fitch since August 2023, Moody's since May 2025. Treasury yield
 * indices and Treasury futures carry the issuer's rating.
 */
export const usTreasury = {
  issuer: "US Treasury",
  average: "AA+",
  agencies: [
    { agency: "S&P", rating: "AA+" },
    { agency: "Moody's", rating: "Aa1" },
    { agency: "Fitch", rating: "AA+" },
  ],
  asOf: "2025-05-16",
} as const;

export const sovereignRating = (symbol: string): BondRating => ({
  kind: "sovereign",
  symbol,
  ...usTreasury,
  agencies: [...usTreasury.agencies],
});

const raw = z.object({ raw: z.number().optional() }).partial().optional();
export const topHoldingsShape = z.object({
  quoteSummary: z.object({
    result: z
      .array(
        z.object({
          topHoldings: z
            .object({
              bondRatings: z.array(z.record(z.string(), raw)).optional(),
              bondHoldings: z
                .object({ duration: raw, maturity: raw })
                .partial()
                .optional(),
            })
            .optional(),
        }),
      )
      .nullish(),
  }),
});

/**
 * A bond fund's credit quality from Yahoo's `topHoldings`. `us_government`
 * is a sector share that overlaps the letter buckets (an EM sovereign fund
 * reports most of itself there), so it never counts as a rating. Returns
 * null for anything that holds no rated bonds.
 */
export function fundRating(
  symbol: string,
  summary: z.infer<typeof topHoldingsShape>,
): BondRating | null {
  const holdings = summary.quoteSummary.result?.[0]?.topHoldings;
  const shares = new Map<string, number>();
  for (const entry of holdings?.bondRatings ?? [])
    for (const [key, value] of Object.entries(entry))
      if (value?.raw != null && Number.isFinite(value.raw))
        shares.set(key, value.raw);
  let rated = 0;
  let notches = 0;
  let investment = 0;
  const breakdown: Partial<Record<RatingBucket | "other", number>> = {};
  for (const bucket of ratingBuckets) {
    const share = shares.get(bucket) ?? 0;
    if (share <= 0) continue;
    breakdown[bucket] = share;
    rated += share;
    notches += share * bucketNotch[bucket];
    if (bucketNotch[bucket] <= bucketNotch.bbb) investment += share;
  }
  if (rated <= 0) return null;
  const other = shares.get("other") ?? 0;
  if (other > 0) breakdown.other = other;
  const notch = Math.min(
    notchLadder.length - 1,
    Math.max(0, Math.round(notches / rated)),
  );
  return {
    kind: "fund",
    symbol,
    average: notchLadder[notch],
    investmentGrade: investment / rated,
    breakdown,
    duration: holdings?.bondHoldings?.duration?.raw ?? null,
    maturity: holdings?.bondHoldings?.maturity?.raw ?? null,
  };
}

/** Investment grade, crossover or high yield, for colouring a rating. */
export function gradeBand(rating: string) {
  const notch = notchLadder.indexOf(rating as (typeof notchLadder)[number]);
  if (notch < 0) return "unrated";
  if (notch <= 3) return "high";
  if (notch <= bucketNotch.bbb + 1) return "investment";
  return "speculative";
}

export function ratingTitle(rating: BondRating) {
  if (rating.kind === "sovereign")
    return `${rating.issuer}: ${rating.agencies
      .map((item) => `${item.agency} ${item.rating}`)
      .join(" · ")} (issuer rating as of ${rating.asOf})`;
  const parts = [...ratingBuckets, "other" as const].flatMap((bucket) => {
    const share = rating.breakdown[bucket];
    return share ? [`${bucketLabel[bucket]} ${(share * 100).toFixed(1)}%`] : [];
  });
  return `Average credit quality ${rating.average} · ${(
    rating.investmentGrade * 100
  ).toFixed(0)}% investment grade\n${parts.join(" · ")}${
    rating.duration != null
      ? `\nDuration ${rating.duration.toFixed(2)} yrs`
      : ""
  }`;
}
