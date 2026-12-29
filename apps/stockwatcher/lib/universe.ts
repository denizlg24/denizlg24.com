import { z } from "zod";
import {
  anyFund,
  type FundFilter,
  fundChoices,
  fundFields,
  fundFilterSchema,
  fundKinds,
  fundLists,
} from "./fund-filter";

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

/** Screenable ratios from SEC filings, trailing twelve months. */
export const fundamentalKeys = [
  "revenueGrowth",
  "revenueCagr3y",
  "epsGrowth",
  "grossMargin",
  "operatingMargin",
  "netMargin",
  "fcfMargin",
  "fcfYield",
  "priceToSales",
  "returnOnEquity",
  "returnOnCapital",
  "debtToEquity",
  "currentRatio",
  "shareCountChange",
] as const;
export type FundamentalKey = (typeof fundamentalKeys)[number];
export type StockFundamentals = Record<FundamentalKey, number | null>;

/** One stock in the relay's `universe.stocks` or `universe.europe` snapshot. */
export const stockRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  /** Of the price, on European rows only; `GBp` is pence. US rows are in USD. */
  currency: z.string().optional(),
  /** USD for one unit of `currency`. Market caps are always in USD. */
  rate: z.number().optional(),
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
export type StockRow = z.infer<typeof stockRowSchema> & {
  /** Joined on by the server; absent while the filings are still being read. */
  fundamentals?: StockFundamentals;
};
export const universeSnapshotSchema = z.object({
  rows: z.array(stockRowSchema),
  /** Smallest market cap the snapshot covers. */
  minMarketCap: z.number(),
});

export const regions = ["us", "europe", "all"] as const;
export type Region = (typeof regions)[number];
export const regionLabels: Record<Region, string> = {
  us: "US",
  europe: "Europe",
  all: "US & Europe",
};
export const isEuropean = (row: StockRow) => row.currency !== undefined;
/** The last price in USD, whatever the listing trades in. */
export const usdPrice = (row: StockRow) =>
  row.price == null ? null : row.price * (row.rate ?? 1);
export type UniverseSnapshot = Omit<
  z.infer<typeof universeSnapshotSchema>,
  "rows"
> & {
  rows: StockRow[];
  /** False while the relay is still building its European half. */
  europe?: boolean;
};

const bound = z.number().finite().nullable().default(null);
const range = z
  .object({ min: bound, max: bound })
  .default({ min: null, max: null });
