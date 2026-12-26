import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { NoOptions } from "@/lib/options";
import {
  contractHistory,
  contractPattern,
  expiryHistory,
} from "@/lib/options-history";
import { symbolPattern } from "@/lib/universes";

/** One contract's past year, or one expiry's at-the-money volatility over it. */
export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view options." }, 401);
  const args = new URL(request.url).searchParams;
  const symbol = (args.get("symbol") ?? "").toUpperCase();
  const contract = args.get("contract");
  const expiry = args.get("expiry");
  if (!symbolPattern.test(symbol))
    return json({ error: "Choose a valid symbol." }, 400);
  if (
    contract
      ? !contractPattern.test(contract)
      : !/^\d{4}-\d{2}-\d{2}$/.test(expiry ?? "")
  )
    return json({ error: "Choose a contract or an expiry." }, 400);
  try {
    return json(
      contract
        ? await contractHistory(symbol, contract)
        : await expiryHistory(symbol, expiry ?? ""),
    );
  } catch (error) {
    if (error instanceof NoOptions) return json({ error: error.message }, 404);
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "This history is unavailable right now." }, 502);
  }
}
