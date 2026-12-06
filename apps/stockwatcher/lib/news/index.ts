import "server-only";
import { z } from "zod";
import { cacheGet, cacheSet } from "../redis";
import { dedupe } from "./dedupe";
import { sources } from "./sources";
import type { Company, NewsItem, NewsSourceId } from "./types";

/** A wire request answers with what arrived by then; slower fetches still fill the relay's cache. */
const answerWithinMs = 9_000;

/** A source that just failed (GDELT's 429s, a wire's outage) sits out a while. */
const cooldownMs = 5 * 60_000;
const coolKey = (id: NewsSourceId) => `news:cooling:${id}`;

/**
 * Headlines and filings for the given symbols from every enabled source,
 * merged into one story per event, newest first.
 */
export async function companyNews(
  symbols: string[],
  options: { only?: readonly NewsSourceId[] } = {},
): Promise<NewsItem[]> {
  if (!symbols.length) return [];
  const companies: Company[] = symbols.map((symbol) => ({ symbol }));
  const wanted = new Set(symbols);
  const cooling = await Promise.all(
    sources.map((source) => cacheGet(coolKey(source.id), z.literal(true))),
  );
  const fetches = sources
    .filter((_, index) => cooling[index] === null)
    .filter((source) => !options.only || options.only.includes(source.id))
    .flatMap((source) =>
      source.keys(companies).map((key) =>
        source.fetch(key, companies).catch((error: unknown) => {
          void cacheSet(coolKey(source.id), true, cooldownMs);
          console.warn("Stockwatcher news source failed", {
            source: source.id,
            error:
              error instanceof Error ? error.message.slice(0, 200) : "unknown",
          });
          return [];
        }),
      ),
    );
  const settled: NewsItem[][] = [];
  await Promise.race([
    Promise.all(
      fetches.map((fetch) => fetch.then((items) => settled.push(items))),
    ),
    new Promise((resolve) => setTimeout(resolve, answerWithinMs)),
  ]);
  const items = settled
    .flat()
    .map((item) => ({
      ...item,
      symbols: item.symbols.filter((symbol) => wanted.has(symbol)),
    }))
    .filter((item) => item.symbols.length > 0);
  return dedupe(items);
}

export {
  type NewsItem,
  type NewsSourceId,
  newsSources,
  sourceLabels,
} from "./types";
