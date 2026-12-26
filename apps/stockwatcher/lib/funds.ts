import { z } from "zod";
import { stockRowSchema } from "./universe";

/** One European fund at its busiest listing, from the relay's `universe.funds`. */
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
});
export const fundResultSchema = z.object({
  data: fundSnapshotSchema,
  source: z.string(),
  asOf: z.string().nullable(),
  fetchedAt: z.number(),
  stale: z.boolean(),
});
export type FundResult = z.infer<typeof fundResultSchema>;

export const fundKinds = {
  equity: "Shares",
  bond: "Bonds",
  commodity: "Commodities",
  crypto: "Crypto",
  leveraged: "Leveraged & short",
} as const;
export type FundKind = keyof typeof fundKinds;

const patterns: readonly (readonly [FundKind, RegExp])[] = [
  [
    "leveraged",
    /(^|[\s(+-])\d+(\.\d+)?x\b|leverag|inverse|\bbear\b|\bshort(dax|mdax)?\b(?!.{0,3}(dur|term|mat|dated))/i,
  ],
  [
    "crypto",
    /^(?!.*(blockchain|equity|innovators|miners)).*(bitcoin|ethereum|crypto|solana|\bxrp\b)/i,
  ],
  [
    "bond",
    /bond|treasur|gilt|\bgovt?\b|government|\bcorp\b|corporate|credit|aggregate|high yield (?!equity|dividend)|t-bill|floating rate|overnight|money market|\bcash\b|\bclo\b|\bbunds?\b|pfandbrief|sovereign|maturity|€str|sofr/i,
  ],
  [
    "commodity",
    /physical|\bgold\b(?! miners)|\bsilver\b(?! miners)|platinum|palladium|commodit|crude|natural gas|\betc\b/i,
  ],
];
/** Yahoo files no category for these funds, so their names say what they hold. */
export const fundKind = (name: string): FundKind =>
  patterns.find(([, pattern]) => pattern.test(name))?.[0] ?? "equity";

/** Every word of the query in the name, or the start of any listing's ticker. */
export function searchFunds(rows: FundRow[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  const code = query.trim().toUpperCase();
  return rows.filter((row) => {
    const name = row.name.toLowerCase();
    return (
      words.every((word) => name.includes(word)) ||
      row.listings.some((listing) => listing.symbol.startsWith(code))
    );
  });
}
