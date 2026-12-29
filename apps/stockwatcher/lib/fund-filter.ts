import { z } from "zod";
import type { FundRow } from "./funds";

export const fundKinds = {
  equity: "Shares",
  bond: "Bonds",
  commodity: "Commodities",
  crypto: "Crypto",
  leveraged: "Leveraged & short",
} as const;
export type FundKind = keyof typeof fundKinds;
export const fundKindKeys = Object.keys(fundKinds) as [FundKind, ...FundKind[]];

/** Lists whose values are fixed; the others take the names found in the funds. */
export const fundChoices = {
  kinds: fundKinds,
  income: { distributing: "Paid out", accumulating: "Reinvested" },
  options: { listed: "Has options", none: "No options" },
} as const;

const bound = z.number().finite().nullable().default(null);
const range = z
  .object({ min: bound, max: bound })
  .default({ min: null, max: null });
const names = (length: number, most: number) =>
  z.array(z.string().max(length)).max(most).default([]);

/** What a universe keeps of the ETFs. A null bound or an empty list does not filter. */
export const fundFilterSchema = z.object({
  kinds: z.array(z.enum(fundKindKeys)).max(5).default([]),
  exchanges: names(40, 10),
  income: z
    .array(z.enum(["distributing", "accumulating"]))
    .max(2)
    .default([]),
  options: z
    .array(z.enum(["listed", "none"]))
    .max(2)
    .default([]),
  categories: names(80, 30),
  families: names(80, 30),
  dividendYield: range,
  averageVolume: range,
  turnover: range,
  price: range,
  volume: range,
  relativeVolume: range,
  age: range,
  change: range,
  week: range,
  month: range,
  quarter: range,
  half: range,
  ytd: range,
  year: range,
  fromHigh: range,
  fromLow: range,
  fromAverage50: range,
  fromAverage200: range,
  assets: range,
  expenseRatio: range,
  dividendGrowth: range,
  dividendGrowth3Y: range,
  return3Y: range,
  return5Y: range,
  flow3M: range,
  flow1Y: range,
});
export type FundFilter = z.infer<typeof fundFilterSchema>;
export const anyFund: FundFilter = fundFilterSchema.parse({});

export const fundLists = [
  { key: "kinds", label: "Holds", group: "descriptive" },
  { key: "exchanges", label: "Exchange", group: "descriptive" },
  { key: "income", label: "Income", group: "descriptive" },
  { key: "options", label: "Options", group: "descriptive" },
  { key: "categories", label: "Category", group: "etf" },
  { key: "families", label: "Issuer", group: "etf" },
] as const;
export type FundList = (typeof fundLists)[number]["key"];
export type FundMetric = Exclude<keyof FundFilter, FundList>;

export const fundMetricKeys = [
  "dividendYield",
  "averageVolume",
  "turnover",
  "price",
  "volume",
  "relativeVolume",
  "age",
  "change",
  "week",
  "month",
  "quarter",
  "half",
  "ytd",
  "year",
  "fromHigh",
  "fromLow",
  "fromAverage50",
  "fromAverage200",
  "assets",
  "expenseRatio",
  "dividendGrowth",
  "dividendGrowth3Y",
  "return3Y",
  "return5Y",
  "flow3M",
  "flow1Y",
] as const satisfies readonly FundMetric[];

export const fundGroups = {
  descriptive: "Descriptive",
  technical: "Technical",
  etf: "ETF",
} as const;
export type FundGroup = keyof typeof fundGroups;
export type FundPreset = {
  label: string;
  min: number | null;
  max: number | null;
};

const YEAR_MS = 365.25 * 86_400_000;
const versus = (value: number | null, base: number | null | undefined) =>
  value != null && base ? (value / base - 1) * 100 : null;
const over = (label: string, min: number): FundPreset => ({
  label,
  min,
  max: null,
});
const under = (label: string, max: number): FundPreset => ({
  label,
  min: null,
  max,
});
const moves = (small: number, large: number): readonly FundPreset[] => [
  over("Up", 0),
  under("Down", 0),
  over(`Up ${small}% or more`, small),
  over(`Up ${large}% or more`, large),
  under(`Down ${small}% or more`, -small),
  under(`Down ${large}% or more`, -large),
];
const average: readonly FundPreset[] = [
  over("Price above it", 0),
  under("Price below it", 0),
  over("10% or more above", 10),
  under("10% or more below", -10),
];

