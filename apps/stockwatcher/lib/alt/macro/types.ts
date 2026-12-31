/** Mirrors apps/markets-relay/src/data/alt/macro; there is no workspace link between them. */

export type MacroPoint = [date: string, value: number];
export type MacroSeriesRow = {
  key: string;
  name: string;
  group: string;
  unit: string;
  digits: number;
  /** Null when a higher figure cuts both ways. */
  higherIsBetter: boolean | null;
  /** The level that splits expansion from contraction. */
  threshold: number | null;
  source: string;
  url: string;
  link: string | null;
  points: MacroPoint[];
  consensus: {
    period: string;
    released: string;
    forecast: number;
    actual: number;
  }[];
};
export type MacroBoard = {
  series: MacroSeriesRow[];
  recessions: [start: string, end: string][];
  missing: string[];
};

export type Surprise = {
  event: string;
  released: string;
  kind: "growth" | "inflation";
  actual: number;
  forecast: number;
  /** Standard deviations of this release's own past misses. */
  score: number;
  weight: number;
};
export type Surprises = {
  index: { date: string; growth: number | null; inflation: number | null }[];
  recent: Surprise[];
};

export type FedPath = {
  effective: number;
  target: { low: number; high: number };
  meetings: {
    date: string;
    rate: number;
    /** Quarter points from today's target, and the chance of ending there. */
    outcomes: { steps: number; probability: number }[];
  }[];
  history: { date: string; rates: (number | null)[] }[];
  kalshi: {
    date: string;
    cut: number;
    hold: number;
    hike: number;
    volume: number;
  }[];
};

export type GdpParts = {
  consumption: number;
  investment: number;
  housing: number;
  inventories: number;
  trade: number;
  government: number;
};
export type NowcastPoint = {
  date: string;
  value: number;
  release?: string;
  parts?: GdpParts;
};
export type NowcastQuarter = {
  quarter: string;
  points: NowcastPoint[];
  actual: { date: string; value: number } | null;
};
export type Nowcast = { quarters: NowcastQuarter[] };

export type MarginRow = {
  month: string;
  debt: number;
  credit: number;
  stocks: number | null;
};

export type Revision = {
  symbol: string;
  name: string;
  sector: string;
  marketCap: number;
  up: number;
  down: number;
  change30: number | null;
  change90: number | null;
};
export type Revisions = {
  companies: Revision[];
  history: { date: string; breadth: number | null }[];
};

export type GroupBoard = {
  columns: string[];
  rows: { name: string; values: Record<string, number | null> }[];
};

export type GpuPrices = {
  name: string;
  points: {
    date: string;
    price: number;
    low: number | null;
    high: number | null;
    clouds: number;
  }[];
}[];
export type TokenWeek = {
  week: string;
  /** Trillions. */
  total: number;
  other: number;
  models: { model: string; lab: string; tokens: number }[];
};
export type Buildout = {
  spending: {
    company: string;
    quarters: { quarter: string; value: number }[];
  }[];
  dataCentres: { month: string; value: number }[];
  chips: { month: string; value: number }[];
};
