import { aiEnabled } from "@/lib/ai/config";
import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { redditTalk, stocktwitsTalk } from "@/lib/talk";
import { symbolPattern } from "@/lib/universes";

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view this data." }, 401);
  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol")?.toUpperCase() ?? null;
  if (symbol !== null && !symbolPattern.test(symbol))
    return json({ error: "Invalid symbol." }, 400);
  const judged = aiEnabled(user);
  try {
    return json(
      params.get("source") === "reddit"
        ? await redditTalk(symbol, judged)
        : await stocktwitsTalk(symbol, judged),
    );
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "Posts are unavailable right now." }, 502);
  }
}
