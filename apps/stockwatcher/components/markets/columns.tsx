import type { ReactNode } from "react";
import { dateLabel } from "@/components/alt/market";
import { Change } from "@/components/shared";
import { heatScale, heatTone } from "@/lib/heat";
import {
  filterMetrics,
  fromAverage50,
  fromAverage200,
  fromHigh,
  fromLow,
  performanceOf,
  performanceWindows,
  rangePosition,
  relativeVolume,
  type StockRow,
  turnoverOf,
  usdPrice,
} from "@/lib/universe";
import { amount, compact, percent } from "@/lib/utils";

export type SortKey = string;
export type StockColumn = {
  key: SortKey;
  label: string;
  title?: string;
  width: number;
  numeric: boolean;
  value: (row: StockRow) => number | string | null;
  render: (row: StockRow) => ReactNode;
  tint?: (row: StockRow) => string;
};

const text = (
  key: string,
  label: string,
  width: number,
  value: (row: StockRow) => string | null,
): StockColumn => ({
  key,
  label,
  width,
  numeric: false,
  value,
  render: (row) => value(row) ?? "—",
});
const figure = (
  key: string,
  label: string,
  value: (row: StockRow) => number | null,
  format: (value: number | null) => ReactNode,
  options: { width?: number; title?: string } = {},
): StockColumn => ({
  key,
  label,
  title: options.title,
  width: options.width ?? 72,
  numeric: true,
  value,
  render: (row) => format(value(row)),
});
const times = (value: number | null) =>
  value == null ? "—" : `${amount(value)}×`;
const plainPercent = (value: number | null) =>
  value == null ? "—" : `${amount(value)}%`;
const signedPercent = (value: number | null) => <Change value={value} />;

const name: StockColumn = {
  ...text("name", "Company", 140, (row) => row.name),
  render: (row) => <span title={row.name}>{row.name}</span>,
};
const sector = text("sector", "Sector", 130, (row) => row.sector);
const industry: StockColumn = {
  ...text("industry", "Industry", 150, (row) => row.industry),
  render: (row) => (
    <span title={row.industry ?? undefined}>{row.industry ?? "—"}</span>
  ),
};
const exchange = text("exchange", "Exchange", 136, (row) => row.exchange);
const cap = figure("marketCap", "Mkt cap", (row) => row.marketCap, compact, {
  title: "US dollars",
});
const price: StockColumn = {
  ...figure("price", "Price", usdPrice, amount, { width: 96 }),
  render: (row) =>
    row.currency && row.price != null ? (
      <>
        {amount(row.price)} <small className="muted">{row.currency}</small>
      </>
    ) : (
      amount(row.price)
    ),
};
const change = figure("1D", "Day", (row) => row.change, signedPercent, {
  title: "Previous close to last",
});
const volume = figure("volume", "Volume", (row) => row.volume, compact);
const relative = figure("relativeVolume", "Rel vol", relativeVolume, times, {
  title: "Volume over its three-month average",
});
const trailing = figure("trailingPE", "P/E", (row) => row.trailingPE, amount);
const windows = performanceWindows.map(
  (window): StockColumn => ({
    key: window,
    label: window,
    width: 74,
    numeric: true,
    value: (row) => performanceOf(row, window),
    render: (row) => percent(performanceOf(row, window)),
    tint: (row) => heatTone(performanceOf(row, window), heatScale[window]),
  }),
);

