import { z } from "zod";
import type { StockFundamentals, StockRow } from "./universe";

/**
 * Trailing-twelve-month figures computed by the relay from SEC filings
 * (apps/markets-relay/src/data/alt/fundamentals/metrics.ts; there is no
 * workspace link between them). Ratios are percent, except the ones named
 * `debtToEquity`, `currentRatio` and `interestCoverage`, which are times.
 */
const figure = z.number().nullable();
export const metricsSchema = z.object({
  currency: z.string().nullable(),
  asOf: z.string(),
  basis: z.enum(["TTM", "FY"]),
  revenue: figure,
  revenueGrowth: figure,
  revenueGrowthQuarter: figure,
  revenueCagr3y: figure,
  epsGrowth: figure,
  grossMargin: figure,
  operatingMargin: figure,
  operatingMarginChange: figure,
  netMargin: figure,
  fcf: figure,
  fcfMargin: figure,
  netIncome: figure,
  returnOnEquity: figure,
  returnOnAssets: figure,
  returnOnCapital: figure,
  researchToRevenue: figure,
  stockCompToRevenue: figure,
  netDebt: figure,
  debtToEquity: figure,
  currentRatio: figure,
  interestCoverage: figure,
  shareCountChange: figure,
  shareholderReturns: figure,
});
export type Metrics = z.infer<typeof metricsSchema>;
export const metricsSnapshotSchema = z.object({
  metrics: z.record(z.string(), metricsSchema),
});
export type MetricsSnapshot = z.infer<typeof metricsSnapshotSchema>;

/** The ratios a screen can use, with the two that need a market cap. */
export function screenFundamentals(
  metrics: Metrics | undefined,
  { marketCap }: Pick<StockRow, "marketCap">,
): StockFundamentals {
  // Market caps are in dollars, so a filer in another currency has no yield here.
  const dollars = metrics?.currency === "USD" && marketCap ? metrics : null;
  return {
    revenueGrowth: metrics?.revenueGrowth ?? null,
    revenueCagr3y: metrics?.revenueCagr3y ?? null,
    epsGrowth: metrics?.epsGrowth ?? null,
    grossMargin: metrics?.grossMargin ?? null,
    operatingMargin: metrics?.operatingMargin ?? null,
    netMargin: metrics?.netMargin ?? null,
    fcfMargin: metrics?.fcfMargin ?? null,
    returnOnEquity: metrics?.returnOnEquity ?? null,
    returnOnCapital: metrics?.returnOnCapital ?? null,
    debtToEquity: metrics?.debtToEquity ?? null,
    currentRatio: metrics?.currentRatio ?? null,
    shareCountChange: metrics?.shareCountChange ?? null,
    fcfYield:
      dollars?.fcf != null && marketCap
        ? (dollars.fcf / marketCap) * 100
        : null,
    priceToSales:
      dollars?.revenue && dollars.revenue > 0 && marketCap
        ? marketCap / dollars.revenue
        : null,
  };
}
