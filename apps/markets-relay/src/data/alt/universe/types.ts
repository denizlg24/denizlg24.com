import { z } from "zod";

/** Mirrors apps/stockwatcher/lib/universe.ts; there is no workspace link between them. */

const nullable = z.number().nullable();

export const stockRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  price: nullable,
  /** Previous close to last, percent. */
  change: nullable,
  volume: nullable,
  averageVolume: nullable,
  averageVolume10d: nullable,
  marketCap: nullable,
  trailingPE: nullable,
  forwardPE: nullable,
  priceToBook: nullable,
  /** Percent: 1.2 is 1.2%. */
  dividendYield: nullable,
  high52: nullable,
  low52: nullable,
  average50: nullable,
  average200: nullable,
  earnings: z.string().nullable(),
  performance: z.object({
    "1W": nullable,
    "1M": nullable,
    "3M": nullable,
    "6M": nullable,
    YTD: nullable,
    "1Y": nullable,
  }),
});
export type StockRow = z.infer<typeof stockRowSchema>;
export type UniverseSnapshot = { rows: StockRow[]; minMarketCap: number };
