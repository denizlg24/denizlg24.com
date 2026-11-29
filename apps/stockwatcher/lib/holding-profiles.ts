import "server-only";
import constituents from "@/data/sp500.json";
import type { HoldingProfile } from "./portfolio-analytics";
import { relay } from "./relay-data";

const sp500 = new Map(constituents.map((item) => [item.symbol, item.sector]));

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
  const list = await Promise.all(
    [...new Set(symbols)].slice(0, 60).map(holdingProfile),
  );
  return new Map(list.map((item) => [item.symbol, item]));
}
