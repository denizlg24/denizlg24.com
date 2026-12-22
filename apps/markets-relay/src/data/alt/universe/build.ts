import { z } from "zod";
import { errorMessage, sleep } from "../../../archive/util";
import { relayGet } from "../../local";
import { readDocument, writeDocument } from "../../store";
import { yahooJson } from "../../yahoo/http";
import { singleFlight, startInBackground } from "../background";
import { mapLimit } from "../congress/pool";
import { coversLastClose, currentSession, inSession } from "../market-time";
import { type AltResult, AltUnavailable } from "../types";
import { performance, references, windowStarts } from "./performance";
import type { StockRow, UniverseSnapshot } from "./types";

export const MIN_MARKET_CAP = 3e8;
const SOURCE = "universe";
const PAGE = 250;
const SPARK = 20;
const CONCURRENCY = 3;
const PAUSE_MS = 150;
const QUOTES_TTL_MS = 9 * 60_000;
const CLASSIFICATION_TTL_MS = 7 * 86_400_000;
/** A rebuild that loses more than this against the previous copy is a partial answer. */
const MIN_KEPT = 0.9;
/** Fewer rows than this cannot be every US stock above the cap. */
const MIN_ROWS = 1000;

const num = z.number().optional().catch(undefined);
const text = z.string().optional().catch(undefined);
const quoteSchema = z.object({
  symbol: z.string(),
  quoteType: text,
  exchange: text,
  longName: text,
  shortName: text,
  regularMarketPrice: num,
  regularMarketChangePercent: num,
  regularMarketVolume: num,
  regularMarketTime: num,
  averageDailyVolume3Month: num,
  averageDailyVolume10Day: num,
  marketCap: num,
  trailingPE: num,
  forwardPE: num,
  priceToBook: num,
  dividendYield: num,
  fiftyTwoWeekHigh: num,
  fiftyTwoWeekLow: num,
  fiftyDayAverage: num,
  twoHundredDayAverage: num,
  earningsTimestampStart: num,
});
type Quote = z.infer<typeof quoteSchema>;
const pageSchema = z.object({
  total: z.number(),
  quotes: z.array(quoteSchema),
});
const taxonomySchema = z.object({
  sectors: z.record(z.string(), z.array(z.string())),
});

const quotesDoc = z.object({
  quotes: z.array(quoteSchema),
  fetchedAt: z.number(),
});
const classificationDoc = z.object({
  symbols: z.record(
    z.string(),
    z.object({ sector: z.string(), industry: z.string().nullable() }),
  ),
  fetchedAt: z.number(),
});
const closes = z.number().nullable();
const performanceDoc = z.object({
  session: z.string(),
  symbols: z.record(
    z.string(),
    z.object({
      closes: z.object({
        "1W": closes,
        "1M": closes,
        "3M": closes,
        "6M": closes,
        YTD: closes,
        "1Y": closes,
      }),
      latest: z.number(),
    }),
  ),
});

async function load<S extends z.ZodType>(
  key: string,
  schema: S,
): Promise<z.infer<S> | null> {
  const stored = await readDocument(SOURCE, key);
  const parsed = stored ? schema.safeParse(stored.value) : null;
  return parsed?.success ? (parsed.data as z.infer<S>) : null;
}

const save = (key: string, value: unknown) =>
  writeDocument(SOURCE, key, value, { versions: false });

async function retrying<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const value = await run();
      await sleep(PAUSE_MS);
      return value;
    } catch (error) {
      if (attempt >= 3) throw error;
      await sleep(2000 * attempt);
    }
  }
}

/** Every stock matching the filter, or a throw: a missing page is never skipped. */
async function screenAll(filter: { sector?: string; industry?: string }) {
  const page = (offset: number) =>
    retrying(() =>
      relayGet(pageSchema, "/v1/screen", {
        min_market_cap: MIN_MARKET_CAP,
        offset,
        ...filter,
      }),
    );
  const first = await page(0);
  const offsets: number[] = [];
  for (let offset = PAGE; offset < first.total; offset += PAGE)
    offsets.push(offset);
  const rest = await mapLimit(offsets, CONCURRENCY, page);
  return {
    total: first.total,
    quotes: [first, ...rest].flatMap((result) => result.quotes),
  };
}

async function buildQuotes() {
  const result = await screenAll({});
  const unique = new Map(
    result.quotes
      .filter((quote) => !quote.quoteType || quote.quoteType === "EQUITY")
      .map((quote) => [quote.symbol, quote]),
  );
  const previous = await load("quotes", quotesDoc);
  if (
    unique.size < Math.max(MIN_ROWS, result.total * 0.95) ||
    (previous && unique.size < previous.quotes.length * MIN_KEPT)
  )
    throw new Error(
      `The screen returned ${unique.size} of ${result.total} stocks; keeping the previous universe.`,
    );
  await save("quotes", { quotes: [...unique.values()], fetchedAt: Date.now() });
}

async function buildClassification() {
  const taxonomy = await relayGet(taxonomySchema, "/v1/screen/taxonomy", {});
  const symbols: z.infer<typeof classificationDoc>["symbols"] = {};
  for (const [sector, industries] of Object.entries(taxonomy.sectors)) {
    for (const quote of (await screenAll({ sector })).quotes)
      symbols[quote.symbol] = { sector, industry: null };
    for (const industry of industries)
      for (const quote of (await screenAll({ sector, industry })).quotes)
        symbols[quote.symbol] = { sector, industry };
  }
  const previous = await load("classification", classificationDoc);
  const count = Object.keys(symbols).length;
  if (
    count < MIN_ROWS ||
    (previous && count < Object.keys(previous.symbols).length * MIN_KEPT)
  )
    throw new Error(`Only ${count} stocks were classified; keeping the map.`);
  await save("classification", { symbols, fetchedAt: Date.now() });
}

