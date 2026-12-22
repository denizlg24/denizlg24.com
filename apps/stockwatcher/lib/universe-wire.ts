import { z } from "zod";
import type { StockRow, UniverseSnapshot } from "./universe";

/**
 * The snapshot as columns: about a third of the row form before compression,
 * because no field name repeats and exchange, sector and industry are indexes
 * into a list (-1 is none).
 */
const numbers = z.array(z.number().nullable());
const indexes = z.array(z.number().int().min(-1));
export const packedUniverseSchema = z
  .object({
    minMarketCap: z.number(),
    exchanges: z.array(z.string()),
    sectors: z.array(z.string()),
    industries: z.array(z.string()),
    symbol: z.array(z.string()),
    name: z.array(z.string()),
    exchange: indexes,
    sector: indexes,
    industry: indexes,
    price: numbers,
    change: numbers,
    volume: numbers,
    averageVolume: numbers,
    averageVolume10d: numbers,
    marketCap: numbers,
    trailingPE: numbers,
    forwardPE: numbers,
    priceToBook: numbers,
    dividendYield: numbers,
    high52: numbers,
    low52: numbers,
    average50: numbers,
    average200: numbers,
    earnings: z.array(z.string().nullable()),
    w1: numbers,
    m1: numbers,
    m3: numbers,
    m6: numbers,
    ytd: numbers,
    y1: numbers,
  })
  .refine(
    ({ minMarketCap: _, exchanges, sectors, industries, symbol, ...rest }) =>
      Object.values(rest).every((column) => column.length === symbol.length),
    "Universe columns differ in length.",
  );
export type PackedUniverse = z.infer<typeof packedUniverseSchema>;

const round = (value: number | null, digits: number) =>
  value == null ? null : Number(value.toFixed(digits));

function dictionary(values: (string | null)[]) {
  const list = [
    ...new Set(values.filter((value): value is string => value != null)),
  ].sort();
  const position = new Map(list.map((value, index) => [value, index]));
  return {
    list,
    index: values.map((value) =>
      value == null ? -1 : (position.get(value) ?? -1),
    ),
  };
}

export function packUniverse({
  rows,
  minMarketCap,
}: UniverseSnapshot): PackedUniverse {
  const exchanges = dictionary(rows.map((row) => row.exchange));
  const sectors = dictionary(rows.map((row) => row.sector));
  const industries = dictionary(rows.map((row) => row.industry));
  const column = (read: (row: StockRow) => number | null, digits: number) =>
    rows.map((row) => round(read(row), digits));
  return {
    minMarketCap,
    exchanges: exchanges.list,
    sectors: sectors.list,
    industries: industries.list,
    symbol: rows.map((row) => row.symbol),
    name: rows.map((row) => row.name),
    exchange: exchanges.index,
    sector: sectors.index,
    industry: industries.index,
    price: column((row) => row.price, 4),
    change: column((row) => row.change, 3),
    volume: column((row) => row.volume, 0),
    averageVolume: column((row) => row.averageVolume, 0),
    averageVolume10d: column((row) => row.averageVolume10d, 0),
    marketCap: column((row) => row.marketCap, 0),
    trailingPE: column((row) => row.trailingPE, 3),
    forwardPE: column((row) => row.forwardPE, 3),
    priceToBook: column((row) => row.priceToBook, 3),
    dividendYield: column((row) => row.dividendYield, 3),
    high52: column((row) => row.high52, 4),
    low52: column((row) => row.low52, 4),
    average50: column((row) => row.average50, 4),
    average200: column((row) => row.average200, 4),
    earnings: rows.map((row) => row.earnings),
    w1: column((row) => row.performance["1W"], 3),
    m1: column((row) => row.performance["1M"], 3),
    m3: column((row) => row.performance["3M"], 3),
    m6: column((row) => row.performance["6M"], 3),
    ytd: column((row) => row.performance.YTD, 3),
    y1: column((row) => row.performance["1Y"], 3),
  };
}

export function unpackUniverse(packed: PackedUniverse): UniverseSnapshot {
  return {
    minMarketCap: packed.minMarketCap,
    rows: packed.symbol.map((symbol, i) => ({
      symbol,
      name: packed.name[i],
      exchange: packed.exchanges[packed.exchange[i]] ?? "",
      sector: packed.sectors[packed.sector[i]] ?? null,
      industry: packed.industries[packed.industry[i]] ?? null,
      price: packed.price[i],
      change: packed.change[i],
      volume: packed.volume[i],
      averageVolume: packed.averageVolume[i],
      averageVolume10d: packed.averageVolume10d[i],
      marketCap: packed.marketCap[i],
      trailingPE: packed.trailingPE[i],
      forwardPE: packed.forwardPE[i],
      priceToBook: packed.priceToBook[i],
      dividendYield: packed.dividendYield[i],
      high52: packed.high52[i],
      low52: packed.low52[i],
      average50: packed.average50[i],
      average200: packed.average200[i],
      earnings: packed.earnings[i],
      performance: {
        "1W": packed.w1[i],
        "1M": packed.m1[i],
        "3M": packed.m3[i],
        "6M": packed.m6[i],
        YTD: packed.ytd[i],
        "1Y": packed.y1[i],
      },
    })),
  };
}

export const packedResultSchema = z.object({
  data: packedUniverseSchema,
  source: z.string(),
  asOf: z.string().nullable(),
  fetchedAt: z.number(),
  stale: z.boolean(),
});
export type PackedResult = z.infer<typeof packedResultSchema>;
