import { z } from "zod";

/** Mirrors apps/stockwatcher/lib/alt/market/finviz-types.ts; there is no workspace link between them. */

export type EtfFlowDay = {
  date: string;
  nav: number;
  sharesOutstanding: number;
  netAssets: number;
  /** Change in shares outstanding × NAV: creations less redemptions, USD. */
  flow: number | null;
};
export type EtfFlowMonth = {
  month: string;
  /** Gross sales and redemptions as the fund reported them, USD. */
  inflow: number | null;
  outflow: number | null;
  reinvested: number | null;
  net: number | null;
};
export type EtfFlows = {
  symbol: string;
  fund: string;
  issuer: string | null;
  currency: string;
  /** Empty when the issuer publishes no daily share count. */
  daily: EtfFlowDay[];
  monthly: EtfFlowMonth[];
  netAssets: number | null;
  /** Which source each part came from. */
  dailySource: string | null;
  monthlySource: string | null;
};

/** One published day: [date, NAV, shares outstanding]. */
export const observationSchema = z.tuple([z.string(), z.number(), z.number()]);
export type Observation = z.infer<typeof observationSchema>;
