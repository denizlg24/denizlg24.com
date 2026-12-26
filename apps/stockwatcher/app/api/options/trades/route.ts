import { z } from "zod";
import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { mayReadDataset } from "@/lib/licensed-data";
import type {
  MarketTrades,
  OptionTrades,
  TradeSources,
} from "@/lib/option-trades";
import { contractPattern } from "@/lib/options-history";
import { relayDataset } from "@/lib/relay-datasets";
import { symbolPattern } from "@/lib/universes";

const whole = (max: number) => z.coerce.number().int().min(0).max(max);
const query = z.object({
  view: z.literal("sources").optional(),
  symbol: z.string().toUpperCase().regex(symbolPattern).optional(),
  contract: z.string().regex(contractPattern).optional(),
  date: z.iso.date().optional(),
  minPremium: whole(1_000_000_000).optional(),
  minDays: whole(5000).optional(),
  maxDays: whole(5000).optional(),
  side: z.enum(["all", "call", "put"]).optional(),
  aggressor: z.enum(["all", "buy", "sell"]).optional(),
  kind: z.enum(["all", "sweep", "block", "single", "multi"]).optional(),
  sort: z.enum(["time", "premium"]).optional(),
  limit: z.coerce.number().int().min(1).max(10_000).optional(),
});

/** Single option trades of a symbol or contract, or across the market without one. */
export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view option trades." }, 401);
  if (!mayReadDataset(user, "options.tape"))
    return json({ error: "Option trades are not available to you." }, 403);
  const parsed = query.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success)
    return json({ error: "Those trade filters are not valid." }, 400);
  const { view, symbol, contract, date, ...filters } = parsed.data;
  if (!symbol && (contract || date))
    return json({ error: "Choose a symbol." }, 400);
  try {
    if (view)
      return json(await relayDataset<TradeSources>("options.tape.sources", {}));
    return json(
      symbol
        ? await relayDataset<OptionTrades>("options.tape", {
            symbol,
            contract,
            date,
            ...filters,
          })
        : await relayDataset<MarketTrades>("options.tape.market", filters),
    );
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "Option trades are unavailable right now." }, 502);
  }
}