const sparkSchema = z.object({
  spark: z.object({
    result: z.array(
      z.object({
        symbol: z.string(),
        response: z.array(
          z.object({
            timestamp: z.array(z.number()).optional(),
            indicators: z
              .object({
                quote: z.array(
                  z.object({
                    close: z.array(z.number().nullable()).optional(),
                  }),
                ),
              })
              .optional(),
          }),
        ),
      }),
    ),
  }),
});

async function buildPerformance() {
  const current = await load("quotes", quotesDoc);
  if (!current) throw new Error("Performance needs the quotes first.");
  const session = currentSession();
  const starts = windowStarts(session);
  const names = current.quotes.map((quote) => quote.symbol);
  const batches: string[][] = [];
  for (let at = 0; at < names.length; at += SPARK)
    batches.push(names.slice(at, at + SPARK));
  const previous = await load("performance", performanceDoc);
  const symbols: z.infer<typeof performanceDoc>["symbols"] = {};
  let failed = 0;
  await mapLimit(batches, CONCURRENCY, async (batch) => {
    try {
      const response = await retrying(async () =>
        sparkSchema.parse(
          await yahooJson("/v7/finance/spark", {
            symbols: batch.join(","),
            range: "2y",
            interval: "1d",
          }),
        ),
      );
      for (const item of response.spark.result) {
        const series = item.response[0];
        const found = references(
          series?.timestamp ?? [],
          series?.indicators?.quote[0]?.close ?? [],
          starts,
        );
        if (found) symbols[item.symbol] = found;
      }
    } catch (error) {
      failed++;
      console.warn("[markets-relay] universe performance batch failed", {
        first: batch[0],
        error: errorMessage(error).slice(0, 160),
      });
      // Yesterday's references are a session off, which beats a hole.
      for (const symbol of batch) {
        const kept = previous?.symbols[symbol];
        if (kept) symbols[symbol] = kept;
      }
    }
  });
  if (failed > batches.length * (1 - MIN_KEPT))
    throw new Error(`${failed} of ${batches.length} price batches failed.`);
  await save("performance", { session, symbols });
}

async function refresh() {
  const [quotes, classification, performance] = await Promise.all([
    load("quotes", quotesDoc),
    load("classification", classificationDoc),
    load("performance", performanceDoc),
  ]);
  if (
    !quotes ||
    (inSession()
      ? Date.now() - quotes.fetchedAt >= QUOTES_TTL_MS
      : !coversLastClose(quotes.fetchedAt))
  )
    await buildQuotes();
  if (
    !classification ||
    Date.now() - classification.fetchedAt >= CLASSIFICATION_TTL_MS
  )
    await buildClassification();
  if (!performance || performance.session !== currentSession())
    await buildPerformance();
}

export const warmUniverse = () => singleFlight("universe", refresh);

const exchanges: Record<string, string> = {
  NMS: "NASDAQ",
  NGM: "NASDAQ",
  NCM: "NASDAQ",
  NYQ: "NYSE",
  ASE: "NYSE American",
};

const day = (seconds: number | undefined) =>
  seconds ? new Date(seconds * 1000).toISOString().slice(0, 10) : null;

function rowOf(
  quote: Quote,
  classification: z.infer<typeof classificationDoc>,
  prices: z.infer<typeof performanceDoc>,
): StockRow {
  const group = classification.symbols[quote.symbol];
  const price = quote.regularMarketPrice ?? null;
  const change = quote.regularMarketChangePercent ?? null;
  return {
    symbol: quote.symbol,
    name: quote.longName ?? quote.shortName ?? quote.symbol,
    exchange: exchanges[quote.exchange ?? ""] ?? quote.exchange ?? "",
    sector: group?.sector ?? null,
    industry: group?.industry ?? null,
    price,
    change,
    volume: quote.regularMarketVolume ?? null,
    averageVolume: quote.averageDailyVolume3Month ?? null,
    averageVolume10d: quote.averageDailyVolume10Day ?? null,
    marketCap: quote.marketCap ?? null,
    trailingPE: quote.trailingPE ?? null,
    forwardPE: quote.forwardPE ?? null,
    priceToBook: quote.priceToBook ?? null,
    dividendYield: quote.dividendYield ?? null,
    high52: quote.fiftyTwoWeekHigh ?? null,
    low52: quote.fiftyTwoWeekLow ?? null,
    average50: quote.fiftyDayAverage ?? null,
    average200: quote.twoHundredDayAverage ?? null,
    earnings: day(quote.earningsTimestampStart),
    performance: performance(prices.symbols[quote.symbol], price, change),
  };
}

export async function universeSnapshot(): Promise<AltResult<UniverseSnapshot>> {
  const [quotes, classification, prices] = await Promise.all([
    load("quotes", quotesDoc),
    load("classification", classificationDoc),
    load("performance", performanceDoc),
  ]);
  startInBackground("universe", refresh);
  if (!quotes || !classification || !prices)
    throw new AltUnavailable(
      "The universe is being built. Try again in a few minutes.",
      503,
    );
  const traded = quotes.quotes.reduce(
    (latest, quote) => Math.max(latest, quote.regularMarketTime ?? 0),
    0,
  );
  return {
    data: {
      rows: quotes.quotes.map((quote) => rowOf(quote, classification, prices)),
      minMarketCap: MIN_MARKET_CAP,
    },
    source: "Yahoo Finance screener and daily closes",
    asOf: traded ? new Date(traded * 1000).toISOString() : null,
    fetchedAt: quotes.fetchedAt,
    stale: inSession()
      ? Date.now() - quotes.fetchedAt > 3 * QUOTES_TTL_MS
      : !coversLastClose(quotes.fetchedAt),
  };
}
