import { currentUser, json } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";
import { fxRates } from "@/lib/fx";
import { series } from "@/lib/market";
import type { MarketSeries } from "@/lib/models";
import {
  mergePositions,
  type Position,
  positionsFor,
  quotedSymbols,
  recentCutoff,
} from "@/lib/portfolio";
import { intradayCurve } from "@/lib/portfolio-intraday";
import { symbolPattern } from "@/lib/universes";

const maxSymbols = 60;
const concurrency = 6;

async function intradaySeries(symbols: string[]) {
  const found = new Map<string, MarketSeries>();
  for (let i = 0; i < symbols.length; i += concurrency) {
    const batch = symbols.slice(i, i + concurrency);
    const results = await Promise.allSettled(
      batch.map((symbol) => series(symbol, "1D")),
    );
    results.forEach((result, j) => {
      if (result.status === "fulfilled") found.set(batch[j], result.value);
    });
  }
  return found;
}

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view the portfolio." }, 401);
  const args = new URL(request.url).searchParams;
  const bookId = args.get("bookId") ?? undefined;
  const benchmark = (args.get("benchmark") ?? "SPY").toUpperCase();
  if (!symbolPattern.test(benchmark))
    return json({ error: "Choose a valid benchmark." }, 400);
  const workspace = (await readWorkspace(user.id)).data;
  const books = bookId
    ? workspace.books.filter((book) => book.id === bookId)
    : workspace.books;
  if (bookId && !books.length)
    return json({ error: "That portfolio does not exist." }, 404);
  const merged = new Map<string, Position>();
  try {
    for (const book of books)
      for (const position of positionsFor(
        workspace.trades.filter((trade) => trade.bookId === book.id),
      )) {
        const key = `${position.symbol}:${position.currency}`;
        const current = merged.get(key);
        merged.set(key, current ? mergePositions(current, position) : position);
      }
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "The transaction ledger could not be valued.",
      },
      422,
    );
  }
  const positions = [...merged.values()];
  const symbols = quotedSymbols(positions, recentCutoff());
  const base = workspace.settings.baseCurrency;
  try {
    const [found, rates, bench] = await Promise.all([
      intradaySeries(symbols.slice(0, maxSymbols)),
      fxRates([...new Set(positions.map((item) => item.currency))], base),
      series(benchmark, "1D").catch(() => null),
    ]);
    const curve = intradayCurve({
      positions: positions.filter((item) => symbols.includes(item.symbol)),
      series: found,
      rates,
      base,
      benchmark: bench,
    });
    return json({
      ...curve,
      benchmark,
      omitted: symbols.slice(maxSymbols),
      source: "Yahoo Finance",
      asOf: new Date().toISOString(),
    });
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "The intraday curve could not be built right now.",
      },
      502,
    );
  }
}
