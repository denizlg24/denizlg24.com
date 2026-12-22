/** Wire types of the relay's `ratings.issuer`, `etf.flows` and `options.*` datasets. */

export type AgencyRating = {
  agency: "Moody's" | "S&P" | "Fitch";
  rating: string;
  /** What the agency attached to it in the document, e.g. "stable". */
  outlook: string | null;
  /** Filing date of the document that states it. */
  date: string;
  /** The sentence or table line it was read from, verbatim. */
  quote: string;
  form: string;
  url: string;
};
export type SyntheticRating = {
  /** S&P-scale letter from the interest-coverage ratio (Damodaran's table). */
  rating: string;
  interestCoverage: number;
  /** Default spread over Treasuries for the letter, percent. */
  spread: number;
  period: string;
  table: "large" | "small";
};
export type DebtRatings = {
  symbol: string;
  /** Newest first; at most one current rating per agency is `latest`. */
  latest: AgencyRating[];
  history: AgencyRating[];
  synthetic: SyntheticRating | null;
  /** Why there is no synthetic rating (a bank, no interest expense). */
  syntheticNote: string | null;
  debt: {
    total: number | null;
    net: number | null;
    toEbitda: number | null;
    toEquity: number | null;
    currency: string | null;
  };
};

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

export type IvPoint = {
  date: string;
  /** Fractions: 0.24 is 24%. */
  iv: number;
  source: "archive" | "alphaquery" | "cboe";
};
export type IvHistory = { symbol: string; days: number; points: IvPoint[] };

export type FlowContract = {
  contract: string;
  symbol: string;
  side: "call" | "put";
  strike: number;
  expiry: string;
  daysToExpiry: number;
  spot: number;
  last: number | null;
  bid: number | null;
  ask: number | null;
  volume: number;
  openInterest: number;
  /** Volume over open interest; null without open interest. */
  ratio: number | null;
  /** Volume × last × 100, USD. */
  premium: number;
  iv: number | null;
  lastTrade: string | null;
};
export type FlowSummary = {
  symbol: string;
  spot: number;
  callVolume: number;
  putVolume: number;
  callPremium: number;
  putPremium: number;
  atmIv: number | null;
};
export type OptionFlow = {
  contracts: FlowContract[];
  symbols: FlowSummary[];
  scanned: number;
};
