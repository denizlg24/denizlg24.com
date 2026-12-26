import "server-only";
import type { Cell, ColumnFormat, TableRow } from "@/lib/data-table";
import type { RatingSummary } from "@/lib/debt-ratings";
import type { Metrics } from "@/lib/fundamentals";
import { fundamentalMetrics } from "@/lib/fundamentals-data";
import { quotes, series } from "@/lib/market";
import type { ChartPoint, Quote } from "@/lib/models";
import { mapLimit } from "@/lib/pool";
import { ratingSummaries } from "@/lib/rating-lookup";
import { relay } from "@/lib/relay-data";
import type { AnalystView, Earnings, MarketStats } from "@/lib/security-types";
import {
  fromAverage50,
  fromAverage200,
  fromHigh,
  type PerformanceWindow,
  performanceOf,
  relativeVolume,
  type StockRow,
} from "@/lib/universe";
import { universeSnapshot } from "@/lib/universe-data";
import { isoTime } from "./shared";

/** Everything known about one symbol; a source is loaded only when a column reads it. */
type Facts = {
  stock?: StockRow;
  quote?: Quote;
  metrics?: Metrics;
  stats?: MarketStats;
  analysts?: AnalystView;
  earnings?: Earnings;
  rating?: RatingSummary | null;
  points?: ChartPoint[];
};
type Source = "stats" | "analysts" | "earnings" | "rating" | "metrics";
type Field = {
  label: string;
  format: ColumnFormat;
  decimals?: number;
  currency?: string;
  source: string;
  needs?: Source[];
  /** Yahoo's statistics stand in where the snapshot or the filings have no figure. */
  fallback?: true;
  /** Needs a year of prices for a symbol outside the stock snapshot. */
  prices?: true;
  read: (facts: Facts) => Cell | undefined;
};

const yahoo = "Yahoo Finance";
const sec = "SEC EDGAR, trailing twelve months";
const times100 = (value: number | null | undefined) =>
  value == null ? null : value * 100;
const ratio = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || !b ? null : a / b;

const price = ({ stock, quote }: Facts) => quote?.price ?? stock?.price;
const marketCap = ({ stock, stats }: Facts) =>
  stock?.marketCap ??
  (stats?.currency === "USD" ? stats.valuation.marketCap : null);
/** Dollars only, so that a ratio with the market cap never mixes currencies. */
const netDebt = ({ metrics, stats }: Facts) => {
  if (metrics?.currency === "USD" && metrics.netDebt != null)
    return metrics.netDebt;
  const { totalDebt, totalCash } = stats?.fundamentals ?? {};
  return stats?.financialCurrency === "USD" &&
    totalDebt != null &&
    totalCash != null
    ? totalDebt - totalCash
    : null;
};
/** Yahoo keeps the target in the listing's currency, next to the price it compares with. */
const target = (key: "mean" | "median" | "low" | "high") => (facts: Facts) =>
  facts.analysts?.targets[key];
const versus = (facts: Facts) =>
  facts.analysts?.targets.current ?? price(facts) ?? null;

const windowStart: Record<
  Exclude<PerformanceWindow, "1D" | "YTD">,
  (date: Date) => void
> = {
  "1W": (date) => date.setUTCDate(date.getUTCDate() - 7),
  "1M": (date) => date.setUTCMonth(date.getUTCMonth() - 1),
  "3M": (date) => date.setUTCMonth(date.getUTCMonth() - 3),
  "6M": (date) => date.setUTCMonth(date.getUTCMonth() - 6),
  "1Y": (date) => date.setUTCFullYear(date.getUTCFullYear() - 1),
};
/** Price change since the last close at or before the window opened. */
function priceReturn(points: ChartPoint[], window: PerformanceWindow) {
  const last = points.at(-1);
  if (!last || window === "1D") return null;
  const start = new Date(last.time * 1000);
  if (window === "YTD") start.setUTCMonth(0, 1);
  else windowStart[window](start);
  if (window === "YTD") start.setUTCHours(0, 0, 0, 0);
  const cutoff = start.getTime() / 1000;
  const base = points.findLast((point) => point.time < cutoff);
  return base && base.close > 0 ? (last.close / base.close - 1) * 100 : null;
}

const performance = (label: string, window: PerformanceWindow): Field => ({
  label,
  format: "signedPercent",
  source: `${yahoo}, price only`,
  ...(window === "1D" ? {} : { prices: true as const }),
  read: ({ stock, quote, points }) =>
    window === "1D"
      ? (quote?.percent ?? stock?.change)
      : stock
        ? performanceOf(stock, window)
        : points && priceReturn(points, window),
});
const metric = (
  label: string,
  key: Exclude<keyof Metrics, "currency" | "asOf" | "basis">,
  format: ColumnFormat = "percent",
): Field => ({
  label,
  format,
  source: sec,
  needs: ["metrics"],
  read: ({ metrics }) => metrics?.[key],
});
const reported = (label: string, key: "revenue" | "netIncome" | "fcf") => ({
  ...metric(label, key, "compactMoney"),
  currency: "USD",
  read: ({ metrics }: Facts) =>
    metrics?.currency === "USD" ? metrics[key] : null,
});

