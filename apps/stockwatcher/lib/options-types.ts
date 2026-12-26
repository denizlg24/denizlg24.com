import type { Greeks, OptionSide } from "./greeks";

/**
 * Where a contract's volatility came from: Yahoo's own figure, solved from the
 * bid/ask midpoint, solved from this session's last trade, or taken from the
 * opposite contract at the same strike (an in-the-money contract without a
 * two-sided quote).
 */
export type IvSource = "yahoo" | "mid" | "last" | "parity";

export type OptionContract = {
  contract: string;
  side: OptionSide;
  strike: number;
  expiry: string;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  last: number | null;
  /** Change on the day; null when the contract did not trade in the session. */
  change: number | null;
  changePercent: number | null;
  /** Contracts traded in the latest session. */
  volume: number | null;
  openInterest: number | null;
  /** Volume over open interest; null without open interest. */
  ratio: number | null;
  /** Session volume × last price × 100, in the option's currency. */
  premium: number | null;
  /** Fraction: 0.24 is 24%. */
  iv: number | null;
  ivSource: IvSource | null;
  greeks: Greeks | null;
  lastTrade: string | null;
  /** Against the last archived session; null when it holds no such contract. */
  ivChange: number | null;
  openInterestChange: number | null;
};

export type ExpiryRef = { expiry: string; daysToExpiry: number };

/** Volatilities are fractions. */
export type ExpiryStats = ExpiryRef & {
  atmIv: number | null;
  put10Iv: number | null;
  call10Iv: number | null;
  put25DeltaIv: number | null;
  call25DeltaIv: number | null;
  /** 25-delta call IV less 25-delta put IV; negative when puts are richer. */
  riskReversal25: number | null;
  putCallVolume: number | null;
  putCallOpenInterest: number | null;
  callVolume: number;
  putVolume: number;
  callOpenInterest: number;
  putOpenInterest: number;
  callPremium: number;
  putPremium: number;
  maxPain: number | null;
  straddle: { strike: number; mid: number } | null;
  /** ATM straddle over spot, percent. */
  impliedMovePercent: number | null;
  /** Continuously compounded rate the greeks used. */
  rate: number;
};

export type OptionsHeader = {
  symbol: string;
  spot: number;
  currency: string | null;
  /** When the underlying last traded; greeks are valued at this moment. */
  spotTime: string;
  /** Exchange date the volumes belong to. */
  session: string;
  dividendYield: number | null;
  rateSource: string;
  rateDate: string | null;
  /** False when most contracts carry no bid or ask, as outside US hours. */
  quoted: boolean;
  fetchedAt: string;
  /** Session the changes in volatility and open interest are measured from. */
  comparedWith: string | null;
};

export type ExpiryChain = { stats: ExpiryStats; contracts: OptionContract[] };

export type OptionsChainResponse = OptionsHeader & {
  expiries: ExpiryRef[];
  chains: ExpiryChain[];
};

export type StrikeTotals = {
  strike: number;
  callOpenInterest: number;
  putOpenInterest: number;
  callVolume: number;
  putVolume: number;
  callGamma: number;
  putGamma: number;
  callOpenInterestChange: number;
  putOpenInterestChange: number;
};

/**
 * Where dealers would trade, if they are long every call and short every put.
 * Currency of the underlying: per 1% move, per volatility point, per day.
 */
export type Positioning = {
  gamma: number;
  vanna: number;
  charm: number;
  /** Price at which net gamma changes sign; null when it does not within 20%. */
  flip: number | null;
  /** Strike above spot with the most call gamma, and below with the most put gamma. */
  callWall: number | null;
  putWall: number | null;
  profile: { price: number; gamma: number }[];
  byExpiry: {
    expiry: string;
    daysToExpiry: number;
    gamma: number;
    vanna: number;
    charm: number;
  }[];
};

export type OptionsSurface = OptionsHeader & {
  /** Expiries that answered; `listed` counts all of them. */
  terms: ExpiryStats[];
  listed: number;
  smiles: { expiry: string; points: { strike: number; iv: number }[] }[];
  strikes: StrikeTotals[];
  /** Largest by premium plus the highest volume over open interest. */
  flows: OptionContract[];
  /** Largest changes in open interest since `comparedWith`, either way. */
  openInterestChanges: OptionContract[];
  positioning: Positioning;
  tradedContracts: number;
  iv30: number | null;
  maxPain: number | null;
};

/** One contract through time. Volatility is solved from each day's last trade. */
export type ContractHistory = {
  contract: string;
  symbol: string;
  points: {
    date: string;
    price: number;
    volume: number | null;
    spot: number | null;
    /** Null on days without a trade or a usable price. */
    iv: number | null;
    delta: number | null;
  }[];
};

/** One fixed expiry through time: at-the-money volatility as the spot moved. */
export type ExpiryHistory = {
  symbol: string;
  expiry: string;
  points: {
    date: string;
    spot: number;
    iv: number;
    /** Volatility 5% below spot less 5% above; null where strikes run out. */
    skew: number | null;
  }[];
};
