import { z } from "zod";

/** Mirrors apps/stockwatcher/lib/alt/market/finviz-types.ts; there is no workspace link between them. */

export const agencies = ["Moody's", "S&P", "Fitch"] as const;
export type Agency = (typeof agencies)[number];

export const agencyRatingSchema = z.object({
  agency: z.enum(agencies),
  rating: z.string(),
  outlook: z.string().nullable(),
  date: z.string(),
  quote: z.string(),
  form: z.string(),
  url: z.string(),
});
export type AgencyRating = z.infer<typeof agencyRatingSchema>;

export const syntheticSchema = z.object({
  rating: z.string(),
  interestCoverage: z.number(),
  spread: z.number(),
  period: z.string(),
  table: z.enum(["large", "small"]),
});
export type SyntheticRating = z.infer<typeof syntheticSchema>;

const nullable = z.number().nullable();

export const debtRatingsSchema = z.object({
  symbol: z.string(),
  latest: z.array(agencyRatingSchema),
  history: z.array(agencyRatingSchema),
  synthetic: syntheticSchema.nullable(),
  syntheticNote: z.string().nullable(),
  debt: z.object({
    total: nullable,
    net: nullable,
    toEbitda: nullable,
    toEquity: nullable,
    currency: z.string().nullable(),
  }),
});
export type DebtRatings = z.infer<typeof debtRatingsSchema>;
