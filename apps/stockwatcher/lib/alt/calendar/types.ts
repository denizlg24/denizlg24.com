import { z } from "zod";

/** Mirrors apps/markets-relay/src/data/alt/calendar/types.ts; there is no workspace link between them. */

const number = z.number().nullable();
export const reportSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  date: z.string(),
  time: z.enum(["before", "after", "unknown"]),
  /** The day is Finviz's estimate, not the company's announcement. */
  estimated: z.boolean(),
  industry: z.string().nullable(),
  /** USD. */
  marketCap: number,
  epsForecast: number,
  epsActual: number,
  /** Percent of the forecast. */
  epsSurprise: number,
  /** USD. */
  salesForecast: number,
  salesActual: number,
  salesSurprise: number,
  /** The stock's move in the session that followed, percent. */
  reaction: number,
});
export type Report = z.infer<typeof reportSchema>;
export const reportsSchema = z.object({
  reports: z.array(reportSchema),
  /** Every report Finviz counts per day, listed here or not. */
  totals: z.record(z.string(), z.number()),
});
export type Reports = z.infer<typeof reportsSchema>;

export const releaseSchema = z.object({
  id: z.number(),
  event: z.string(),
  category: z.string().nullable(),
  /** New York time without a zone. */
  date: z.string(),
  allDay: z.boolean(),
  period: z.string().nullable(),
  actual: z.string().nullable(),
  forecast: z.string().nullable(),
  previous: z.string().nullable(),
  /** 1 to 3. */
  importance: z.number(),
  /** Whether a higher figure is good for the economy; null when neither. */
  higherIsBetter: z.boolean().nullable(),
});
export type Release = z.infer<typeof releaseSchema>;
export const releasesSchema = z.object({ releases: z.array(releaseSchema) });

export const dividendSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  date: z.string(),
  /** USD a share. */
  amount: number,
  special: number,
  yield: number,
  /** USD: market cap, or a fund's assets. */
  size: number,
});
export type Dividend = z.infer<typeof dividendSchema>;
export const dividendsSchema = z.object({
  dividends: z.array(dividendSchema),
  totals: z.record(z.string(), z.number()),
});
export type Releases = z.infer<typeof releasesSchema>;
export type Dividends = z.infer<typeof dividendsSchema>;