export const tableFields = {
  sector: {
    label: "Sector",
    format: "text",
    source: yahoo,
    read: ({ stock }) => stock?.sector,
  },
  industry: {
    label: "Industry",
    format: "text",
    source: yahoo,
    read: ({ stock }) => stock?.industry,
  },
  exchange: {
    label: "Exchange",
    format: "text",
    source: yahoo,
    read: ({ stock }) => stock?.exchange,
  },
  price: { label: "Price", format: "money", source: yahoo, read: price },
  marketCap: {
    label: "Market cap",
    format: "compactMoney",
    decimals: 1,
    currency: "USD",
    source: yahoo,
    fallback: true,
    read: marketCap,
  },
  volume: {
    label: "Volume",
    format: "compact",
    source: yahoo,
    read: ({ stock, quote }) => quote?.volume ?? stock?.volume,
  },
  averageVolume: {
    label: "Avg volume",
    format: "compact",
    source: yahoo,
    read: ({ stock }) => stock?.averageVolume,
  },
  relativeVolume: {
    label: "Rel. volume",
    format: "multiple",
    source: yahoo,
    read: ({ stock }) => (stock ? relativeVolume(stock) : null),
  },
  day: performance("Day", "1D"),
  week: performance("1W", "1W"),
  month: performance("1M", "1M"),
  threeMonths: performance("3M", "3M"),
  sixMonths: performance("6M", "6M"),
  ytd: performance("YTD", "YTD"),
  year: performance("1Y", "1Y"),
  fromHigh52: {
    label: "vs 52w high",
    format: "signedPercent",
    source: yahoo,
    read: ({ stock, quote }) =>
      stock
        ? fromHigh(stock)
        : quote?.yearHigh
          ? (quote.price / quote.yearHigh - 1) * 100
          : null,
  },
  vsAverage50: {
    label: "vs 50-day",
    format: "signedPercent",
    source: yahoo,
    read: ({ stock }) => (stock ? fromAverage50(stock) : null),
  },
  vsAverage200: {
    label: "vs 200-day",
    format: "signedPercent",
    source: yahoo,
    read: ({ stock }) => (stock ? fromAverage200(stock) : null),
  },
  beta: {
    label: "Beta",
    format: "number",
    decimals: 2,
    source: `${yahoo}, five years monthly`,
    needs: ["stats"],
    read: ({ stats }) => stats?.trading.beta,
  },
  trailingPE: {
    label: "P/E",
    format: "multiple",
    source: yahoo,
    fallback: true,
    read: ({ stock, stats }) =>
      stock?.trailingPE ?? stats?.valuation.trailingPE,
  },
  forwardPE: {
    label: "Fwd P/E",
    format: "multiple",
    source: `${yahoo} consensus`,
    fallback: true,
    read: ({ stock, stats }) => stock?.forwardPE ?? stats?.valuation.forwardPE,
  },
  peg: {
    label: "PEG",
    format: "number",
    decimals: 2,
    source: `${yahoo}'s own growth estimate`,
    needs: ["stats"],
    read: ({ stats }) => stats?.valuation.pegRatio,
  },
  priceToBook: {
    label: "P/B",
    format: "multiple",
    source: yahoo,
    read: ({ stock }) => stock?.priceToBook,
  },
  priceToSales: {
    label: "P/S",
    format: "multiple",
    source: `${yahoo}; ${sec}`,
    fallback: true,
    read: ({ stock, stats }) =>
      stock?.fundamentals?.priceToSales ?? stats?.valuation.priceToSales,
  },
  evToEbitda: {
    label: "EV/EBITDA",
    format: "multiple",
    source: yahoo,
    needs: ["stats"],
    read: ({ stats }) => stats?.valuation.evToEbitda,
  },
  dividendYield: {
    label: "Div. yield",
    format: "percent",
    decimals: 2,
    source: yahoo,
    fallback: true,
    read: ({ stock, stats }) =>
      stock?.dividendYield ?? times100(stats?.dividends.dividendYield),
  },
  dividendRate: {
    label: "Dividend/share",
    format: "money",
    source: `${yahoo}, annual rate`,
    needs: ["stats"],
    read: ({ stats }) => stats?.dividends.dividendRate,
  },
  payoutRatio: {
    label: "Payout ratio",
    format: "percent",
    source: yahoo,
    needs: ["stats"],
    read: ({ stats }) => times100(stats?.dividends.payoutRatio),
  },
  exDividendDate: {
    label: "Ex-dividend",
    format: "date",
    source: yahoo,
    needs: ["stats"],
    read: ({ stats }) => stats?.dividends.exDividendDate,
  },
  shortPercentOfFloat: {
    label: "Short % float",
    format: "percent",
    source: yahoo,
    needs: ["stats"],
    read: ({ stats }) => times100(stats?.trading.shortPercentOfFloat),
  },
  targetMean: {
    label: "Mean target",
    format: "money",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: target("mean"),
  },
  targetMedian: {
    label: "Median target",
    format: "money",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: target("median"),
  },
  targetLow: {
    label: "Low target",
    format: "money",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: target("low"),
  },
  targetHigh: {
    label: "High target",
    format: "money",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: target("high"),
  },
  targetDifference: {
    label: "Target − price",
    format: "signedMoney",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: (facts) => {
      const mean = facts.analysts?.targets.mean;
      const now = versus(facts);
      return mean == null || now == null ? null : mean - now;
    },
  },
  targetUpside: {
    label: "Upside to target",
    format: "signedPercent",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: (facts) => {
      const change = ratio(facts.analysts?.targets.mean, versus(facts));
      return change == null ? null : (change - 1) * 100;
    },
  },
  analystCount: {
    label: "Analysts",
    format: "number",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: ({ analysts }) => analysts?.recommendation.analysts,
  },
  analystRating: {
    label: "Consensus",
    format: "text",
    source: `${yahoo} analyst consensus`,
    needs: ["analysts"],
    read: ({ analysts }) =>
      analysts?.recommendation.key?.replaceAll("_", " ") ?? null,
  },
  nextEarnings: {
    label: "Next earnings",
    format: "date",
    source: yahoo,
    needs: ["earnings"],
    read: ({ earnings, stock }) => earnings?.next?.date ?? stock?.earnings,
  },
  debtRating: {
    label: "Debt rating",
    format: "text",
    source:
      "Latest agency rating stated in the issuer's SEC filings; est. is an interest-coverage estimate, not a rating",
    needs: ["rating"],
    read: ({ rating }) =>
      rating
        ? `${rating.rating} (${rating.kind === "estimate" ? "est." : rating.agency})`
        : null,
  },
  revenue: reported("Revenue", "revenue"),
  netIncome: reported("Net income", "netIncome"),
  fcf: reported("Free cash flow", "fcf"),
  revenueGrowth: metric("Rev. growth", "revenueGrowth", "signedPercent"),
  revenueGrowthQuarter: metric(
    "Rev. growth, qtr",
    "revenueGrowthQuarter",
    "signedPercent",
  ),
  revenueCagr3y: metric("Rev. growth, 3y/yr", "revenueCagr3y", "signedPercent"),
  epsGrowth: metric("EPS growth", "epsGrowth", "signedPercent"),
  grossMargin: metric("Gross margin", "grossMargin"),
  operatingMargin: metric("Op. margin", "operatingMargin"),
  operatingMarginChange: metric(
    "Op. margin, 1y change",
    "operatingMarginChange",
    "points",
  ),
  netMargin: metric("Net margin", "netMargin"),
  fcfMargin: metric("FCF margin", "fcfMargin"),
  fcfYield: {
    label: "FCF yield",
    format: "percent",
    source: `${yahoo}; ${sec}`,
    read: ({ stock }) => stock?.fundamentals?.fcfYield,
  },
  returnOnEquity: metric("ROE", "returnOnEquity"),
  returnOnAssets: metric("ROA", "returnOnAssets"),
  returnOnCapital: metric("ROIC", "returnOnCapital"),
  researchToRevenue: metric("R&D % rev.", "researchToRevenue"),
  stockCompToRevenue: metric("SBC % rev.", "stockCompToRevenue"),
  shareCountChange: metric(
    "Share count, 1y",
    "shareCountChange",
    "signedPercent",
  ),
  debtToEquity: metric("Debt/equity", "debtToEquity", "multiple"),
  currentRatio: metric("Current ratio", "currentRatio", "multiple"),
  interestCoverage: metric("Interest cover", "interestCoverage", "multiple"),
  netDebt: {
    label: "Net debt",
    format: "compactMoney",
    currency: "USD",
    source: `${sec}, else ${yahoo}`,
    needs: ["metrics"],
    fallback: true,
    read: netDebt,
  },
  netDebtToEV: {
    label: "Net debt/EV",
    format: "percent",
    source: `${sec}, else ${yahoo}; EV is market cap plus net debt`,
    needs: ["metrics"],
    fallback: true,
    read: (facts) => {
      const debt = netDebt(facts);
      const cap = marketCap(facts);
      return debt == null || cap == null || cap + debt <= 0
        ? null
        : (debt / (cap + debt)) * 100;
    },
  },
} as const satisfies Record<string, Field>;
export type TableField = keyof typeof tableFields;
export const tableFieldKeys = Object.keys(tableFields) as [
  TableField,
  ...TableField[],
];

