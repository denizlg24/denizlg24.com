import { currentUser, json } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";
import { history } from "@/lib/market";
import { performance } from "@/lib/portfolio-analytics";
import { portfolioHistory } from "@/lib/portfolio-history-data";
import { symbolPattern } from "@/lib/universes";

const ranges = ["1M", "3M", "YTD", "1Y", "3Y"] as const;
type Range = (typeof ranges)[number];

function start(range: Range, now = new Date()) {
  const from = new Date(now);
  if (range === "YTD") return `${now.getUTCFullYear()}-01-01`;
  if (range === "1M") from.setUTCMonth(from.getUTCMonth() - 1);
  else if (range === "3M") from.setUTCMonth(from.getUTCMonth() - 3);
  else from.setUTCFullYear(from.getUTCFullYear() - (range === "3Y" ? 3 : 1));
  return from.toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view performance." }, 401);
  const args = new URL(request.url).searchParams;
  const range = ranges.find((item) => item === (args.get("range") ?? "1Y"));
  const benchmark = (args.get("benchmark") ?? "SPY").toUpperCase();
  const bookId = args.get("bookId") ?? undefined;
  if (!range || !symbolPattern.test(benchmark))
    return json({ error: "Choose a range and a valid benchmark." }, 400);
  const workspace = (await readWorkspace(user.id)).data;
  if (bookId && !workspace.books.some((book) => book.id === bookId))
    return json({ error: "That portfolio does not exist." }, 404);
  const from = start(range);
  try {
    const [book, bench] = await Promise.all([
      portfolioHistory(workspace, { bookId, from, full: true }),
      history(benchmark, range === "3Y" ? 3.2 : 1.2, "1d"),
    ]);
    const result = performance(
      book.days,
      bench.points.map((point) => ({
        date: new Date(point.time * 1000).toISOString().slice(0, 10),
        close: point.adjustedClose ?? point.close,
      })),
    );
    return json({
      ...result,
      range,
      benchmark,
      currency: book.base,
      pnl: book.period.pnl,
      netFlows: book.period.netFlows,
      contributors: book.positions.slice(0, 40),
      missing: book.missing,
      asOf: book.asOf,
    });
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Performance could not be rebuilt right now.",
      },
      502,
    );
  }
}
