import { z } from "zod";
import { errorMessage, sleep } from "../../../archive/util";
import { relayGet } from "../../local";
import { readDocument, writeDocument } from "../../store";
import { yahooJson } from "../../yahoo/http";
import { singleFlight, startInBackground } from "../background";
import { mapLimit } from "../congress/pool";
import { europeClock, newYorkClock, type SessionClock } from "../market-time";
import { type AltResult, AltUnavailable } from "../types";
import {
  exchangeNames,
  homeStocks,
  majorOf,
  type Rates,
  rateOf,
  tradedFunds,
} from "./europe";
import { fundExtras, warmHistory } from "./fund-extras";
import { type FundGroup, groupFunds } from "./fund-groups";
import { performance, references, windowStarts } from "./performance";
import type { FundSnapshot, StockRow, UniverseSnapshot } from "./types";

export const MIN_MARKET_CAP = 3e8;
const MIN_FUND_TURNOVER = 50_000;
/** In the listing's own currency, the strongest of which is under 1.5 USD. */
const EUROPE_SCREEN_CAP = 2e8;
const SOURCE = "universe";
const PAGE = 250;
const SPARK = 20;
const CONCURRENCY = 3;
const PAUSE_MS = 150;
const QUOTES_TTL_MS = 9 * 60_000;
const CLASSIFICATION_TTL_MS = 7 * 86_400_000;
/** A rebuild that loses more than this against the previous copy is a partial answer. */
const MIN_KEPT = 0.9;
/** Fewer rows than this cannot be everything a universe covers. */
const MIN_ROWS = 1000;

