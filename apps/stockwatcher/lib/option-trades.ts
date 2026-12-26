/** Mirrors the relay's `src/data/alt/options/tape/types.ts`. */
export type Aggressor = "buy" | "sell" | "mid" | null;

export type OptionTrade = {
  id: string;
  time: string;
  contract: string;
  side: "call" | "put";
  strike: number;
  expiry: string;
  size: number;
  price: number;
  premium: number;
  bid: number;
  ask: number;
  aggressor: Aggressor;
  sweep: boolean;
  block: boolean;
  multiLeg: boolean;
  fills: number;
  exchanges: number;
  /** Judged against the average quote around it, not the one it met. */
  averaged: boolean;
};

export type TradeSources = {
  contracts: boolean;
  tickers: boolean;
  /** Whether the relay can serve the owner's IBKR feeds (`ibkr.*`). */
  live: boolean;
};

/**
 * Single-contract premium by where it met the spread, in USD. "Near" is inside
 * the quotes but closer to that one.
 */
export type TradeBands = {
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

const NEAR_ASK = 0.55;
const NEAR_BID = 0.45;

/** Where one trade met the spread, as the relay adds them up in `bands`. */
export function bandOf({
  aggressor,
  multiLeg,
  price,
  bid,
  ask,
}: Pick<
  OptionTrade,
  "aggressor" | "multiLeg" | "price" | "bid" | "ask"
>): Exclude<keyof TradeBands, "exact"> {
  if (multiLeg) return "spreads";
  if (aggressor === "buy") return "ask";
  if (aggressor === "sell") return "bid";
  if (aggressor === null || !(ask > bid)) return "unknown";
  // Rounded, or cent prices miss the exact edges by a hair.
  const place = Number(((price - bid) / (ask - bid)).toFixed(9));
  return place > NEAR_ASK ? "nearAsk" : place < NEAR_BID ? "nearBid" : "middle";
}

/** What the bands say together; spreads and unknown trades are on no side. */
export function judgeBands(bands: TradeBands) {
  const judged =
    bands.ask + bands.nearAsk + bands.middle + bands.nearBid + bands.bid;
  return {
    judged,
    net: bands.ask - bands.bid,
    leaning: bands.ask + bands.nearAsk - (bands.bid + bands.nearBid),
    exactShare: judged > 0 ? bands.exact / judged : null,
  };
}

export type TradeFlow = {
  callBuy: number;
  callSell: number;
  putBuy: number;
  putSell: number;
  unsigned: number;
  multiLeg: number;
};

export type TradeContract = {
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

type TradeSummary = {
  flow: TradeFlow;
  volume: number;
  premium: number;
  callVolume: number;
  putVolume: number;
  sweepPremium: number;
  blockPremium: number;
  trades: number;
};

export type OptionTrades = TradeSummary & {
  symbol: string;
  contract: string | null;
  source: "ibkr" | "thetadata";
  session: string;
  coveredFrom: string | null;
  coveredTo: string | null;
  notice: string | null;
  progress: number;
  complete: boolean;
  /** For one contract only. */
  bands: TradeBands | null;
  minutes: (TradeFlow & { time: string })[];
  contracts: TradeContract[];
  orders: OptionTrade[];
  matched: number;
  listedFrom: number;
};

export type MarketTradeSymbol = TradeSummary & {
  symbol: string;
  coveredTo: string | null;
};
export type MarketTrades = {
  session: string;
  watched: number;
  covered: number;
  symbols: MarketTradeSymbol[];
  orders: (OptionTrade & { symbol: string })[];
  matched: number;
};

/** Premium paid for calls at the ask less premium taken for them at the bid. */
export const netCalls = (flow: TradeFlow) => flow.callBuy - flow.callSell;
export const netPuts = (flow: TradeFlow) => flow.putBuy - flow.putSell;
/** Calls bought and puts sold, less calls sold and puts bought. */
export const netDirection = (flow: TradeFlow) => netCalls(flow) - netPuts(flow);

/** Premium by where it traded; multi-leg orders are left out. */
export const bySide = (flow: TradeFlow) => ({
  ask: flow.callBuy + flow.putBuy,
  between: flow.unsigned,
  bid: flow.callSell + flow.putSell,
});

export type FlowPoint = {
  time: number;
  calls: number;
  puts: number;
};

/** Running net call and put premium, one point per traded minute. */
export function runningFlow(minutes: OptionTrades["minutes"]): FlowPoint[] {
  let calls = 0;
  let puts = 0;
  return minutes.map((minute) => {
    calls += netCalls(minute);
    puts += netPuts(minute);
    return { time: Date.parse(minute.time), calls, puts };
  });
}