/** What a user's universe keeps. A null bound or an empty list does not filter. */
export const universeFilterSchema = z.object({
  /** Universes saved before Europe was covered stay American. */
  region: z.enum(regions).default("us"),
  marketCap: range,
  price: range,
  averageVolume: range,
  relativeVolume: range,
  change: range,
  trailingPE: range,
  forwardPE: range,
  priceToBook: range,
  dividendYield: range,
  revenueGrowth: range,
  revenueCagr3y: range,
  epsGrowth: range,
  grossMargin: range,
  operatingMargin: range,
  netMargin: range,
  fcfMargin: range,
  fcfYield: range,
  priceToSales: range,
  returnOnEquity: range,
  returnOnCapital: range,
  debtToEquity: range,
  currentRatio: range,
  shareCountChange: range,
  sectors: z.array(z.string().max(60)).max(20).default([]),
  industries: z.array(z.string().max(80)).max(60).default([]),
  exchanges: z.array(z.string().max(40)).max(10).default([]),
  /** Whether boards that mix stocks and ETFs keep the ETFs. */
  funds: z.boolean().default(true),
  /** Which ETFs, when they are kept. */
  etf: fundFilterSchema.default(anyFund),
  include: z.array(z.string().max(24)).max(200).default([]),
  exclude: z.array(z.string().max(24)).max(200).default([]),
});
export type UniverseFilter = z.infer<typeof universeFilterSchema>;
export const defaultUniverseFilter: UniverseFilter = {
  ...universeFilterSchema.parse({ region: "all" }),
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
  price: usdPrice,
  averageVolume: (row) => row.averageVolume,
  relativeVolume,
  change: (row) => row.change,
  trailingPE: (row) => row.trailingPE,
  forwardPE: (row) => row.forwardPE,
  priceToBook: (row) => row.priceToBook,
  dividendYield: (row) => row.dividendYield,
  revenueGrowth: (row) => row.fundamentals?.revenueGrowth ?? null,
  revenueCagr3y: (row) => row.fundamentals?.revenueCagr3y ?? null,
  epsGrowth: (row) => row.fundamentals?.epsGrowth ?? null,
  grossMargin: (row) => row.fundamentals?.grossMargin ?? null,
  operatingMargin: (row) => row.fundamentals?.operatingMargin ?? null,
  netMargin: (row) => row.fundamentals?.netMargin ?? null,
  fcfMargin: (row) => row.fundamentals?.fcfMargin ?? null,
  fcfYield: (row) => row.fundamentals?.fcfYield ?? null,
  priceToSales: (row) => row.fundamentals?.priceToSales ?? null,
  returnOnEquity: (row) => row.fundamentals?.returnOnEquity ?? null,
  returnOnCapital: (row) => row.fundamentals?.returnOnCapital ?? null,
  debtToEquity: (row) => row.fundamentals?.debtToEquity ?? null,
  currentRatio: (row) => row.fundamentals?.currentRatio ?? null,
  shareCountChange: (row) => row.fundamentals?.shareCountChange ?? null,
};
const metricKeys = Object.keys(filterMetrics) as Metric[];

/** A company's name without its legal form, to match an ADR with its home listing. */
const companyKey = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(
      /\b(n\.?v|s\.?a|s\.?e|a\.?g|a\.?s|p\.?l\.?c|inc|corp|corporation|ltd|limited|holdings?|group|publ|adr|ab|asa|oyj|spa|s\.p\.a|company|co)\b\.?/g,
      "",
    )
    .replace(/[^\p{L}\p{N}]+/gu, "");

const usualTurnover = (row: StockRow) =>
  (row.averageVolume ?? 0) * (usdPrice(row) ?? 0);

/** European rows that are a sideline of a stock at home in the US, such as Moderna in Frankfurt, taken out. */
export function withoutSideListings(rows: StockRow[]) {
  const american = new Map(
    rows
      .filter((row) => !isEuropean(row))
      .map((row) => [companyKey(row.name), row]),
  );
  return rows.filter((row) => {
    const home = isEuropean(row) && american.get(companyKey(row.name));
    return !home || usualTurnover(home) < usualTurnover(row) * 20;
  });
}

/**
 * Rows of a region. Both together count a company once, at home: its US
 * listing would double it in every total.
 */
function inRegion(rows: StockRow[], region: Region) {
  if (region !== "all")
    return new Set(
      rows.filter((row) => isEuropean(row) === (region === "europe")),
    );
  const home = new Map(
    rows.filter(isEuropean).map((row) => [companyKey(row.name), row]),
  );
  return new Set(
    rows.filter((row) => {
      if (isEuropean(row)) return true;
      const match = home.get(companyKey(row.name));
      // The same name on a company of another size is another company.
      return !(
        match?.marketCap &&
        row.marketCap &&
        Math.abs(Math.log(match.marketCap / row.marketCap)) < Math.log(1.6)
      );
    }),
  );
}

/**
 * The stocks a filter keeps. `include` always wins over the criteria,
 * `exclude` over everything; a row without the figure a bound needs is out.
 */
export const applyUniverse = (rows: StockRow[], filter: UniverseFilter) =>
  keep(rows, filter, inRegion(rows, filter.region));

