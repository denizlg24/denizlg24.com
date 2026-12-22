import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import {
  MAX_CHAINS,
  NoOptions,
  optionsChain,
  optionsSurface,
} from "@/lib/options";
import { symbolPattern } from "@/lib/universes";

export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view options." }, 401);
  const args = new URL(request.url).searchParams;
  const symbol = (args.get("symbol") ?? "").toUpperCase();
  if (!symbolPattern.test(symbol))
    return json({ error: "Choose a valid symbol." }, 400);
  const expiries = (args.get("expiry") ?? "").split(",").filter(Boolean);
  if (
    expiries.length > MAX_CHAINS ||
    expiries.some((item) => !/^\d{4}-\d{2}-\d{2}$/.test(item))
  )
    return json({ error: `Choose up to ${MAX_CHAINS} expiry dates.` }, 400);
  try {
    return json(
      args.get("view") === "surface"
        ? await optionsSurface(symbol)
        : await optionsChain(symbol, expiries),
    );
  } catch (error) {
    if (error instanceof NoOptions) return json({ error: error.message }, 404);
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json(
      {
        error:
          error instanceof Error && error.message.length < 200
            ? error.message
            : "Options data is unavailable.",
      },
      502,
    );
  }
}
