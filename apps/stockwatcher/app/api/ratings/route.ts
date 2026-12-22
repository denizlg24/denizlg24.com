import { currentUser, json } from "@/lib/auth";
import { MAX_RATING_SYMBOLS } from "@/lib/debt-ratings";
import { ratingSummaries } from "@/lib/rating-lookup";
import { symbolPattern } from "@/lib/universes";

/**
 * One debt rating per symbol, `null` where none is known. `pending` lists
 * the issuers whose filings are still being read.
 */
export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view debt ratings." }, 401);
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
    symbols.length > MAX_RATING_SYMBOLS ||
    symbols.some((symbol) => !symbolPattern.test(symbol))
  )
    return json({ error: `Choose 1 to ${MAX_RATING_SYMBOLS} symbols.` }, 400);
  return json(await ratingSummaries(symbols));
}
