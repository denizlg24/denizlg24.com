import { aiEnabled } from "@/lib/ai/config";
import { currentUser, json } from "@/lib/auth";
import { trending } from "@/lib/market";
import { companyNews } from "@/lib/news";
import { judge } from "@/lib/talk/judge";
import { symbolPattern } from "@/lib/universes";

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view news." }, 401);
  const args = new URL(request.url).searchParams;
  const requested = [
    ...new Set(
      (args.get("symbols") ?? "").toUpperCase().split(",").filter(Boolean),
    ),
  ];
  if (requested.some((symbol) => !symbolPattern.test(symbol)))
    return json({ error: "Invalid symbol." }, 400);
  try {
    const hot = await trending().catch(() => []);
    const symbols = (requested.length ? requested : hot).slice(0, 40);
    const stories = (await companyNews(symbols)).slice(0, 200);
    const judged = aiEnabled(user);
    const reading = judged
      ? await judge(
          "headline",
          stories.map((story) => ({
            id: story.id,
            // Its tickers are cut to the viewer's own, and verdicts are shared.
            about: "",
            text: story.title,
          })),
          4_000,
        )
      : null;
    return json({
      items: stories.map((story) => ({
        ...story,
        judgement: reading?.known.get(story.id) ?? null,
      })),
      judged,
      pending: reading?.pending ?? 0,
      trending: hot,
      symbols,
    });
  } catch {
    return json({ error: "News is unavailable." }, 502);
  }
}
