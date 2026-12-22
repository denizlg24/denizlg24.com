import { z } from "zod";

/** Trailing returns, in percent, keyed by window. */
export const performanceWindows = [
  "1D",
  "1W",
  "1M",
  "3M",
  "6M",
  "YTD",
  "1Y",
] as const;
export type PerformanceWindow = (typeof performanceWindows)[number];

const nullable = z.number().nullable();

/** One US-listed stock in the relay's `universe.stocks` snapshot. */
export const stockRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  price: nullable,
  /** Previous close to last, percent. */
  change: nullable,
  volume: nullable,
  averageVolume: nullable,
  averageVolume10d: nullable,
  marketCap: nullable,
  trailingPE: nullable,
  forwardPE: nullable,
  priceToBook: nullable,
  /** Percent: 1.2 is 1.2%. */
  dividendYield: nullable,
  high52: nullable,
  low52: nullable,
  average50: nullable,
  average200: nullable,
  earnings: z.string().nullable(),
  performance: z.object({
    "1W": nullable,
    "1M": nullable,
    "3M": nullable,
    "6M": nullable,
    YTD: nullable,
    "1Y": nullable,
  }),
});
export type StockRow = z.infer<typeof stockRowSchema>;
export const universeSnapshotSchema = z.object({
  rows: z.array(stockRowSchema),
  /** Smallest market cap the snapshot covers. */
  minMarketCap: z.number(),
});
export type UniverseSnapshot = z.infer<typeof universeSnapshotSchema>;

const bound = z.number().finite().nullable().default(null);
const range = z
  .object({ min: bound, max: bound })
  .default({ min: null, max: null });
/** What a user's universe keeps. A null bound or an empty list does not filter. */
export const universeFilterSchema = z.object({
  marketCap: range,
  price: range,
  averageVolume: range,
  relativeVolume: range,
  change: range,
  trailingPE: range,
  forwardPE: range,
  priceToBook: range,
  dividendYield: range,
  sectors: z.array(z.string().max(60)).max(20).default([]),
  industries: z.array(z.string().max(80)).max(60).default([]),
  exchanges: z.array(z.string().max(40)).max(10).default([]),
  include: z.array(z.string().max(24)).max(200).default([]),
  exclude: z.array(z.string().max(24)).max(200).default([]),
});
export type UniverseFilter = z.infer<typeof universeFilterSchema>;
export const defaultUniverseFilter: UniverseFilter = {
  ...universeFilterSchema.parse({}),
  marketCap: { min: 2e9, max: null },
};

export const savedUniverseSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(60),
  filter: universeFilterSchema,
});
export type SavedUniverse = z.infer<typeof savedUniverseSchema>;

export const relativeVolume = (row: StockRow) =>
  row.volume != null && row.averageVolume
    ? row.volume / row.averageVolume
    : null;

export const performanceOf = (row: StockRow, window: PerformanceWindow) =>
  window === "1D" ? row.change : row.performance[window];

type Metric = {
  [K in keyof UniverseFilter]: UniverseFilter[K] extends {
    min: number | null;
    max: number | null;
  }
    ? K
    : never;
}[keyof UniverseFilter];
export const filterMetrics: Record<Metric, (row: StockRow) => number | null> = {
  marketCap: (row) => row.marketCap,
  price: (row) => row.price,
  averageVolume: (row) => row.averageVolume,
  relativeVolume,
  change: (row) => row.change,
  trailingPE: (row) => row.trailingPE,
  forwardPE: (row) => row.forwardPE,
  priceToBook: (row) => row.priceToBook,
  dividendYield: (row) => row.dividendYield,
};
const metricKeys = Object.keys(filterMetrics) as Metric[];

/**
 * The stocks a filter keeps. `include` always wins over the criteria,
 * `exclude` over everything; a row without the figure a bound needs is out.
 */
export function applyUniverse(rows: StockRow[], filter: UniverseFilter) {
  const include = new Set(filter.include);
  const exclude = new Set(filter.exclude);
  const listed = (list: string[], value: string | null) =>
    !list.length || (value != null && list.includes(value));
  return rows.filter((row) => {
    if (exclude.has(row.symbol)) return false;
    if (include.has(row.symbol)) return true;
    return (
      listed(filter.sectors, row.sector) &&
      listed(filter.industries, row.industry) &&
      listed(filter.exchanges, row.exchange) &&
      metricKeys.every((key) => {
        const { min, max } = filter[key];
        if (min == null && max == null) return true;
        const value = filterMetrics[key](row);
        return (
          value != null &&
          (min == null || value >= min) &&
          (max == null || value <= max)
        );
      })
    );
  });
}

export type GroupSummary = {
  name: string;
  count: number;
  marketCap: number;
  volume: number;
  relativeVolume: number | null;
  advancers: number;
  decliners: number;
  /** Cap-weighted return per window over the stocks that have one, percent. */
  performance: Record<PerformanceWindow, number | null>;
};

/**
 * Sector or industry totals. Each return is weighted by the cap at the start
 * of its window, so a stock that has since doubled does not count twice.
 */
export function summarize(
  rows: StockRow[],
  by: "sector" | "industry",
): GroupSummary[] {
  const groups = new Map<string, StockRow[]>();
  for (const row of rows) {
    const name = row[by];
    if (!name) continue;
    const list = groups.get(name);
    if (list) list.push(row);
    else groups.set(name, [row]);
  }
  return [...groups]
    .map(([name, members]): GroupSummary => {
      const weighted = (window: PerformanceWindow) => {
        let start = 0;
        let end = 0;
        for (const row of members) {
          const change = performanceOf(row, window);
          if (change == null || !row.marketCap || change <= -100) continue;
          start += row.marketCap / (1 + change / 100);
          end += row.marketCap;
        }
        return start > 0 ? (end / start - 1) * 100 : null;
      };
      let volume = 0;
      let traded = 0;
      let usual = 0;
      for (const row of members) {
        volume += row.volume ?? 0;
        if (row.volume == null || !row.averageVolume || !row.price) continue;
        traded += row.volume * row.price;
        usual += row.averageVolume * row.price;
      }
      return {
        name,
        count: members.length,
        marketCap: members.reduce((sum, row) => sum + (row.marketCap ?? 0), 0),
        volume,
        relativeVolume: usual > 0 ? traded / usual : null,
        advancers: members.filter((row) => (row.change ?? 0) > 0).length,
        decliners: members.filter((row) => (row.change ?? 0) < 0).length,
        performance: {
          "1D": weighted("1D"),
          "1W": weighted("1W"),
          "1M": weighted("1M"),
          "3M": weighted("3M"),
          "6M": weighted("6M"),
          YTD: weighted("YTD"),
          "1Y": weighted("1Y"),
        },
      };
    })
    .sort((a, b) => b.marketCap - a.marketCap);
}

/** The SPDR sector fund that charts each Yahoo sector. */
export const sectorFunds: Record<string, string> = {
  Technology: "XLK",
  "Financial Services": "XLF",
  Healthcare: "XLV",
  "Consumer Cyclical": "XLY",
  "Consumer Defensive": "XLP",
  "Communication Services": "XLC",
  Industrials: "XLI",
  Energy: "XLE",
  Utilities: "XLU",
  "Real Estate": "XLRE",
  "Basic Materials": "XLB",
};
