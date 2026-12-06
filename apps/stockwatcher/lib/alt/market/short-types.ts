/** Wire types for short interest, borrow and settlement-fail data. Safe for client code. */
import type { OffExchangeSeries } from "./types";

export type ShortInterestPoint = {
  settlementDate: string;
  shortInterest: number;
  previous: number | null;
  changePercent: number | null;
  averageDailyVolume: number | null;
  daysToCover: number | null;
};

export type BorrowRate = {
  symbol: string;
  name: string;
  /** Annualised percent IBKR charges to borrow the shares. */
  feeRate: number;
  /** Annualised percent IBKR pays on the short sale proceeds; negative when the fee exceeds the benchmark. */
  rebateRate: number;
  /** Shares IBKR can lend now; `availableMore` marks the file's ">10000000". */
  available: number;
  availableMore: boolean;
};

export type BorrowPoint = { date: string; feeRate: number; available: number };

export type FailPoint = {
  date: string;
  quantity: number;
  price: number | null;
  value: number | null;
};

export type ShortTicker = {
  symbol: string;
  name: string | null;
  market: string | null;
  interest: ShortInterestPoint[];
  latest: ShortInterestPoint | null;
  price: number | null;
  currency: string | null;
  floatShares: number | null;
  sharesOutstanding: number | null;
  /** FINRA short interest over the float, as a fraction. */
  percentOfFloat: number | null;
  /** Short interest valued at the last price. */
  shortValue: number | null;
  borrow: BorrowRate | null;
  borrowAsOf: string | null;
  borrowHistory: BorrowPoint[];
  /** What shorts together pay to borrow at today's IBKR fee, per year and per day. */
  borrowCost: { annual: number; daily: number } | null;
  shortVolume: OffExchangeSeries | null;
  fails: FailPoint[];
  /** On Nasdaq's Reg SHO threshold list for its latest published day; null when the list did not load or the stock is not Nasdaq-listed. */
  threshold: boolean | null;
  thresholdDate: string | null;
  /** Sections that did not load, by name. */
  missing: string[];
};

export const shortSorts = [
  "daysToCover",
  "shortInterest",
  "rising",
  "falling",
  "borrowFee",
] as const;
export type ShortSort = (typeof shortSorts)[number];

export type ShortRow = {
  symbol: string;
  name: string;
  market: string;
  shortInterest: number;
  changePercent: number | null;
  averageDailyVolume: number | null;
  daysToCover: number | null;
  feeRate: number | null;
  available: number | null;
  availableMore: boolean;
};

export type ShortTop = {
  settlementDate: string;
  borrowAsOf: string | null;
  sort: ShortSort;
  minVolume: number;
  rows: ShortRow[];
};

export type FailRow = {
  symbol: string;
  description: string;
  date: string;
  quantity: number;
  price: number | null;
  value: number | null;
};

export type FailsTop = { file: string; rows: FailRow[] };