const CONCURRENCY = 12;

async function perSymbol<T>(
  symbols: string[],
  load: (symbol: string) => Promise<T>,
) {
  const found = new Map<string, T>();
  await mapLimit(symbols, CONCURRENCY, async (symbol) => {
    const value = await load(symbol).catch(() => null);
    if (value !== null) found.set(symbol, value);
  });
  return found;
}

export type FieldValues = {
  /** Names and listing currencies, with a cell for each field. */
  rows: TableRow[];
  asOf: string;
  /** Things to say about the figures: slow sources, symbols nothing was found for. */
  warnings: string[];
};

/** Reads the fields for every symbol, each source once, however many columns share it. */
export async function loadFields(
  symbols: string[],
  keys: TableField[],
): Promise<FieldValues> {
  const fields = keys.map((key): [TableField, Field] => [
    key,
    tableFields[key],
  ]);
  const needs = new Set(fields.flatMap(([, field]) => field.needs ?? []));
  const warnings: string[] = [];
  const snapshot = await universeSnapshot().catch(() => null);
  if (!snapshot)
    warnings.push(
      "The stock snapshot is unavailable, so some figures are missing.",
    );
  const stocks = new Map(
    (snapshot?.data.rows ?? []).map((row) => [row.symbol, row]),
  );
  const outside = symbols.filter((symbol) => !stocks.has(symbol));
  const none = new Map<string, never>();
  const metrics: Record<string, Metrics> = needs.has("metrics")
    ? await fundamentalMetrics().then(
        (result) => result.data.metrics,
        () => {
          warnings.push("SEC ratios are unavailable right now.");
          return {};
        },
      )
    : {};
  const readsNetDebt = fields.some(([key]) => key.startsWith("netDebt"));
  const statsFor = needs.has("stats")
    ? symbols
    : fields.some(([, field]) => field.fallback)
      ? symbols.filter(
          (symbol) =>
            !stocks.has(symbol) ||
            (readsNetDebt && metrics[symbol]?.netDebt == null),
        )
      : [];
  const [live, stats, analysts, earnings, points, ratings] = await Promise.all([
    quotes(symbols).catch((): Quote[] => []),
    perSymbol(statsFor, relay.stats),
    needs.has("analysts") ? perSymbol(symbols, relay.analysts) : none,
    needs.has("earnings") ? perSymbol(symbols, relay.earnings) : none,
    fields.some(([, field]) => field.prices)
      ? // Two years, so that the close a year ago is inside the series.
        perSymbol(
          outside,
          async (symbol) => (await series(symbol, "2Y")).points,
        )
      : none,
    needs.has("rating") ? ratingSummaries(symbols, 60_000) : null,
  ]);
  if (ratings?.pending.length)
    warnings.push(
      `Debt ratings still being read from filings: ${ratings.pending.join(", ")}. Ask for the column again in a minute.`,
    );
  const quoted = new Map(live.map((quote) => [quote.symbol, quote]));
  const unknown = outside.filter(
    (symbol) => !quoted.has(symbol) && !stats.has(symbol),
  );
  if (unknown.length)
    warnings.push(
      `Nothing found for ${unknown.join(", ")}: check the symbols.`,
    );
  const rows = symbols.map((symbol): TableRow => {
    const stock = stocks.get(symbol);
    const quote = quoted.get(symbol);
    const facts: Facts = {
      stock,
      quote,
      metrics: metrics[symbol],
      stats: stats.get(symbol),
      analysts: analysts.get(symbol),
      earnings: earnings.get(symbol),
      rating: ratings?.ratings[symbol],
      points: points.get(symbol),
    };
    const name = stock?.name ?? quote?.name;
    return {
      key: symbol,
      symbol,
      ...(name ? { name: name.slice(0, 200) } : {}),
      currency:
        quote?.currency ?? stock?.currency ?? (stock ? "USD" : undefined),
      cells: Object.fromEntries(
        fields.map(([key, field]) => {
          const value = field.read(facts) ?? null;
          return [
            key,
            typeof value === "number" && !Number.isFinite(value) ? null : value,
          ];
        }),
      ),
    };
  });
  const latest = Math.max(0, ...live.map((quote) => quote.time));
  return {
    rows,
    asOf: isoTime(latest) ?? snapshot?.asOf ?? new Date().toISOString(),
    warnings,
  };
}
