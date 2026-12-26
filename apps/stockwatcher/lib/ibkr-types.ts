/** Mirrors the relay's `src/data/alt/handlers/ibkr.ts` (datasets `ibkr.*`). */
export type IbkrQuote = {
  key: string;
  /** Why there is no quote, when there is none. */
  error: string | null;
  name?: string;
  venue?: string;
  currency?: string | null;
  conId?: number;
  bid?: number | null;
  ask?: number | null;
  bidSize?: number | null;
  askSize?: number | null;
  last?: number | null;
  lastSize?: number | null;
  previousClose?: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  volume?: number | null;
  /** When it last changed, in milliseconds. */
  at?: number | null;
  live?: boolean;
  /** Options only, and only while they are quoted. */
  greeks?: {
    /** A fraction: 0.45 is 45%. */
    iv: number | null;
    delta: number | null;
    gamma: number | null;
    vega: number | null;
    theta: number | null;
    price: number | null;
    underlying: number | null;
  } | null;
};
export type IbkrQuotes = { quotes: IbkrQuote[] };
export type IbkrListing = {
  ticker: string;
  /** London shares say GBP but are quoted in pence. */
  currency: string;
  venues: IbkrQuote[];
};
type Level = { price: number; size: number };
export type IbkrBook = {
  ticker: string;
  venue: string;
  currency: string;
  /** Best first. */
  bids: Level[];
  asks: Level[];
};
export type IbkrBond = {
  conId: number;
  name: string;
  /** Percent. */
  coupon: number;
  maturity: string;
  isin: string | null;
  tenor?: number;
  years: number;
  /** The middle of a live quote, else the last trade or close. */
  price: number | null;
  /** Yield to maturity in percent, worked out from `price`. */
  yield: number | null;
  live: boolean;
  bid: number | null;
  ask: number | null;
  bidSize?: number | null;
  askSize?: number | null;
  previousClose?: number | null;
  previousYield: number | null;
  error?: string | null;
};
export type IbkrBonds = {
  issuer: string;
  total: number;
  /** Still choosing a bond for each tenor: ask again in a few seconds. */
  loading?: boolean;
  bonds: IbkrBond[];
};
