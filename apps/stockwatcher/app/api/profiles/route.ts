import { currentUser, json } from "@/lib/auth";
import { holdingProfile } from "@/lib/holding-profiles";
import { symbolPattern } from "@/lib/universes";

const MAX_SYMBOLS = 60;

export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view holdings data." }, 401);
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
  const profiles = await Promise.all(symbols.map(holdingProfile));
  return json({ profiles, fetchedAt: new Date().toISOString() });
}