const num = z.number().optional().catch(undefined);
const text = z.string().optional().catch(undefined);
const quoteSchema = z.object({
  symbol: z.string(),
  quoteType: text,
  exchange: text,
  currency: text,
  longName: text,
  shortName: text,
  regularMarketPrice: num,
  regularMarketChangePercent: num,
  regularMarketVolume: num,
  regularMarketTime: num,
  averageDailyVolume3Month: num,
  averageDailyVolume10Day: num,
  marketCap: num,
  netAssets: num,
  trailingPE: num,
  forwardPE: num,
  priceToBook: num,
  dividendYield: num,
  netExpenseRatio: num,
  fiftyTwoWeekHigh: num,
  fiftyTwoWeekLow: num,
  fiftyDayAverage: num,
  twoHundredDayAverage: num,
  earningsTimestampStart: num,
  firstTradeDateMilliseconds: num,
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
  /** USD per currency quoted; absent when every quote is in USD. */
  rates: z.record(z.string(), z.number()).optional(),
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
const fundGroupsDoc = z.object({
  symbols: z.record(
    z.string(),
    z.object({
      category: z.string().nullable(),
      family: z.string().nullable(),
    }),
  ),
  fetchedAt: z.number(),
});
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

type Collected = { quotes: Quote[]; rates?: Rates };
type Universe = {
  /** Names its build, and with the prefix its stored documents. */
  name: string;
  prefix: string;
  clock: SessionClock;
  /** Yahoo leaves pence, pounds and consolidations unadjusted in Europe. */
  maxJump?: (quote: Quote) => number;
  collect: () => Promise<Collected>;
  /** The screener region its sectors are read from; funds have none. */
  sectors: "us" | "europe" | null;
};

/** Every row of a screen, or a throw: a missing page is never skipped. */
async function screenAll(
  path: string,
  filter: Record<string, string | number | undefined>,
) {
  const page = (offset: number) =>
    retrying(() => relayGet(pageSchema, path, { ...filter, offset }));
  const first = await page(0);
  const offsets: number[] = [];
  for (let offset = PAGE; offset < first.total; offset += PAGE)
    offsets.push(offset);
  const rest = await mapLimit(offsets, CONCURRENCY, page);
  const unique = new Map(
    [first, ...rest]
      .flatMap((result) => result.quotes)
      .map((quote) => [quote.symbol, quote]),
  );
  if (unique.size < first.total * 0.95)
    throw new Error(`The screen returned ${unique.size} of ${first.total}.`);
  return [...unique.values()];
}

const screenStocks = (
  region: "us" | "europe",
  filter: { sector?: string; industry?: string } = {},
) =>
  screenAll("/v1/screen", {
    min_market_cap: region === "us" ? MIN_MARKET_CAP : EUROPE_SCREEN_CAP,
    region,
    ...filter,
  });

const chartSchema = z.object({
  chart: z.object({
    result: z.tuple([
      z.object({ meta: z.object({ regularMarketPrice: z.number() }) }),
    ]),
  }),
});

async function ratesFor(quotes: Quote[]): Promise<Rates> {
  const currencies = new Set(
    quotes.flatMap(({ currency }) => (currency ? [majorOf(currency)] : [])),
  );
  currencies.delete("USD");
  const found = await mapLimit([...currencies], CONCURRENCY, (currency) =>
    retrying(async () => {
      const answer = chartSchema.parse(
        await yahooJson(`/v8/finance/chart/${currency}USD=X`, {
          range: "1d",
          interval: "1d",
        }),
      );
      return [
        currency,
        answer.chart.result[0].meta.regularMarketPrice,
      ] as const;
    }),
  );
  return { USD: 1, ...Object.fromEntries(found) };
}

const usStocks: Universe = {
  name: "universe",
  prefix: "",
  clock: newYorkClock,
  collect: async () => ({
    quotes: (await screenStocks("us")).filter(
      (quote) => !quote.quoteType || quote.quoteType === "EQUITY",
    ),
  }),
  sectors: "us",
};
const europeStocks: Universe = {
  name: "universe-europe",
  prefix: "europe-",
  clock: europeClock,
  maxJump: () => 5,
  collect: async () => {
    const listed = await screenStocks("europe");
    const rates = await ratesFor(listed);
    return { quotes: homeStocks(listed, rates, MIN_MARKET_CAP), rates };
  },
  sectors: "europe",
};
/** The exchanges Yahoo files funds under; the rest list none of their own. */
const US_FUND_EXCHANGES = ["PCX", "NGM", "BTS", "NYQ", "ASE", "NMS", "NCM"];
const FUND_EXCHANGES = ["GER", "LSE", "MIL", "EBS", "PAR", "AMS"];
/** The rest never move a fifth in a day, but Yahoo swaps pounds for dollars in their history. */
const VOLATILE =
  /\dx\b|leverag|short|bitcoin|ethereum|crypto|solana|xrp|coin|staking/i;
const europeFunds: Universe = {
  name: "funds-europe",
  prefix: "funds-europe-",
  clock: europeClock,
  maxJump: (quote) =>
    VOLATILE.test(quote.longName ?? quote.shortName ?? "") ? 5 : 1.2,
  collect: async () => {
    const listed: Quote[] = [];
    for (const exchange of FUND_EXCHANGES)
      listed.push(...(await screenAll("/v1/screen/funds", { exchange })));
    const rates = await ratesFor(listed);
    return {
      quotes: tradedFunds(listed, rates, MIN_FUND_TURNOVER).flatMap(
        (fund) => fund.listings,
      ),
      rates,
    };
  },
  sectors: null,
};

const usFunds: Universe = {
  name: "funds-us",
  prefix: "funds-us-",
  clock: newYorkClock,
  collect: async () => {
    const listed: Quote[] = [];
    for (const exchange of US_FUND_EXCHANGES)
      listed.push(...(await screenAll("/v1/screen/funds", { exchange })));
    const rates: Rates = { USD: 1 };
    return {
      quotes: tradedFunds(listed, rates, MIN_FUND_TURNOVER).flatMap(
        (fund) => fund.listings,
      ),
      rates,
    };
  },
  sectors: null,
};

async function buildQuotes({ prefix, collect }: Universe) {
  const collected = await collect();
  const previous = await load(`${prefix}quotes`, quotesDoc);
  const count = collected.quotes.length;
  if (
    count < MIN_ROWS ||
    (previous && count < previous.quotes.length * MIN_KEPT)
  )
    throw new Error(`The screen kept only ${count}; keeping the previous one.`);
  await save(`${prefix}quotes`, { ...collected, fetchedAt: Date.now() });
}

async function buildClassification(prefix: string, region: "us" | "europe") {
  const taxonomy = await relayGet(taxonomySchema, "/v1/screen/taxonomy", {});
  const symbols: z.infer<typeof classificationDoc>["symbols"] = {};
  for (const [sector, industries] of Object.entries(taxonomy.sectors)) {
    for (const quote of await screenStocks(region, { sector }))
      symbols[quote.symbol] = { sector, industry: null };
    for (const industry of industries)
      for (const quote of await screenStocks(region, { sector, industry }))
        symbols[quote.symbol] = { sector, industry };
  }
  const previous = await load(`${prefix}classification`, classificationDoc);
  const count = Object.keys(symbols).length;
  if (
    count < MIN_ROWS ||
    (previous && count < Object.keys(previous.symbols).length * MIN_KEPT)
  )
    throw new Error(`Only ${count} stocks were classified; keeping the map.`);
  await save(`${prefix}classification`, { symbols, fetchedAt: Date.now() });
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

async function buildPerformance(universe: Universe) {
  const { prefix, clock, maxJump } = universe;
  const current = await load(`${prefix}quotes`, quotesDoc);
  if (!current) throw new Error("Performance needs the quotes first.");
  const session = clock.currentSession();
  const starts = windowStarts(session);
  const listed = new Map(
    shown(universe, current).map((quote) => [quote.symbol, quote]),
  );
  const names = [...listed.keys()];
  const batches: string[][] = [];
  for (let at = 0; at < names.length; at += SPARK)
    batches.push(names.slice(at, at + SPARK));
  const previous = await load(`${prefix}performance`, performanceDoc);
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
        const quote = listed.get(item.symbol);
        const found = references(
          series?.timestamp ?? [],
          series?.indicators?.quote[0]?.close ?? [],
          starts,
          quote && maxJump?.(quote),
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
  await save(`${prefix}performance`, { session, symbols });
}

const MAX_FUND_PROFILES = 1200;
const GROUPS_KEY = "funds-us-groups";
/** A profile Yahoo has no answer for leaves that fund ungrouped; an outage stops the build. */
const PROFILE_FAILURES = 40;

async function buildFundGroups() {
  const held = await load("funds-us-quotes", quotesDoc);
  if (!held) throw new Error("Fund groups need the quotes first.");
  let failures = 0;
  const groups = await groupFunds(
    [...held.quotes]
      .sort((a, b) => (b.netAssets ?? 0) - (a.netAssets ?? 0))
      .map((quote) => quote.symbol),
    {
      profile: (symbol) =>
        relayGet(
          z.object({
            category: z.string().nullable(),
            family: z.string().nullable(),
          }),
          "/v1/screen/funds/profile",
          { symbol },
        ).catch((error: unknown): FundGroup => {
          if (++failures > PROFILE_FAILURES) throw error;
          return { category: null, family: null };
        }),
      screen: async (field, name) =>
        (await screenAll("/v1/screen/funds", { [field]: name })).map(
          (quote) => quote.symbol,
        ),
    },
    MAX_FUND_PROFILES,
  );
  const previous = await load(GROUPS_KEY, fundGroupsDoc);
  if (previous && groups.size < Object.keys(previous.symbols).length * MIN_KEPT)
    throw new Error(`Only ${groups.size} funds were grouped; keeping the map.`);
  await save(GROUPS_KEY, {
    symbols: Object.fromEntries(groups),
    fetchedAt: Date.now(),
  });
}

async function refreshFundGroups() {
  const held = await load(GROUPS_KEY, fundGroupsDoc);
  if (!held || Date.now() - held.fetchedAt >= CLASSIFICATION_TTL_MS)
    await buildFundGroups();
}
/** On its own rather than in `refresh`: it takes minutes, and quotes must not wait. */
export const warmFundGroups = () => singleFlight(GROUPS_KEY, refreshFundGroups);

type Quotes = z.infer<typeof quotesDoc>;
const regionOf = (universe: Universe) =>
  universe === usFunds ? "us" : "europe";
const warmFundHistory = async (universe: Universe) => {
  const held = await load(`${universe.prefix}quotes`, quotesDoc);
  if (!held) return;
  await warmHistory(
    regionOf(universe),
    fundsIn(held)
      .sort((a, b) => b.turnover - a.turnover)
      .flatMap(({ listings: [busiest] }) =>
        busiest
          ? [
              {
                symbol: busiest.symbol,
                maxJump: universe.maxJump?.(busiest),
              },
            ]
          : [],
      ),
  );
};
export const warmUsFundHistory = () => warmFundHistory(usFunds);
export const warmEuropeFundHistory = () => warmFundHistory(europeFunds);

const fundsIn = ({ quotes, rates = {} }: Quotes) =>
  tradedFunds(quotes, rates, 0, 0);
/** The listings a universe shows: funds keep all of theirs but show one. */
const shown = (universe: Universe, held: Quotes) =>
  universe.sectors
    ? held.quotes
    : fundsIn(held).flatMap(({ listings: [busiest] }) =>
        busiest ? [busiest] : [],
      );

const documents = ({ prefix }: Universe) =>
  Promise.all([
    load(`${prefix}quotes`, quotesDoc),
    load(`${prefix}classification`, classificationDoc),
    load(`${prefix}performance`, performanceDoc),
  ]);

async function refresh(universe: Universe) {
  const { prefix, clock, sectors } = universe;
  const [quotes, classification, performance] = await documents(universe);
  if (
    !quotes ||
    (clock.inSession()
      ? Date.now() - quotes.fetchedAt >= QUOTES_TTL_MS
      : !clock.coversLastClose(quotes.fetchedAt))
  )
    await buildQuotes(universe);
  if (
    sectors &&
    (!classification ||
      Date.now() - classification.fetchedAt >= CLASSIFICATION_TTL_MS)
  )
    await buildClassification(prefix, sectors);
  if (!performance || performance.session !== clock.currentSession())
    await buildPerformance(universe);
}

const warm = (universe: Universe) =>
  singleFlight(universe.name, () => refresh(universe));
export const warmUniverse = () => warm(usStocks);
export const warmEurope = () => warm(europeStocks);
export const warmEuropeFunds = () => warm(europeFunds);
export const warmUsFunds = () => warm(usFunds);

const exchanges: Record<string, string> = {
  NMS: "NASDAQ",
  NGM: "NASDAQ",
  NCM: "NASDAQ",
  NYQ: "NYSE",
  ASE: "NYSE American",
  PCX: "NYSE Arca",
  BTS: "Cboe BZX",
  ...exchangeNames,
};
const exchangeOf = (quote: Quote) =>
  exchanges[quote.exchange ?? ""] ?? quote.exchange ?? "";

const day = (seconds: number | undefined) =>
  seconds ? new Date(seconds * 1000).toISOString().slice(0, 10) : null;

function rowOf(
  quote: Quote,
  classification: z.infer<typeof classificationDoc>,
  prices: z.infer<typeof performanceDoc>,
  rates: Rates | undefined,
): StockRow {
  const group = classification.symbols[quote.symbol];
  const price = quote.regularMarketPrice ?? null;
  const change = quote.regularMarketChangePercent ?? null;
  return {
    symbol: quote.symbol,
    name: quote.longName ?? quote.shortName ?? quote.symbol,
    exchange: exchangeOf(quote),
    ...(rates
      ? { currency: quote.currency, rate: rateOf(quote.currency, rates) }
      : {}),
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

async function held(universe: Universe) {
  const [quotes, classification, prices] = await documents(universe);
  startInBackground(universe.name, () => refresh(universe));
  if (!quotes || !prices || (universe.sectors && !classification))
    throw new AltUnavailable(
      "The universe is being built. Try again in a few minutes.",
      503,
    );
  const traded = quotes.quotes.reduce(
    (latest, quote) => Math.max(latest, quote.regularMarketTime ?? 0),
    0,
  );
  const { clock } = universe;
  return {
    quotes,
    classification: classification ?? { symbols: {}, fetchedAt: 0 },
    prices,
    meta: {
      source: "Yahoo Finance screener and daily closes",
      asOf: traded ? new Date(traded * 1000).toISOString() : null,
      fetchedAt: quotes.fetchedAt,
      stale: clock.inSession()
        ? Date.now() - quotes.fetchedAt > 3 * QUOTES_TTL_MS
        : !clock.coversLastClose(quotes.fetchedAt),
    },
  };
}

async function stocks(
  universe: Universe,
): Promise<AltResult<UniverseSnapshot>> {
  const { quotes, classification, prices, meta } = await held(universe);
  return {
    data: {
      rows: quotes.quotes.map((quote) =>
        rowOf(quote, classification, prices, quotes.rates),
      ),
      minMarketCap: MIN_MARKET_CAP,
    },
    ...meta,
  };
}
export const universeSnapshot = () => stocks(usStocks);
export const europeSnapshot = () => stocks(europeStocks);

async function funds(universe: Universe): Promise<AltResult<FundSnapshot>> {
  const { quotes, classification, prices, meta } = await held(universe);
  const { rates = {} } = quotes;
  const groups =
    universe === usFunds ? await load(GROUPS_KEY, fundGroupsDoc) : null;
  if (universe === usFunds) startInBackground(GROUPS_KEY, refreshFundGroups);
  startInBackground(`${universe.name}-history-start`, () =>
    warmFundHistory(universe),
  );
  const extras = await fundExtras(regionOf(universe), rates.EUR);
  return {
    data: {
      rows: fundsIn(quotes).flatMap(({ listings, turnover }) => {
        const [busiest] = listings;
        const rate = rateOf(busiest?.currency, rates);
        if (!busiest?.currency || !rate) return [];
        const row = rowOf(busiest, classification, prices, rates);
        const group = groups?.symbols[row.symbol];
        const extra = extras({
          symbol: row.symbol,
          name: row.name,
          currency: busiest.currency,
          price: row.price,
          dividendYield: row.dividendYield,
          family: group?.family ?? null,
          symbols: listings.map(({ symbol }) => symbol),
        });
        return [
          {
            ...extra,
            symbol: row.symbol,
            name: row.name,
            exchange: row.exchange,
            currency: busiest.currency,
            rate,
            price: row.price,
            change: row.change,
            volume: row.volume,
            averageVolume: row.averageVolume,
            expenseRatio: busiest.netExpenseRatio ?? null,
            turnover,
            // Yahoo omits the currency of a European fund's assets.
            assets:
              universe === usFunds ? (busiest.netAssets ?? null) : extra.assets,
            category: group?.category ?? null,
            high52: row.high52,
            low52: row.low52,
            average50: row.average50,
            average200: row.average200,
            listed: day((busiest.firstTradeDateMilliseconds ?? 0) / 1000),
            performance: row.performance,
            listings: listings.map((listing) => ({
              symbol: listing.symbol,
              exchange: exchangeOf(listing),
              currency: listing.currency ?? "",
            })),
          },
        ];
      }),
      minTurnover: MIN_FUND_TURNOVER,
    },
    ...meta,
    source:
      universe === usFunds
        ? "Yahoo Finance, Cboe and SEC Form N-PORT"
        : "Yahoo Finance and Deutsche Börse",
  };
}
export const europeFundSnapshot = () => funds(europeFunds);
export const usFundSnapshot = () => funds(usFunds);
