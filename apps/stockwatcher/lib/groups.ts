import type { GroupBoard } from "./alt/macro/types";

export const groupKinds = [
  ["sector", "Sectors"],
  ["industry", "Industries"],
  ["country", "Countries"],
  ["capitalization", "Company size"],
] as const;
export type GroupKind = (typeof groupKinds)[number][0];

export type MetricFormat = "money" | "percent" | "multiple" | "count" | "score";
export type Metric = {
  /** The column's name at Finviz. */
  key: string;
  label: string;
  hint?: string;
  format: MetricFormat;
  /** The move that gets the strongest tint, for returns only. */
  heat?: number;
};

const metric = (
  key: string,
  label: string,
  format: MetricFormat,
  extra: Pick<Metric, "hint" | "heat"> = {},
): Metric => ({ key, label, format, ...extra });

export const metrics = [
  metric("Stocks", "Stocks", "count"),
  metric("Market Cap", "Market cap", "money"),
  metric("Change %", "Today", "percent", { heat: 2 }),
  metric("Perf Week", "1W", "percent", { heat: 4 }),
  metric("Perf Month", "1M", "percent", { heat: 8 }),
  metric("Perf Quart", "3M", "percent", { heat: 15 }),
  metric("Perf Half", "6M", "percent", { heat: 20 }),
  metric("Perf YTD", "YTD", "percent", { heat: 25 }),
  metric("Perf Year", "1Y", "percent", { heat: 35 }),
  metric("Rel Volume", "Relative volume", "multiple", {
    hint: "Today's volume over the three-month average",
  }),
  metric("Dividend", "Dividend yield", "percent"),
  metric("P/E", "P/E", "multiple"),
  metric("Fwd P/E", "Forward P/E", "multiple"),
  metric("PEG", "PEG", "multiple", {
    hint: "P/E over expected earnings growth",
  }),
  metric("P/S", "P/S", "multiple"),
  metric("P/B", "P/B", "multiple"),
  metric("P/FCF", "P/FCF", "multiple", { hint: "Price to free cash flow" }),
  metric("EPS past 5Y", "EPS past 5Y", "percent"),
  metric("EPS next 5Y", "EPS next 5Y", "percent", {
    hint: "Growth a year, by analysts' estimates",
  }),
  metric("Sales past 5Y", "Sales past 5Y", "percent"),
  metric("ROA", "ROA", "percent"),
  metric("ROE", "ROE", "percent"),
  metric("ROIC", "ROIC", "percent", { hint: "Return on invested capital" }),
  metric("Gross M", "Gross margin", "percent"),
  metric("Oper M", "Operating margin", "percent"),
  metric("Profit M", "Net margin", "percent"),
  metric("Debt/Eq", "Debt / equity", "multiple"),
  metric("Curr R", "Current ratio", "multiple"),
  metric("Float Short", "Float short", "percent"),
  metric("Recom", "Analyst rating", "score", {
    hint: "1 is strong buy, 5 is strong sell",
  }),
];
const byKey = new Map(metrics.map((item) => [item.key, item]));
export const metricOf = (key: string) => byKey.get(key) ?? metrics[0];

export const groupViews = [
  ["performance", "Performance"],
  ["overview", "Overview"],
  ["valuation", "Valuation"],
  ["financial", "Financial"],
] as const;
export type GroupView = (typeof groupViews)[number][0];
export const viewColumns: Record<GroupView, string[]> = {
  performance: [
    "Change %",
    "Perf Week",
    "Perf Month",
    "Perf Quart",
    "Perf Half",
    "Perf YTD",
    "Perf Year",
    "Rel Volume",
  ],
  overview: [
    "Market Cap",
    "Stocks",
    "Fwd P/E",
    "Dividend",
    "EPS next 5Y",
    "Float Short",
    "Recom",
    "Change %",
  ],
  valuation: [
    "Market Cap",
    "P/E",
    "Fwd P/E",
    "PEG",
    "P/S",
    "P/B",
    "P/FCF",
    "EPS past 5Y",
    "EPS next 5Y",
    "Sales past 5Y",
  ],
  financial: [
    "Market Cap",
    "ROE",
    "ROIC",
    "ROA",
    "Gross M",
    "Oper M",
    "Profit M",
    "Debt/Eq",
    "Curr R",
    "Dividend",
  ],
};
export const viewSort: Record<GroupView, string> = {
  performance: "Perf Month",
  overview: "Market Cap",
  valuation: "Fwd P/E",
  financial: "ROIC",
};
/** Finviz's own page for each table. */
export const finvizGroups = (kind: GroupKind, view: GroupView) => {
  const pages: Record<GroupView, number> = {
    overview: 110,
    valuation: 120,
    performance: 140,
    financial: 160,
  };
  return `https://finviz.com/groups?g=${kind}&v=${pages[view]}&o=name`;
};

export const maps = [
  {
    key: "value",
    label: "Price against growth",
    x: "EPS next 5Y",
    y: "Fwd P/E",
  },
  {
    key: "momentum",
    label: "This month against the year",
    x: "Perf Year",
    y: "Perf Month",
  },
  {
    key: "quality",
    label: "Price against returns on capital",
    x: "ROIC",
    y: "P/FCF",
  },
  {
    key: "short",
    label: "Short interest against the quarter",
    x: "Perf Quart",
    y: "Float Short",
  },
] as const;

export type GroupRow = GroupBoard["rows"][number];

/** Each value's place among the others, 0 for the lowest and 1 for the highest. */
export function ranks(rows: GroupRow[], key: string) {
  const known = rows
    .flatMap((row) => {
      const value = row.values[key];
      return value == null ? [] : [{ name: row.name, value }];
    })
    .sort((a, b) => a.value - b.value);
  const places = new Map<string, number>();
  for (const { name, value } of known)
    places.set(
      name,
      known.length > 1
        ? known.findIndex((item) => item.value === value) / (known.length - 1)
        : 0.5,
    );
  return places;
}

export const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The axis for one metric, without the few outliers that would squash the rest. */
export function robustDomain(values: number[]): [number, number] {
  if (!values.length) return [0, 1];
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.round(share * (sorted.length - 1))];
  const spread = at(0.75) - at(0.25) || Math.abs(at(0.5)) || 1;
  const low = Math.max(sorted[0], at(0.25) - 3 * spread);
  const high = Math.min(sorted[sorted.length - 1], at(0.75) + 3 * spread);
  const pad = (high - low || spread) * 0.06;
  return [low - pad, high + pad];
}

type Box = { left: number; right: number; top: number; bottom: number };
/** Names that fit without printing over each other, giving way to the larger group. */
export function readableLabels(
  points: { name: string; x: number; y: number; size: number }[],
  domainX: [number, number],
  domainY: [number, number],
  plot: { width: number; height: number },
) {
  const taken: Box[] = [];
  const shown = new Set<string>();
  for (const point of points.toSorted((a, b) => b.size - a.size)) {
    const across =
      ((point.x - domainX[0]) / (domainX[1] - domainX[0])) * plot.width;
    const down =
      ((domainY[1] - point.y) / (domainY[1] - domainY[0])) * plot.height;
    const half = point.name.length * 3 + 3;
    const box = {
      left: across - half,
      right: across + half,
      top: down - 28,
      bottom: down - 6,
    };
    const clear = taken.every(
      (other) =>
        box.right < other.left ||
        box.left > other.right ||
        box.bottom < other.top ||
        box.top > other.bottom,
    );
    if (!clear || box.left < 0 || box.right > plot.width) continue;
    taken.push(box);
    shown.add(point.name);
  }
  return shown;
}
