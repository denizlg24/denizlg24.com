import "server-only";
import constituents from "@/data/sp500.json";
import { readExtract, writeExtract } from "./db";
import {
  type BenchmarkSectors,
  benchmarkSectorsSchema,
} from "./portfolio-analytics";
import { relay } from "./relay-data";

/** GICS sector names in the constituent file → Yahoo's, which holdings use. */
const yahooSector: Record<string, string> = {
  "Information Technology": "Technology",
  "Health Care": "Healthcare",
  Financials: "Financial Services",
  "Consumer Discretionary": "Consumer Cyclical",
  "Consumer Staples": "Consumer Defensive",
  Materials: "Basic Materials",
};

let pending: Promise<BenchmarkSectors> | null = null;

async function compute(day: string): Promise<BenchmarkSectors> {
  const caps = new Map<string, number>();
  let priced = 0;
  const queue = [...constituents];
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const cap = await relay
        .instrument(item.symbol)
        .then((found) => found.profile.marketCap ?? null)
        .catch(() => null);
      if (!cap) continue;
      priced += 1;
      const sector = yahooSector[item.sector] ?? item.sector;
      caps.set(sector, (caps.get(sector) ?? 0) + cap);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  const total = [...caps.values()].reduce((sum, value) => sum + value, 0);
  if (!total || priced < constituents.length * 0.8)
    throw new Error("S&P 500 market caps are unavailable right now.");
  return {
    benchmark: "S&P 500",
    asOf: day,
    constituents: priced,
    weights: Object.fromEntries(
      [...caps].map(([sector, cap]) => [sector, (cap / total) * 100]),
    ),
  };
}

/**
 * Cap-weighted sector weights of the S&P 500, from each constituent's market
 * cap. Computed at most once a day and shared through the extract cache.
 */
export async function sp500Sectors(): Promise<BenchmarkSectors> {
  const day = new Date().toISOString().slice(0, 10);
  const key = `bench:sp500:sectors:${day}`;
  const cached = benchmarkSectorsSchema.safeParse(await readExtract(key));
  if (cached.success) return cached.data;
  pending ??= compute(day)
    .then(async (result) => {
      await writeExtract(key, result);
      return result;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
