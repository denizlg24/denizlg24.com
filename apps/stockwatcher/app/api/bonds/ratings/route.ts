import { currentUser, json } from "@/lib/auth";
import {
  type BondRating,
  fundRating,
  topHoldingsShape,
} from "@/lib/bond-ratings";
import { relayDataset } from "@/lib/relay-datasets";
import { symbolPattern } from "@/lib/universes";

const MAX_SYMBOLS = 30;

/**
 * Average credit quality of bond funds, from the holdings breakdown Yahoo
 * publishes (Morningstar's letter buckets). The relay keeps each answer six
 * hours: the breakdown moves with monthly fund reports, not prices.
 */
export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view bond data." }, 401);
  const symbols = [
    ...new Set(
      (new URL(request.url).searchParams.get("symbols") ?? "")
        .toUpperCase()
        .split(",")
        .filter(Boolean),
    ),
  ];
  if (
    !symbols.length ||
    symbols.length > MAX_SYMBOLS ||
    symbols.some((symbol) => !symbolPattern.test(symbol))
  )
    return json({ error: `Choose 1 to ${MAX_SYMBOLS} symbols.` }, 400);
  const results = await Promise.allSettled(
    symbols.map(async (symbol) => {
      const summary = await relayDataset(
        "yahoo.summary",
        { symbol, modules: "topHoldings", ttl: 21_600 },
        topHoldingsShape,
      );
      return fundRating(symbol, summary.data);
    }),
  );
  const ratings = results.flatMap((result): BondRating[] =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
  return json({
    ratings,
    source: "Yahoo Finance fund holdings (Morningstar credit buckets)",
    fetchedAt: new Date().toISOString(),
  });
}