export const columnSets = {
  overview: [
    name,
    exchange,
    sector,
    industry,
    cap,
    trailing,
    price,
    change,
    volume,
  ],
  valuation: [
    name,
    sector,
    cap,
    price,
    trailing,
    figure("forwardPE", "Fwd P/E", (row) => row.forwardPE, amount),
    figure("priceToBook", "P/B", (row) => row.priceToBook, amount),
    figure(
      "dividendYield",
      "Yield",
      (row) => row.dividendYield,
      (value) => (value == null ? "—" : `${amount(value)}%`),
    ),
    {
      ...text("earnings", "Earnings", 96, (row) => row.earnings),
      numeric: true,
      render: (row) => dateLabel(row.earnings),
    },
  ],
  growth: [
    name,
    cap,
    figure(
      "revenueGrowth",
      "Rev TTM",
      filterMetrics.revenueGrowth,
      signedPercent,
      { title: "Trailing twelve months against the twelve before" },
    ),
    figure(
      "revenueCagr3y",
      "Rev 3Y",
      filterMetrics.revenueCagr3y,
      signedPercent,
      { title: "Compound yearly growth over three fiscal years" },
    ),
    figure("epsGrowth", "EPS", filterMetrics.epsGrowth, signedPercent, {
      title: "Diluted, trailing twelve months",
    }),
    figure("grossMargin", "Gross", filterMetrics.grossMargin, plainPercent, {
      title: "Gross margin",
    }),
    figure(
      "operatingMargin",
      "Oper.",
      filterMetrics.operatingMargin,
      plainPercent,
      { title: "Operating margin" },
    ),
    figure("netMargin", "Net", filterMetrics.netMargin, plainPercent, {
      title: "Net margin",
    }),
    figure("fcfMargin", "FCF", filterMetrics.fcfMargin, plainPercent, {
      title: "Free cash flow margin",
    }),
  ],
  quality: [
    name,
    cap,
    figure(
      "returnOnEquity",
      "ROE",
      filterMetrics.returnOnEquity,
      plainPercent,
      { title: "Return on equity" },
    ),
    figure(
      "returnOnCapital",
      "ROIC",
      filterMetrics.returnOnCapital,
      plainPercent,
      { title: "Return on capital" },
    ),
    figure("debtToEquity", "Debt/eq", filterMetrics.debtToEquity, times, {
      title: "Debt to equity",
    }),
    figure("currentRatio", "Current", filterMetrics.currentRatio, times, {
      title: "Current assets over current liabilities",
    }),
    figure(
      "shareCountChange",
      "Shares",
      filterMetrics.shareCountChange,
      signedPercent,
      { title: "Change in diluted shares over a year" },
    ),
    figure("fcfYield", "FCF yield", filterMetrics.fcfYield, plainPercent, {
      title: "Free cash flow over market cap",
    }),
    figure("priceToSales", "P/S", filterMetrics.priceToSales, times, {
      title: "Market cap over trailing revenue",
    }),
  ],
  performance: [name, cap, price, ...windows],
  technical: [
    name,
    price,
    change,
    figure("average50", "vs 50D", fromAverage50, signedPercent, {
      title: "Price against its 50-day average",
    }),
    figure("average200", "vs 200D", fromAverage200, signedPercent, {
      title: "Price against its 200-day average",
    }),
    figure("high52", "52W high", fromHigh, signedPercent, {
      title: "Distance from the 52-week high",
    }),
    figure("low52", "52W low", fromLow, signedPercent, {
      title: "Distance from the 52-week low",
    }),
    figure(
      "position",
      "52W range",
      rangePosition,
      (value) =>
        value == null ? (
          "—"
        ) : (
          <span
            className="range-bar"
            title={`${value.toFixed(0)}% of the 52-week range`}
          >
            <i style={{ left: `${Math.min(100, Math.max(0, value))}%` }} />
          </span>
        ),
      { title: "Position in the 52-week range, low to high" },
    ),
  ],
  volume: [
    name,
    price,
    change,
    volume,
    relative,
    figure("averageVolume", "Avg 3M", (row) => row.averageVolume, compact),
    figure(
      "averageVolume10d",
      "Avg 10D",
      (row) => row.averageVolume10d,
      compact,
    ),
    figure("turnover", "Turnover", turnoverOf, compact, {
      title: "Volume × last price, USD",
    }),
  ],
} satisfies Record<string, StockColumn[]>;
export type ColumnSet = keyof typeof columnSets;
export const columnSetOptions = [
  ["overview", "Overview"],
  ["valuation", "Valuation"],
  ["growth", "Growth"],
  ["quality", "Quality"],
  ["performance", "Performance"],
  ["technical", "Technical"],
  ["volume", "Volume"],
] as const satisfies readonly (readonly [ColumnSet, string])[];

const symbol = text("symbol", "Ticker", 96, (row) => row.symbol);
const everyColumn = new Map<SortKey, StockColumn>(
  [symbol, exchange, ...Object.values(columnSets).flat()].map((column) => [
    column.key,
    column,
  ]),
);

export type StockSort = { key: SortKey; dir: "asc" | "desc" };
export const byMarketCap: StockSort = { key: "marketCap", dir: "desc" };

export const nextSort = (current: StockSort, key: SortKey): StockSort =>
  current.key === key
    ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
    : { key, dir: everyColumn.get(key)?.numeric ? "desc" : "asc" };

/** Sorted copy; rows without the figure go last in either direction. */
export function sortStocks(rows: StockRow[], sort: StockSort) {
  const read = everyColumn.get(sort.key)?.value;
  if (!read) return rows;
  const factor = sort.dir === "asc" ? 1 : -1;
  return rows
    .map((row) => ({ row, value: read(row) }))
    .sort((a, b) => {
      if (a.value == null || b.value == null)
        return a.value == null ? (b.value == null ? 0 : 1) : -1;
      if (typeof a.value === "number" && typeof b.value === "number")
        return (a.value - b.value) * factor;
      return a.value < b.value ? -factor : a.value > b.value ? factor : 0;
    })
    .map((item) => item.row);
}

/** Every figure in the table, unrounded and unformatted. */
export const stockCsv = (rows: StockRow[]) =>
  rows.map((row) =>
    Object.fromEntries(
      [...everyColumn.values()].flatMap((column) =>
        column.key === "price"
          ? [
              ["price", row.price],
              ["currency", row.currency ?? "USD"],
              ["priceUsd", usdPrice(row)],
            ]
          : [
              [
                column.key === "1D" ? "change1D" : column.key,
                column.value(row),
              ],
            ],
      ),
    ),
  );
