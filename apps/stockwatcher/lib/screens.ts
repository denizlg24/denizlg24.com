import { z } from "zod";
import { yahooSector } from "./sectors";
import {
  applyUniverse,
  parseAmount,
  performanceOf,
  rangePosition,
  type StockRow,
  searchStocks,
  turnoverOf,
  universeFilterSchema,
} from "./universe";

export const screenLookbacks = {
  "1W": 7,
  "1M": 30,
  "3M": 91,
  "6M": 182,
  YTD: 0,
  "1Y": 365,
} as const;
export type Lookback = keyof typeof screenLookbacks;
export const lookbackKeys = Object.keys(screenLookbacks) as [
  Lookback,
  ...Lookback[],
];
const rangeSchema = z.tuple([z.string().max(20), z.string().max(20)]);
export type Range = z.infer<typeof rangeSchema>;
export const screenSchema = z.object({
  name: z.string().max(80),
  sectors: z.array(z.string().max(60)).max(20),
  query: z.string().max(80),
  price: rangeSchema,
  day: rangeSchema,
  period: rangeSchema,
  position: rangeSchema,
  turnover: z.string().max(20),
  lookback: z.enum(lookbackKeys),
  /** Size, volume and valuation bounds on top; absent on screens saved before they existed. */
  filter: universeFilterSchema.optional(),
});
export type Screen = z.infer<typeof screenSchema>;

/** A bound still being typed (`-`, `1x`) does not filter. */
const within = (value: number | null, [low, high]: Range) => {
  const min = parseAmount(low) ?? null;
  const max = parseAmount(high) ?? null;
  if (min == null && max == null) return true;
  return (
    value != null &&
    (min == null || value >= min) &&
    (max == null || value <= max)
  );
};

/**
 * The rows a screen keeps. Screens saved when it ran on the S&P 500 name GICS
 * sectors, so those are read as the Yahoo sectors the universe uses.
 */
export function runScreen(rows: StockRow[], screen: Screen): StockRow[] {
  const sectors = new Set(screen.sectors.map(yahooSector));
  const base = screen.filter ? applyUniverse(rows, screen.filter) : rows;
  return searchStocks(
    base.filter(
      (row) =>
        (!sectors.size || (row.sector != null && sectors.has(row.sector))) &&
        within(row.price, screen.price) &&
        within(row.change, screen.day) &&
        within(performanceOf(row, screen.lookback), screen.period) &&
        within(rangePosition(row), screen.position) &&
        within(turnoverOf(row), [screen.turnover, ""]),
    ),
    screen.query,
  );
}
