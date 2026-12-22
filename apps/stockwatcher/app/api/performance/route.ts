import { currentUser, json } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";
import { history } from "@/lib/market";
import { performance } from "@/lib/portfolio-analytics";
import { portfolioHistory } from "@/lib/portfolio-history-data";
import { symbolPattern } from "@/lib/universes";

const ranges = ["1M", "3M", "YTD", "1Y", "3Y"] as const;
type Range = (typeof ranges)[number];

/** Moves a date by whole months, clamping the day so 31 March - 1M is 28 February. */
function shiftMonths(date: Date, months: number) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), last)));
}

function start(range: Range, now = new Date()) {
  if (range === "YTD") return `${now.getUTCFullYear()}-01-01`;
  const months = { "1M": 1, "3M": 3, "1Y": 12, "3Y": 36 }[range];
  return shiftMonths(now, -months).toISOString().slice(0, 10);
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
      // Price returns on both sides: the book's history excludes dividends.
      history(benchmark, range === "3Y" ? 3.2 : 1.2, "1d", {
        adjusted: false,
      }),
    ]);
    const result = performance(
      book.days,
      bench.points.map((point) => ({
        date: new Date(point.time * 1000).toISOString().slice(0, 10),
        close: point.close,
      })),
    );
    return json({
      ...result,
      range,
      benchmark,
      benchmarkSource: "Yahoo Finance",
      currency: book.base,
      pnl: book.period.pnl,
      netFlows: book.period.netFlows,
      contributors: book.positions.slice(0, 40),
      legs: book.legs,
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
