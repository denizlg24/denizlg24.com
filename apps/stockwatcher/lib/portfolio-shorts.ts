import type { ShortTicker } from "./alt/market/short-types";

/** Short-selling figures for a holding, from the relay's `shorts.ticker`. Safe for client code. */

export type ShortFigures = {
  settlementDate: string | null;
  sharesShort: number | null;
  changePercent: number | null;
  daysToCover: number | null;
  /** A fraction of the float. */
  percentOfFloat: number | null;
  /** Annualised percent. */
  feeRate: number | null;
  rebateRate: number | null;
  available: number | null;
  availableMore: boolean;
  borrowAsOf: string | null;
  /** Fails to deliver in the reported window, at their prices; null when none are listed. */
  failsValue: number | null;
  threshold: boolean | null;
  thresholdDate: string | null;
};

/** FINRA and IBKR figures cover US listings only: no suffixed, index, FX or crypto symbols. */
export const hasShortData = (symbol: string) =>
  /^[A-Z]{1,5}(-[A-Z]{1,2})?$/.test(symbol) &&
  !/-(USD|EUR|GBP|USDT)$/.test(symbol);

export function shortFigures(data: ShortTicker): ShortFigures {
  const failsValue = data.fails.reduce((sum, row) => sum + (row.value ?? 0), 0);
  return {
    settlementDate: data.latest?.settlementDate ?? null,
    sharesShort: data.latest?.shortInterest ?? null,
    changePercent: data.latest?.changePercent ?? null,
    daysToCover: data.latest?.daysToCover ?? null,
    percentOfFloat: data.percentOfFloat,
    feeRate: data.borrow?.feeRate ?? null,
    rebateRate: data.borrow?.rebateRate ?? null,
    available: data.borrow?.available ?? null,
    availableMore: data.borrow?.availableMore ?? false,
    borrowAsOf: data.borrowAsOf,
    failsValue: failsValue || null,
    threshold: data.threshold,
    thresholdDate: data.thresholdDate,
  };
}

/**
 * Estimated cost of borrowing a held short for one day: its market value at
 * the annual fee over a 360-day year. A broker charges on collateral marked
 * each day (often 102% of value), so the bill differs.
 */
export const borrowPerDay = (
  marketValue: number | null,
  feeRate: number | null,
) =>
  marketValue == null || feeRate == null
    ? null
    : (Math.abs(marketValue) * (feeRate / 100)) / 360;
