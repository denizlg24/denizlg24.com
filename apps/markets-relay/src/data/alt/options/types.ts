import { z } from "zod";
import type { OptionDay } from "./day";

/** Mirrors apps/stockwatcher/lib/alt/market/finviz-types.ts; there is no workspace link between them. */

export const ivSources = ["archive", "alphaquery", "cboe"] as const;
export type IvPoint = {
  date: string;
  /** Fractions: 0.24 is 24%. */
  iv: number;
  source: (typeof ivSources)[number];
};
export type IvHistory = { symbol: string; days: number; points: IvPoint[] };

export const ivSeriesSchema = z.array(
  z.object({ date: z.string(), iv: z.number() }),
);

/** One session: volatility by horizon, keyed by calendar days. */
export type TermDay = { date: string; iv: Record<string, number | null> };
export type SkewDay = {
  date: string;
  skew30: number;
  skew90: number | null;
};
export type OptionHistory = {
  symbol: string;
  source: "archive" | "alphaquery";
  term: TermDay[];
  /** AlphaQuery's measure: volatility at lower strikes less that at higher ones. */
  skew: SkewDay[];
  /** Whole-chain totals the relay has archived itself. */
  sessions: OptionDay[];
};
/** Volatilities and their changes are fractions. */
export type IvBoardRow = {
  symbol: string;
  date: string;
  spot: number;
  iv30: number;
  change1d: number | null;
  change5d: number | null;
  change21d: number | null;
  rank: number | null;
  percentile: number | null;
  observations: number;
  rv30: number | null;
  premiumOverRealised: number | null;
  /** 90-day less 30-day; negative when the near term is bid. */
  slope: number | null;
  skew30: number | null;
  putCallVolume: number | null;
  putCallOpenInterest: number | null;
  callPremium: number;
  putPremium: number;
  gamma: number;
};
export type IvBoard = { rows: IvBoardRow[] };

const nullable = z.number().nullable();

export const flowContractSchema = z.object({
  contract: z.string(),
  symbol: z.string(),
  side: z.enum(["call", "put"]),
  strike: z.number(),
  expiry: z.string(),
  daysToExpiry: z.number(),
  spot: z.number(),
  last: nullable,
  bid: nullable,
  ask: nullable,
  volume: z.number(),
  openInterest: z.number(),
  /** Volume over open interest; null without open interest. */
  ratio: nullable,
  /** Volume × last × 100, USD. */
  premium: z.number(),
  iv: nullable,
  lastTrade: z.string().nullable(),
});
export type FlowContract = z.infer<typeof flowContractSchema>;

export const flowSummarySchema = z.object({
  symbol: z.string(),
  spot: z.number(),
  callVolume: z.number(),
  putVolume: z.number(),
  callPremium: z.number(),
  putPremium: z.number(),
  atmIv: nullable,
});
export type FlowSummary = z.infer<typeof flowSummarySchema>;

export type OptionFlow = {
  contracts: FlowContract[];
  symbols: FlowSummary[];
  scanned: number;
};
