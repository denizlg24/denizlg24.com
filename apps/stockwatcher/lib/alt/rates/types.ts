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

/** CFTC contract market codes the relay reports, for tool descriptions and pickers. */
export const cotMarketList: Record<CotGroup, { code: string; name: string }[]> =
  {
    commodities: [
      { code: "067651", name: "WTI crude" },
      { code: "06765T", name: "Brent crude" },
      { code: "023651", name: "Natural gas" },
      { code: "111659", name: "RBOB gasoline" },
      { code: "022651", name: "Heating oil" },
      { code: "088691", name: "Gold" },
      { code: "084691", name: "Silver" },
      { code: "085692", name: "Copper" },
      { code: "076651", name: "Platinum" },
      { code: "075651", name: "Palladium" },
      { code: "002602", name: "Corn" },
      { code: "001602", name: "Wheat" },
      { code: "005602", name: "Soybeans" },
      { code: "083731", name: "Coffee" },
      { code: "080732", name: "Sugar No.11" },
      { code: "073732", name: "Cocoa" },
      { code: "033661", name: "Cotton" },
      { code: "057642", name: "Live cattle" },
      { code: "054642", name: "Lean hogs" },
    ],
    treasuries: [
      { code: "042601", name: "2-year note" },
      { code: "044601", name: "5-year note" },
      { code: "043602", name: "10-year note" },
      { code: "043607", name: "Ultra 10-year" },
      { code: "020601", name: "Bond" },
      { code: "020604", name: "Ultra bond" },
    ],
  };
