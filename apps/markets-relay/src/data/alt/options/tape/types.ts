/** One print as the tape reports it, with the best bid and ask it met. */
export type Fill = {
  contract: string;
  side: "call" | "put";
  strike: number;
  expiry: string;
  /** Milliseconds since midnight in New York. */
  ms: number;
  sequence: number;
  condition: number;
  size: number;
  exchange: number;
  price: number;
  bid: number;
  ask: number;
  /** Set when the source worked it out itself. */
  aggressor?: Aggressor;
  /** The quote is an average around the trade, not the one it met. */
  averaged?: boolean;
};

/** Which side crossed the spread; null when the quote cannot say. */
export type Aggressor = "buy" | "sell" | "mid" | null;

/** Fills of one order, as far as the tape shows them to belong together. */
export type TapeOrder = {
  id: string;
  time: string;
  contract: string;
  side: "call" | "put";
  strike: number;
  expiry: string;
  size: number;
  /** Average over the fills. */
  price: number;
  premium: number;
  bid: number;
  ask: number;
  aggressor: Aggressor;
  sweep: boolean;
  block: boolean;
  /** Part of a spread or tied to stock, so its own side says little. */
  multiLeg: boolean;
  fills: number;
  exchanges: number;
  averaged: boolean;
};

/**
 * Single-contract premium by where it met the spread, in USD. "Near" is inside
 * the quotes but closer to that one.
 */
export type TapeBands = {
  ask: number;
  nearAsk: number;
  middle: number;
  nearBid: number;
  bid: number;
  unknown: number;
  /** Priced as part of a whole spread or stock order, so on no side. */
  spreads: number;
  /** How much of the first five was judged by the very quotes it met. */
  exact: number;
};

/** Premium in USD. The four signed parts leave out multi-leg orders. */
export type TapeFlow = {
  callBuy: number;
  callSell: number;
  putBuy: number;
  putSell: number;
  /** Between the quotes, or without a usable quote. */
  unsigned: number;
  multiLeg: number;
};

export type TapeContract = {
  contract: string;
  side: "call" | "put";
  strike: number;
  expiry: string;
  volume: number;
  premium: number;
  buyVolume: number;
  sellVolume: number;
  sweeps: number;
  last: number;
};

export type TapeSummary = {
  flow: TapeFlow;
  volume: number;
  premium: number;
  callVolume: number;
  putVolume: number;
  sweepPremium: number;
  blockPremium: number;
  trades: number;
};

export type TapeProgress = {
  source: "ibkr" | "thetadata";
  session: string;
  /** Where the loaded trades start; later than the open while still filling in. */
  coveredFrom: string | null;
  /** Trades are complete up to here. */
  coveredTo: string | null;
  /** 0 to 1 of the session so far. */
  progress: number;
  /** The session has ended and all of it is loaded. */
  complete: boolean;
  /** Why live quotes are missing, when they are. */
  notice: string | null;
};

export type OptionTape = TapeProgress &
  TapeSummary & {
    symbol: string;
    contract: string | null;
    /** For one contract only. */
    bands: TapeBands | null;
    minutes: (TapeFlow & { time: string })[];
    contracts: TapeContract[];
    orders: TapeOrder[];
    /** Orders passing the filters, of which `orders` is the first page. */
    matched: number;
    /** Older orders below this premium are counted but no longer listed. */
    listedFrom: number;
  };

export type OptionTapeMarket = {
  session: string;
  watched: number;
  covered: number;
  symbols: (TapeSummary & { symbol: string; coveredTo: string | null })[];
  orders: (TapeOrder & { symbol: string })[];
  matched: number;
};
