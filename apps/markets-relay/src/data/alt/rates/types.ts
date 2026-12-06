/** Wire types for commodity and rates datasets. Safe for client code. */

export const cotGroups = ["commodities", "treasuries"] as const;
export type CotGroup = (typeof cotGroups)[number];

export type CotTrader = { key: string; label: string };

export type CotPoint = {
  date: string;
  openInterest: number;
  /** Net contracts (long minus short) by trader key. */
  net: Record<string, number>;
  long: Record<string, number>;
  short: Record<string, number>;
};

export type CotMarket = {
  code: string;
  name: string;
  sector: string;
  /** The Yahoo continuous future it maps to, for linking. */
  symbol: string;
  latest: CotPoint;
  /** Weekly change in the headline trader's net position. */
  weekChange: number | null;
  /** Where the headline net sits between its three-year low (0) and high (100). */
  index: number | null;
  /** Headline net as a share of open interest. */
  netShare: number | null;
};

export type CotBoard = {
  group: CotGroup;
  headline: string;
  traders: CotTrader[];
  reportDate: string;
  markets: CotMarket[];
};

export type CotHistory = {
  group: CotGroup;
  code: string;
  name: string;
  traders: CotTrader[];
  points: CotPoint[];
};

export type Auction = {
  cusip: string;
  type: string;
  term: string;
  auctionDate: string;
  issueDate: string;
  maturityDate: string | null;
  offering: number | null;
  /** High yield (notes, bonds; real yield for TIPS), high investment rate (bills) or high discount margin (FRNs), percent. */
  highYield: number | null;
  bidToCover: number | null;
  /** Shares of the competitive accepted amount, as fractions. */
  indirect: number | null;
  direct: number | null;
  dealers: number | null;
  reopening: boolean;
};

export type AuctionBoard = { upcoming: Auction[]; results: Auction[] };

export type ParCurveRow = { date: string; yields: Record<string, number> };
export type ParCurveHistory = { tenors: string[]; rows: ParCurveRow[] };
