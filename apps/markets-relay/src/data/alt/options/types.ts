import { z } from "zod";

/** Mirrors apps/stockwatcher/lib/alt/market/finviz-types.ts; there is no workspace link between them. */

export const ivSources = ["archive", "alphaquery", "cboe"] as const;
export type IvPoint = {
  date: string;
  /** Fractions: 0.24 is 24%. */
  iv: number;
  source: (typeof ivSources)[number];
};
export type IvHistory = { symbol: string; days: number; points: IvPoint[] };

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
