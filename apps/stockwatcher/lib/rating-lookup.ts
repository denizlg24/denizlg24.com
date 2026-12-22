import "server-only";
import { z } from "zod";
import type { DebtRatings } from "./alt/market/finviz-types";
import { AltUnavailable } from "./alt/types";
import { fundRating, topHoldingsShape } from "./bond-ratings";
import {
  hasIssuer,
  type RatingSummary,
  type RatingsResponse,
  ratingSummarySchema,
  summarizeRating,
} from "./debt-ratings";
import { mapLimit } from "./pool";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";

const HOUR = 3_600_000;
const entry = z.object({ rating: ratingSummarySchema.nullable() });

export const debtRatings = (symbol: string) =>
  relayDataset<DebtRatings>("ratings.issuer", { symbol });

async function lookup(symbol: string): Promise<RatingSummary | null> {
  if (!hasIssuer(symbol)) return null;
  const { rating } = await remember({
    key: `rating:v1:${symbol}`,
    ttlMs: 24 * HOUR,
    ttlFor: (value) => (value.rating ? 24 : 6) * HOUR,
    schema: entry,
    load: async () => {
      try {
        return { rating: summarizeRating((await debtRatings(symbol)).data) };
      } catch (error) {
        // "This issuer has none" is an answer worth keeping; an outage is not.
        if (error instanceof AltUnavailable && !error.transient)
          return { rating: null };
        throw error;
      }
    },
  });
  return rating;
}

/**
 * Ratings for many issuers, four at a time. A first read goes through the
 * company's filings and can take a while, so symbols not answered within
 * `waitMs` come back as pending; they keep loading into the cache.
 */
export async function ratingSummaries(
  symbols: string[],
  waitMs = 20_000,
): Promise<RatingsResponse> {
  const ratings: RatingsResponse["ratings"] = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const all = mapLimit(symbols, 4, async (symbol) => {
    ratings[symbol] = await lookup(symbol).catch(() => null);
  });
  await Promise.race([
    all,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
  const answered = { ...ratings };
  return {
    ratings: answered,
    pending: symbols.filter((symbol) => !(symbol in answered)),
  };
}

/** A bond fund's average credit quality; null for anything holding no rated bonds. */
export async function fundCredit(symbol: string) {
  const summary = await relayDataset(
    "yahoo.summary",
    { symbol, modules: "topHoldings", ttl: 21_600 },
    topHoldingsShape,
  );
  return fundRating(symbol, summary.data);
}
