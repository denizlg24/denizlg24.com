import { z } from "zod";
import { type FundFilter, type FundKind, fundFields } from "./fund-filter";
import { stockRowSchema } from "./universe";

export { type FundKind, fundKinds } from "./fund-filter";

/** One fund at its busiest listing, from the relay's `universe.funds` or `universe.funds.us`. */
const fundRowSchema = stockRowSchema
  .pick({
    symbol: true,
    name: true,
    exchange: true,
    price: true,
    change: true,
    volume: true,
    averageVolume: true,
    dividendYield: true,
    performance: true,
  })
  .extend({
    currency: z.string(),
    /** USD for one unit of `currency`. */
    rate: z.number(),
    /** Yearly cost in percent, when Yahoo knows it. */
    expenseRatio: z.number().nullable(),
    /** USD a day over three months, on every listing together. */
    turnover: z.number(),
    /** Fund size in USD; in Europe that of the share class on Xetra. */
    assets: z.number().nullish(),
    /** Morningstar's for US funds, else read from the name by `lib/fund-class`. */
    category: z.string().nullish(),
    categoryEstimated: z.boolean().optional(),
    /** The issuer. */
    family: z.string().nullish(),
    income: z.enum(["distributing", "accumulating"]).nullish(),
    /** Has listed options; null outside the US. */
    optionable: z.boolean().nullish(),
    /** Over the year before, and the yearly pace over three years; percent. */
    dividendGrowth: z.number().nullish(),
    dividendGrowth3Y: z.number().nullish(),
    /** Price change in percent, not annualised. */
    return3Y: z.number().nullish(),
    return5Y: z.number().nullish(),
    /** The month flows run to, 2026-07; US funds only. */
    flowMonth: z.string().nullish(),
    /** Net flows in percent of net assets. */
    flow3M: z.number().nullish(),
    flow1Y: z.number().nullish(),
    high52: z.number().nullish(),
    low52: z.number().nullish(),
    average50: z.number().nullish(),
    average200: z.number().nullish(),
    /** First day it traded, YYYY-MM-DD. */
    listed: z.string().nullish(),
    listings: z.array(
      z.object({
        symbol: z.string(),
        exchange: z.string(),
        currency: z.string(),
      }),
    ),
  });
export type FundRow = z.infer<typeof fundRowSchema>;
export const fundSnapshotSchema = z.object({
  rows: z.array(fundRowSchema),
  minTurnover: z.number(),
  /** Funds whose category is still being read; more will have one next time. */
  uncategorised: z.number().optional(),
});
export const fundResultSchema = z.object({
  data: fundSnapshotSchema,
  source: z.string(),
  asOf: z.string().nullable(),
  fetchedAt: z.number(),
  stale: z.boolean(),
});
export type FundResult = z.infer<typeof fundResultSchema>;

export const fundRegions = ["us", "europe"] as const;
export type FundRegion = (typeof fundRegions)[number];

const patterns: readonly (readonly [FundKind, RegExp])[] = [
  [
    "leveraged",
    /(^|[\s(+-])\d+(\.\d+)?x\b|leverag|inverse|\bbear\b|(?<!ultra.?)\bshort(dax|mdax)?\b(?!.{0,3}(dur|term|mat|dated))|\bproshares.*\bultra/i,
  ],
  [
    "crypto",
    /^(?!.*(blockchain|equity|innovators|miners)).*(bitcoin|ethereum|crypto|solana|\bxrp\b)/i,
  ],
  [
    "bond",
    /bond|treasur|gilt|\bgovt?\b|government|\bcorp\b|corporate|credit|aggregate|high yield (?!equity|dividend)|t-bill|floating rate|overnight|money market|\bcash\b|\bclo\b|\bbunds?\b|pfandbrief|sovereign|maturity|€str|sofr|\bmuni(cipal)?s?\b|fixed income|mortgage|\btips\b|\bloans?\b|preferred|\bultra.?short\b.*income/i,
  ],
  [
    "commodity",
    /physical|\bgold\b(?! miners)|\bsilver\b(?! miners)|platinum|palladium|commodit|crude|natural gas|\betc\b|\boil fund\b/i,
  ],
];
/** Yahoo files no category for these funds, so their names say what they hold. */
export const fundKind = (name: string): FundKind =>
  patterns.find(([, pattern]) => pattern.test(name))?.[0] ?? "equity";

/** The funds a filter keeps; one without the figure a bound needs is out. */
export function applyFunds(
  rows: FundRow[],
  filter: FundFilter,
  now = Date.now(),
): FundRow[] {
  const bounded = fundFields.flatMap(({ key, read }) => {
    const { min, max } = filter[key];
    return min == null && max == null ? [] : [{ read, min, max }];
  });
  const named = (wanted: string[], value: string | null | undefined) =>
    !wanted.length || (value != null && wanted.includes(value));
  return rows.filter(
    (row) =>
      named(filter.categories, row.category) &&
      named(filter.families, row.family) &&
      named(filter.income, row.income) &&
      named(
        filter.options,
        row.optionable == null ? null : row.optionable ? "listed" : "none",
      ) &&
      (!filter.kinds.length || filter.kinds.includes(fundKind(row.name))) &&
      (!filter.exchanges.length ||
        row.listings.some((item) =>
          filter.exchanges.includes(item.exchange),
        )) &&
      bounded.every(({ read, min, max }) => {
        const figure = read(row, now);
        // 90 of 100 computes as -9.999999999999998%, which would miss a -10 bound.
        const value = figure == null ? null : Number(figure.toPrecision(12));
        return (
          value != null &&
          (min == null || value >= min) &&
          (max == null || value <= max)
        );
      }),
  );
}

/** Every word of the query in the name, or the start of any listing's ticker. Commas make it a list of tickers. */
export function searchFunds(rows: FundRow[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  if (query.includes(",")) {
    const codes = new Set(
      query
        .toUpperCase()
        .split(/[\s,]+/)
        .filter(Boolean),
    );
    return rows.filter((row) =>
      row.listings.some((listing) => codes.has(listing.symbol)),
    );
  }
  const code = query.trim().toUpperCase();
  return rows.filter((row) => {
    const name = row.name.toLowerCase();
    return (
      words.every((word) => name.includes(word)) ||
      row.listings.some((listing) => listing.symbol.startsWith(code))
    );
  });
}
