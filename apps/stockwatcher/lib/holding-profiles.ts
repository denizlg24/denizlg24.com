import "server-only";
import constituents from "@/data/sp500.json";
import type { HoldingProfile } from "./portfolio-analytics";
import { relay } from "./relay-data";
import { yahooSector } from "./sectors";

const sp500 = new Map(
  constituents.map((item) => [item.symbol, yahooSector(item.sector)]),
);

async function settle<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch {
    return null;
  }
}

export async function holdingProfile(symbol: string): Promise<HoldingProfile> {
  const [instrument, stats, earnings] = await Promise.all([
    settle(relay.instrument(symbol)),
    settle(relay.stats(symbol)),
    settle(relay.earnings(symbol)),
  ]);
  return {
    symbol,
    name: instrument?.symbol.name ?? null,
    assetType: instrument?.symbol.assetType ?? null,
    sector: instrument?.profile.sector ?? sp500.get(symbol) ?? null,
    industry: instrument?.profile.industry ?? null,
    country: instrument?.profile.country ?? null,
    marketCap:
      stats?.valuation.marketCap ?? instrument?.profile.marketCap ?? null,
    beta: stats?.trading.beta ?? null,
    forwardPE: stats?.valuation.forwardPE ?? null,
    dividendYield: stats?.dividends.dividendYield ?? null,
    exDividendDate: stats?.dividends.exDividendDate ?? null,
    high52: stats?.trading.fiftyTwoWeekHigh ?? null,
    low52: stats?.trading.fiftyTwoWeekLow ?? null,
    average50: stats?.trading.fiftyDayAverage ?? null,
    average200: stats?.trading.twoHundredDayAverage ?? null,
    shortPercentOfFloat: stats?.trading.shortPercentOfFloat ?? null,
    nextEarnings: earnings?.next
      ? { date: earnings.next.date, epsEstimate: earnings.next.epsEstimate }
      : null,
    lastSurprise: earnings?.history[0]?.surprisePercent ?? null,
  };
}

export async function holdingProfiles(
  symbols: string[],
): Promise<Map<string, HoldingProfile>> {
  // Every symbol gets a profile; the pool only bounds concurrent relay calls.
  const queue = [...new Set(symbols)];
  const out = new Map<string, HoldingProfile>();
  async function worker() {
    for (let symbol = queue.shift(); symbol; symbol = queue.shift())
      out.set(symbol, await holdingProfile(symbol));
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  return out;
}