function keep(
  rows: StockRow[],
  filter: UniverseFilter,
  region: ReadonlySet<StockRow>,
) {
  const include = new Set(filter.include);
  const exclude = new Set(filter.exclude);
  const listed = (list: string[], value: string | null) =>
    !list.length || (value != null && list.includes(value));
  return rows.filter((row) => {
    if (exclude.has(row.symbol)) return false;
    if (include.has(row.symbol)) return true;
    return (
      region.has(row) &&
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

/** One spelling per ticker: sources write a share class as BRK.B, BRK/B or BRK-B. */
export const tickerKey = (symbol: string) =>
  symbol.toUpperCase().replace(/^([A-Z]+)[./]([A-Z])$/, "$1-$2");

export type FundSymbols = { us: string[]; europe: string[] };

/**
 * Every ticker the universe answers for, spelled by `tickerKey`. Unlike
 * `applyUniverse` it keeps both listings of a dual-listed company, since a
 * board may name either. `funds` holds the ETFs `filter.etf` already chose;
 * the other criteria describe companies and leave them alone.
 */
export function universeMembers(
  rows: StockRow[],
  filter: UniverseFilter,
  funds: FundSymbols,
): Set<string> {
  const everyListing = new Set(
    filter.region === "all"
      ? rows
      : rows.filter((row) => isEuropean(row) === (filter.region === "europe")),
  );
  const members = new Set([
    ...keep(rows, filter, everyListing).map((row) => tickerKey(row.symbol)),
    ...(filter.funds && filter.region !== "europe" ? funds.us : []).map(
      tickerKey,
    ),
    ...(filter.funds && filter.region !== "us" ? funds.europe : []).map(
      tickerKey,
    ),
    ...filter.include.map(tickerKey),
  ]);
  for (const symbol of filter.exclude) members.delete(tickerKey(symbol));
  return members;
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
        const price = usdPrice(row);
        if (row.volume == null || !row.averageVolume || !price) continue;
        traded += row.volume * price;
        usual += row.averageVolume * price;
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

/** iShares' STOXX Europe 600 sector funds on Xetra, the nearest to each Yahoo sector. */
export const europeSectorFunds: Record<string, string> = {
  Technology: "EXV3.DE",
  "Financial Services": "EXV1.DE",
  Healthcare: "EXV4.DE",
  "Consumer Cyclical": "EXV5.DE",
  "Consumer Defensive": "EXH3.DE",
  "Communication Services": "EXV2.DE",
  Industrials: "EXH4.DE",
  Energy: "EXH1.DE",
  Utilities: "EXH9.DE",
  "Real Estate": "EXI5.DE",
  "Basic Materials": "EXV6.DE",
};

/** The key each saved row field has in a filter, with how to show its bounds. */
export const filterFields: {
  key: Metric;
  label: string;
  unit: "usd" | "shares" | "percent" | "ratio";
}[] = [
  { key: "marketCap", label: "Market cap", unit: "usd" },
  { key: "price", label: "Price", unit: "usd" },
  { key: "averageVolume", label: "Average volume", unit: "shares" },
  { key: "relativeVolume", label: "Relative volume", unit: "ratio" },
  { key: "change", label: "Day change", unit: "percent" },
  { key: "trailingPE", label: "P/E", unit: "ratio" },
  { key: "forwardPE", label: "Forward P/E", unit: "ratio" },
  { key: "priceToBook", label: "Price to book", unit: "ratio" },
  { key: "dividendYield", label: "Dividend yield", unit: "percent" },
  { key: "revenueGrowth", label: "Revenue growth", unit: "percent" },
  { key: "revenueCagr3y", label: "3Y revenue growth", unit: "percent" },
  { key: "epsGrowth", label: "EPS growth", unit: "percent" },
  { key: "grossMargin", label: "Gross margin", unit: "percent" },
  { key: "operatingMargin", label: "Operating margin", unit: "percent" },
  { key: "netMargin", label: "Net margin", unit: "percent" },
  { key: "fcfMargin", label: "FCF margin", unit: "percent" },
  { key: "fcfYield", label: "FCF yield", unit: "percent" },
  { key: "priceToSales", label: "Price to sales", unit: "ratio" },
  { key: "returnOnEquity", label: "Return on equity", unit: "percent" },
  { key: "returnOnCapital", label: "Return on capital", unit: "percent" },
  { key: "debtToEquity", label: "Debt to equity", unit: "ratio" },
  { key: "currentRatio", label: "Current ratio", unit: "ratio" },
  { key: "shareCountChange", label: "Share count change", unit: "percent" },
];
export type FilterMetric = Metric;

export const capBands = [
  { label: "Mega", detail: "$200B and up", min: 200e9, max: null },
  { label: "Large", detail: "$10B to $200B", min: 10e9, max: 200e9 },
  { label: "Mid", detail: "$2B to $10B", min: 2e9, max: 10e9 },
  { label: "Small", detail: "$300M to $2B", min: 300e6, max: 2e9 },
] as const;

const units = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 } as const;
const amountPattern = /^([+-]?(?:\d+\.?\d*|\.\d+))([KMBT])?$/;

/** `2B`, `500M`, `1.5T`, `$1,000` or `3%`; null for an empty field, undefined for text that is no number. */
export function parseAmount(text: string): number | null | undefined {
  const clean = text.toUpperCase().replace(/[\s,$%_]/g, "");
  if (!clean) return null;
  const match = amountPattern.exec(clean);
  if (!match) return undefined;
  const unit = (["K", "M", "B", "T"] as const).find((key) => key === match[2]);
  const value = Number(match[1]) * (unit ? units[unit] : 1);
  return Number.isFinite(value) ? Number(value.toPrecision(15)) : undefined;
}

/** The shortest text `parseAmount` reads back as the same number. */
export function formatAmount(value: number | null): string {
  if (value == null) return "";
  for (const key of ["T", "B", "M", "K"] as const) {
    if (Math.abs(value) < units[key]) continue;
    const text = `${Number((value / units[key]).toFixed(3))}${key}`;
    if (parseAmount(text) === value) return text;
    break;
  }
  return String(value);
}

const bounds = (
  { min, max }: { min: number | null; max: number | null },
  unit: "usd" | "shares" | "percent" | "ratio" | "years",
) => {
  const show = (value: number) =>
    `${unit === "usd" ? "$" : ""}${formatAmount(value)}${unit === "percent" ? "%" : unit === "years" ? " years" : ""}`;
  if (min != null && max != null) return `${show(min)} to ${show(max)}`;
  return min != null ? `≥ ${show(min)}` : max != null ? `≤ ${show(max)}` : "";
};

const listed = (items: string[], many: string) =>
  items.length > 2 ? `${items.length} ${many}` : items.join(", ");

/** One readable phrase per ETF criterion in use. */
export function describeFunds(
  filter: FundFilter,
): { key: keyof FundFilter; text: string }[] {
  const lists = {
    kinds: listed(
      filter.kinds.map((kind) => fundKinds[kind]),
      "kinds",
    ),
    exchanges: listed(filter.exchanges, "exchanges"),
    income: listed(
      filter.income.map((key) => fundChoices.income[key]),
      "kinds of income",
    ),
    options: listed(
      filter.options.map((key) => fundChoices.options[key]),
      "option states",
    ),
    categories: listed(filter.categories, "categories"),
    families: listed(filter.families, "issuers"),
  };
  return [
    ...fundLists.map(({ key }) => ({ key, text: lists[key] })),
    ...fundFields.map(({ key, label, unit }) => {
      const text = bounds(filter[key], unit);
      return { key, text: text && `${label} ${text}` };
    }),
  ].filter(({ text }) => text);
}

export type FilterPart = { key: keyof UniverseFilter; text: string };

/** One readable phrase per criterion in use. */
export function describeFilter(filter: UniverseFilter): FilterPart[] {
  const parts: FilterPart[] = filterFields.flatMap(({ key, label, unit }) => {
    const text = bounds(filter[key], unit);
    return text ? [{ key, text: `${label} ${text}` }] : [];
  });
  if (filter.region !== "us")
    parts.unshift({ key: "region", text: regionLabels[filter.region] });
  if (filter.sectors.length)
    parts.push({ key: "sectors", text: listed(filter.sectors, "sectors") });
  if (filter.industries.length)
    parts.push({
      key: "industries",
      text: listed(filter.industries, "industries"),
    });
  if (filter.exchanges.length)
    parts.push({
      key: "exchanges",
      text: listed(filter.exchanges, "exchanges"),
    });
  if (!filter.funds) parts.push({ key: "funds", text: "No ETFs" });
  else {
    const criteria = describeFunds(filter.etf);
    if (criteria.length)
      parts.push({
        key: "etf",
        text:
          criteria.length > 2
            ? `ETFs: ${criteria.length} filters`
            : `ETFs: ${criteria.map(({ text }) => text).join(", ")}`,
      });
  }
  if (filter.include.length)
    parts.push({
      key: "include",
      text: `Always ${listed(filter.include, "tickers")}`,
    });
  if (filter.exclude.length)
    parts.push({
      key: "exclude",
      text: `Never ${listed(filter.exclude, "tickers")}`,
    });
  return parts;
}

export function clearCriterion(
  filter: UniverseFilter,
  key: keyof UniverseFilter,
): UniverseFilter {
  return { ...filter, [key]: universeFilterSchema.parse({})[key] };
}

/** The first bound whose minimum sits above its maximum, if any. */
export const invertedRange = (filter: UniverseFilter) =>
  filterFields.find(({ key }) => {
    const { min, max } = filter[key];
    return min != null && max != null && min > max;
  });

export const defaultUniverseName = "US & Europe over $2B";

/** The universe in use: the saved one the workspace points at, or the default. */
export function activeUniverseOf(workspace: {
  universes: SavedUniverse[];
  activeUniverse: string | null;
}): { id: string | null; name: string; filter: UniverseFilter } {
  const saved = workspace.universes.find(
    (item) => item.id === workspace.activeUniverse,
  );
  return (
    saved ?? {
      id: null,
      name: defaultUniverseName,
      filter: defaultUniverseFilter,
    }
  );
}

const ratio = (value: number | null, base: number | null) =>
  value != null && base ? (value / base - 1) * 100 : null;

/** Percent between the last price and a level: below it is negative. */
export const fromHigh = (row: StockRow) => ratio(row.price, row.high52);
export const fromLow = (row: StockRow) => ratio(row.price, row.low52);
export const fromAverage50 = (row: StockRow) => ratio(row.price, row.average50);
export const fromAverage200 = (row: StockRow) =>
  ratio(row.price, row.average200);

/** Where the price sits in its 52-week range: 0 at the low, 100 at the high. */
export const rangePosition = (row: StockRow) =>
  row.price != null &&
  row.high52 != null &&
  row.low52 != null &&
  row.high52 > row.low52
    ? ((row.price - row.low52) / (row.high52 - row.low52)) * 100
    : null;

export const turnoverOf = (row: StockRow) =>
  row.volume != null && row.price != null
    ? row.volume * row.price * (row.rate ?? 1)
    : null;

/** Rows whose ticker or name contains the query, ticker matches first. */
export function searchStocks(rows: StockRow[], query: string) {
  const needle = query.trim().toUpperCase();
  if (!needle) return rows;
  const rank = (row: StockRow) =>
    row.symbol === needle
      ? 0
      : row.symbol.startsWith(needle)
        ? 1
        : row.name.toUpperCase().startsWith(needle)
          ? 2
          : row.symbol.includes(needle) ||
              row.name.toUpperCase().includes(needle)
            ? 3
            : 4;
  return rows
    .map((row) => ({ row, rank: rank(row) }))
    .filter((item) => item.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.row);
}