const growth: readonly FundPreset[] = [
  over("Growing", 0),
  over("Over 5% a year", 5),
  over("Over 10% a year", 10),
  over("Over 20% a year", 20),
  under("Shrinking", 0),
];
const flows: readonly FundPreset[] = [
  over("Money coming in", 0),
  under("Money going out", 0),
  over("In, over 10%", 10),
  over("In, over 25%", 25),
  under("Out, over 10%", -10),
  under("Out, over 25%", -25),
];

export const fundFields: readonly {
  key: FundMetric;
  label: string;
  unit: "usd" | "shares" | "percent" | "ratio" | "years";
  group: FundGroup;
  read: (row: FundRow, now: number) => number | null;
  presets: readonly FundPreset[];
}[] = [
  {
    key: "dividendYield",
    label: "Dividend yield",
    unit: "percent",
    group: "descriptive",
    read: (row) => row.dividendYield,
    presets: [
      over("Pays one", 0.01),
      over("Over 2%", 2),
      over("Over 4%", 4),
      over("Over 6%", 6),
      over("Over 10%", 10),
    ],
  },
  {
    key: "dividendGrowth",
    label: "Div growth, 1 year",
    unit: "percent",
    group: "descriptive",
    read: (row) => row.dividendGrowth ?? null,
    presets: growth,
  },
  {
    key: "dividendGrowth3Y",
    label: "Div growth, 3 years",
    unit: "percent",
    group: "descriptive",
    read: (row) => row.dividendGrowth3Y ?? null,
    presets: growth,
  },
  {
    key: "averageVolume",
    label: "Avg vol (shares)",
    unit: "shares",
    group: "descriptive",
    read: (row) => row.averageVolume,
    presets: [
      over("Over 50K", 50e3),
      over("Over 100K", 100e3),
      over("Over 500K", 500e3),
      over("Over 1M", 1e6),
      over("Over 5M", 5e6),
    ],
  },
  {
    key: "turnover",
    label: "Avg vol (USD)",
    unit: "usd",
    group: "descriptive",
    read: (row) => row.turnover,
    presets: [
      over("Over $1M", 1e6),
      over("Over $10M", 10e6),
      over("Over $50M", 50e6),
      over("Over $100M", 100e6),
      over("Over $1B", 1e9),
    ],
  },
  {
    key: "price",
    label: "Price",
    unit: "usd",
    group: "descriptive",
    read: (row) => (row.price == null ? null : row.price * row.rate),
    presets: [
      under("Under $10", 10),
      under("Under $50", 50),
      over("Over $10", 10),
      over("Over $50", 50),
      over("Over $100", 100),
    ],
  },
  {
    key: "volume",
    label: "Volume today",
    unit: "shares",
    group: "descriptive",
    read: (row) => row.volume,
    presets: [
      over("Over 50K", 50e3),
      over("Over 500K", 500e3),
      over("Over 1M", 1e6),
      over("Over 10M", 10e6),
    ],
  },
  {
    key: "relativeVolume",
    label: "Relative volume",
    unit: "ratio",
    group: "descriptive",
    read: (row) =>
      row.volume != null && row.averageVolume
        ? row.volume / row.averageVolume
        : null,
    presets: [
      over("Over 1", 1),
      over("Over 1.5", 1.5),
      over("Over 2", 2),
      over("Over 5", 5),
      under("Under 0.5", 0.5),
    ],
  },
  {
    key: "age",
    label: "Listed for",
    unit: "years",
    group: "descriptive",
    read: (row, now) =>
      row.listed ? (now - Date.parse(row.listed)) / YEAR_MS : null,
    presets: [
      under("Under 3 months", 0.25),
      under("Under a year", 1),
      over("Over a year", 1),
      over("Over 3 years", 3),
      over("Over 5 years", 5),
      over("Over 10 years", 10),
    ],
  },
  {
    key: "change",
    label: "Day change",
    unit: "percent",
    group: "technical",
    read: (row) => row.change,
    presets: moves(1, 3),
  },
  {
    key: "week",
    label: "Week",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance["1W"],
    presets: moves(2, 5),
  },
  {
    key: "month",
    label: "Month",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance["1M"],
    presets: moves(5, 10),
  },
  {
    key: "quarter",
    label: "3 months",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance["3M"],
    presets: moves(10, 20),
  },
  {
    key: "half",
    label: "6 months",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance["6M"],
    presets: moves(10, 30),
  },
  {
    key: "ytd",
    label: "Year to date",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance.YTD,
    presets: moves(10, 30),
  },
  {
    key: "year",
    label: "Year",
    unit: "percent",
    group: "technical",
    read: (row) => row.performance["1Y"],
    presets: moves(10, 30),
  },
  {
    key: "return3Y",
    label: "3 years",
    unit: "percent",
    group: "technical",
    read: (row) => row.return3Y ?? null,
    presets: moves(25, 50),
  },
  {
    key: "return5Y",
    label: "5 years",
    unit: "percent",
    group: "technical",
    read: (row) => row.return5Y ?? null,
    presets: moves(50, 100),
  },
  {
    key: "fromHigh",
    label: "52-week high",
    unit: "percent",
    group: "technical",
    read: (row) => versus(row.price, row.high52),
    presets: [
      over("Within 1%", -1),
      over("Within 5%", -5),
      over("Within 10%", -10),
      under("20% or more below", -20),
      under("50% or more below", -50),
    ],
  },
  {
    key: "fromLow",
    label: "52-week low",
    unit: "percent",
    group: "technical",
    read: (row) => versus(row.price, row.low52),
    presets: [
      under("Within 1%", 1),
      under("Within 5%", 5),
      under("Within 10%", 10),
      over("20% or more above", 20),
      over("50% or more above", 50),
    ],
  },
  {
    key: "fromAverage50",
    label: "50-day average",
    unit: "percent",
    group: "technical",
    read: (row) => versus(row.price, row.average50),
    presets: average,
  },
  {
    key: "fromAverage200",
    label: "200-day average",
    unit: "percent",
    group: "technical",
    read: (row) => versus(row.price, row.average200),
    presets: average,
  },
  {
    key: "assets",
    label: "Fund size",
    unit: "usd",
    group: "etf",
    read: (row) => row.assets ?? null,
    presets: [
      over("Over $50M", 50e6),
      over("Over $100M", 100e6),
      over("Over $1B", 1e9),
      over("Over $10B", 10e9),
      over("Over $100B", 100e9),
      under("Under $50M", 50e6),
    ],
  },
  {
    key: "expenseRatio",
    label: "Fee",
    unit: "percent",
    group: "etf",
    read: (row) => row.expenseRatio,
    presets: [
      under("Up to 0.1%", 0.1),
      under("Up to 0.2%", 0.2),
      under("Up to 0.5%", 0.5),
      under("Up to 1%", 1),
      over("1% or more", 1),
    ],
  },
  {
    key: "flow3M",
    label: "Flows, 3 months",
    unit: "percent",
    group: "etf",
    read: (row) => row.flow3M ?? null,
    presets: flows,
  },
  {
    key: "flow1Y",
    label: "Flows, 1 year",
    unit: "percent",
    group: "etf",
    read: (row) => row.flow1Y ?? null,
    presets: flows,
  },
];

/** The criteria in force, as keys. */
export const fundCriteria = (filter: FundFilter): (keyof FundFilter)[] => [
  ...fundLists.map(({ key }) => key).filter((key) => filter[key].length > 0),
  ...fundFields
    .map(({ key }) => key)
    .filter((key) => filter[key].min != null || filter[key].max != null),
];

/** The first bound whose minimum sits above its maximum, if any. */
export const invertedFundRange = (filter: FundFilter) =>
  fundFields.find(({ key }) => {
    const { min, max } = filter[key];
    return min != null && max != null && min > max;
  });
