import { z } from "zod";

/** Mirrors apps/stockwatcher/lib/universe.ts; there is no workspace link between them. */

const nullable = z.number().nullable();

export const stockRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  /** Of the price; absent on US rows, which are in USD. `GBp` is pence. */
  currency: z.string().optional(),
  /** USD for one unit of `currency`. Market caps are always in USD. */
  rate: z.number().optional(),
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

/** One fund, at the listing that trades the most. */
export type FundRow = Pick<
  StockRow,
  | "symbol"
  | "name"
  | "exchange"
  | "price"
  | "change"
  | "volume"
  | "averageVolume"
  | "dividendYield"
  | "high52"
  | "low52"
  | "average50"
  | "average200"
  | "performance"
> & {
  currency: string;
  rate: number;
  /** Yearly cost in percent, when Yahoo knows it. */
  expenseRatio: number | null;
  /** USD a day over three months, on every listing together. */
  turnover: number;
  /** Fund size in USD. In Europe that of the share class, from Xetra's last month. */
  assets: number | null;
  /** Morningstar's category, on US funds only. */
  category: string | null;
  /** The issuer. */
  family: string | null;
  income: "distributing" | "accumulating" | null;
  /** Has listed options; null outside the US. */
  optionable: boolean | null;
  /** The last year's payments over the year before, and the yearly pace over three; percent. */
  dividendGrowth: number | null;
  dividendGrowth3Y: number | null;
  /** Price change in percent, not annualised. */
  return3Y: number | null;
  return5Y: number | null;
  /** The month flows run to, 2026-07: the SEC publishes them months later. US funds only. */
  flowMonth: string | null;
  /** Net flows over three months and a year, in percent of net assets. */
  flow3M: number | null;
  flow1Y: number | null;
  /** First day it traded, YYYY-MM-DD. */
  listed: string | null;
  listings: { symbol: string; exchange: string; currency: string }[];
};
export type FundSnapshot = { rows: FundRow[]; minTurnover: number };
