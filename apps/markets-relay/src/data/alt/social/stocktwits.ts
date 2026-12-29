import { z } from "zod";
import { decode, plain } from "../../news/feed";
import { readDocument, writeDocument } from "../../store";
import { singleFlight, startInBackground } from "../background";
import { type Cached, cached } from "../cache";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";
import {
  type SocialBoard,
  type SocialDay,
  type SocialPost,
  type SocialPosts,
  type SocialRow,
  type SocialTicker,
  socialBoardSchema,
  socialPostsSchema,
  socialTickerSchema,
} from "./types";

/**
 * StockTwits' public v2 endpoints. Registration for keys is closed; these
 * answer without one, and answer 403 with a browser challenge when they do not
 * want to serve it. A hundred requests in two minutes, four times an hour, is
 * enough for that. A challenge is a refusal: nothing is asked for half an hour.
 * robots.txt disallows query strings, so no request may carry one.
 */
const API = "https://api.stocktwits.com/api/2";
const SITE = "https://stocktwits.com";
const HEADERS = { "User-Agent": "markets-relay-archive" };
const SOURCE = "stocktwits";
const LABEL = "StockTwits";
const PACE_MS = 2_000;
const MINUTE = 60_000;

/** Past this wait a caller is refused, so a burst of tickers cannot hold up the board. */
const MAX_WAIT_MS = 20_000;

const REFUSED_MS = 30 * MINUTE;
let refusedUntil = 0;

function checkRefused() {
  if (Date.now() < refusedUntil)
    throw new AltUnavailable(
      `${LABEL} is resting after a refusal. Try again in half an hour.`,
      503,
      false,
    );
}

let nextSlot = 0;
async function slot() {
  checkRefused();
  const now = Date.now();
  if (nextSlot - now > MAX_WAIT_MS)
    throw new AltUnavailable(`${LABEL} is busy. Try again soon.`, 503, false);
  const at = Math.max(now, nextSlot);
  nextSlot = at + PACE_MS;
  if (at > now) await Bun.sleep(at - now);
  checkRefused();
}

export async function stocktwits(url: string, accept = "application/json") {
  const ask = async () => {
    await slot();
    return fetch(url, {
      headers: { ...HEADERS, Accept: accept },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
  };
  let response = await ask();
  if (!response || response.status >= 500) response = await ask();
  if (!response) throw new AltUnavailable(`${LABEL} did not answer.`);
  if (response.status === 403 || response.status === 429)
    refusedUntil = Date.now() + REFUSED_MS;
  if (response.status === 404)
    throw new AltUnavailable(
      `${LABEL} does not follow this ticker.`,
      404,
      false,
    );
  if (!response.ok)
    throw new AltUnavailable(`${LABEL} returned HTTP ${response.status}.`);
  return response.text();
}
const stocktwitsJson = async (path: string): Promise<unknown> =>
  JSON.parse(await stocktwits(`${API}${path}`));

/** `BRK-B` is `BRK.B` there and `BTC-USD` is `BTC.X`; other exchanges are not followed. */
export function toStocktwits(symbol: string): string | null {
  if (/^[A-Z0-9]{1,10}-USD$/.test(symbol)) return symbol.replace("-USD", ".X");
  if (!/^[A-Z]{1,6}(-[A-Z]{1,2})?$/.test(symbol)) return null;
  return symbol.replace("-", ".");
}
export const fromStocktwits = (symbol: string) =>
  symbol.endsWith(".X")
    ? symbol.replace(/\.X$/, "-USD")
    : symbol.replace(".", "-");

const num = z.number().nullish().catch(null);
const sentimentBody = z.object({
  data: z.array(z.object({ timestamp: z.string(), bullish: num })),
});
const volumeBody = z.object({
  data: z.array(
    z.object({
      timestamp: z.string(),
      volume_score: num,
      volume_change: num,
    }),
  ),
});

export function socialDays(sentiment: unknown, volume: unknown): SocialDay[] {
  const days = new Map<string, SocialDay>();
  const day = (date: string) => {
    const held = days.get(date) ?? {
      date,
      bullish: null,
      activity: null,
      activityChange: null,
    };
    days.set(date, held);
    return held;
  };
  for (const row of sentimentBody.parse(sentiment).data)
    day(row.timestamp).bullish = row.bullish ?? null;
  for (const row of volumeBody.parse(volume).data) {
    const held = day(row.timestamp);
    held.activity = row.volume_score ?? null;
    held.activityChange = row.volume_change ?? null;
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const messageSchema = z.object({
  id: z.number(),
  body: z.string(),
  created_at: z.string(),
  user: z.object({ username: z.string() }),
  symbols: z
    .array(z.object({ symbol: z.string() }))
    .nullish()
    .catch(null),
  likes: z.object({ total: z.number() }).nullish().catch(null),
  conversation: z.object({ replies: z.number() }).nullish().catch(null),
  entities: z
    .object({ sentiment: z.object({ basic: z.string() }).nullish() })
    .nullish()
    .catch(null),
});
const messagesBody = z.object({ messages: z.array(z.unknown()) });

export function socialPosts(body: unknown): SocialPost[] {
  return messagesBody.parse(body).messages.flatMap((raw): SocialPost[] => {
    const parsed = messageSchema.safeParse(raw);
    if (!parsed.success) return [];
    const { data: message } = parsed;
    // Plain text, not HTML: "P/E < 10 > 5" holds no tag.
    const text = decode(message.body).replace(/\s+/g, " ").trim();
    if (!text) return [];
    const tag = message.entities?.sentiment?.basic.toLowerCase();
    return [
      {
        id: String(message.id),
        text,
        time: message.created_at,
        author: message.user.username,
        likes: message.likes?.total ?? 0,
        replies: message.conversation?.replies ?? 0,
        tag: tag === "bullish" || tag === "bearish" ? tag : null,
        symbols: (message.symbols ?? []).map((item) =>
          fromStocktwits(item.symbol),
        ),
        url: `${SITE}/${encodeURIComponent(message.user.username)}/message/${message.id}`,
      },
    ];
  });
}

const trendingBody = z.object({
  symbols: z.array(
    z.object({
      symbol: z.string(),
      title: z.string(),
      instrument_class: z.string().nullish(),
      watchlist_count: num,
      trending_score: num,
      rank: num,
      trends: z.object({ summary: z.string().nullish() }).nullish(),
    }),
  ),
});
type Trending = Pick<
  SocialRow,
  "symbol" | "name" | "kind" | "rank" | "score" | "watchers" | "why"
>;
export const trendingRows = (body: unknown): Trending[] =>
  trendingBody.parse(body).symbols.map((item, index) => ({
    symbol: fromStocktwits(item.symbol),
    name: item.title,
    kind: item.instrument_class ?? null,
    rank: item.rank ?? index + 1,
    score: item.trending_score ?? null,
    watchers: item.watchlist_count ?? null,
    why: plain(item.trends?.summary ?? "") || null,
  }));

const mean = (values: number[]) =>
  values.length
    ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) /
      100
    : null;

export function withIndices(row: Trending, days: SocialDay[]): SocialRow {
  const latest = days.filter((day) => day.bullish !== null).at(-1);
  const before = latest ? days.filter((day) => day.date < latest.date) : [];
  const busy = days.filter((day) => day.activity !== null).at(-1);
  return {
    ...row,
    bullish: latest?.bullish ?? null,
    bullishWeek: mean(before.slice(-7).flatMap((day) => day.bullish ?? [])),
    activity: busy?.activity ?? null,
    activityChange: busy?.activityChange ?? null,
  };
}

function known(symbol: string) {
  const code = toStocktwits(symbol);
  if (!code)
    throw new AltUnavailable(
      `${LABEL} follows US listings and crypto only.`,
      404,
      false,
    );
  return code;
}

const wrap = <T>(cache: Cached<T>, asOf: string | null): AltResult<T> => ({
  data: cache.value,
  source: LABEL,
  asOf,
  fetchedAt: cache.fetchedAt,
  stale: cache.stale,
});

export async function socialTicker(
  symbol: string,
): Promise<AltResult<SocialTicker>> {
  const code = known(symbol);
  const cache = await cached({
    source: SOURCE,
    key: `ticker:${symbol}`,
    ttlMs: 3 * 60 * MINUTE,
    schema: socialTickerSchema,
    load: async () => ({
      symbol,
      days: socialDays(
        await stocktwitsJson(`/symbols/${code}/sentiment.json`),
        await stocktwitsJson(`/symbols/${code}/volume.json`),
      ),
    }),
  });
  return wrap(cache, cache.value.days.at(-1)?.date ?? null);
}

/** The newest posts on a ticker, or on what is trending without one. */
export async function socialMessages(
  symbol: string | null,
): Promise<AltResult<SocialPosts>> {
  const path = symbol
    ? `/streams/symbol/${known(symbol)}.json`
    : "/streams/trending.json";
  const cache = await cached({
    source: SOURCE,
    key: `posts:${symbol ?? "trending"}`,
    ttlMs: 10 * MINUTE,
    schema: socialPostsSchema,
    // People delete posts: only the current page is kept.
    versions: false,
    load: async () => ({
      symbol,
      posts: socialPosts(await stocktwitsJson(path)),
    }),
  });
  return wrap(cache, cache.value.posts[0]?.time ?? null);
}

/** What stands in for each market on the board. */
const GAUGES: [string, string][] = [
  ["SPY", "S&P 500"],
  ["QQQ", "Nasdaq 100"],
  ["DIA", "Dow Jones"],
  ["IWM", "Russell 2000"],
  ["BTC-USD", "Bitcoin"],
];
const BOARD = "board";
const LIKED = "liked";
const LIKED_MAX = 150;
const DAY = 24 * 60 * MINUTE;
const BOARD_TTL_MS = 30 * MINUTE;
/** Trending tickers whose posts are read; the rest only give their sentiment. */
const READ_POSTS = 10;

/**
 * The day's best-liked posts so far. StockTwits lists only the newest thirty
 * per ticker, so each reading adds to the last one; a post's likes are those
 * it had when it was last on the page.
 */
export function mergeLiked(
  held: SocialPost[],
  seen: SocialPost[],
  now = Date.now(),
): SocialPost[] {
  const posts = new Map([...held, ...seen].map((post) => [post.id, post]));
  return [...posts.values()]
    .filter((post) => post.likes >= 2 && now - Date.parse(post.time) < DAY)
    .sort((a, b) => b.likes - a.likes || b.time.localeCompare(a.time))
    .slice(0, LIKED_MAX);
}

async function buildBoard() {
  const trending = trendingRows(await stocktwitsJson("/trending/symbols.json"));
  const gauges = GAUGES.map(
    ([symbol, name]): Trending => ({
      symbol,
      name,
      kind: null,
      rank: null,
      score: null,
      watchers: null,
      why: null,
    }),
  );
  const held = await storedBoard();
  const before = new Map(
    [...(held?.market ?? []), ...(held?.trending ?? [])].map((row) => [
      row.symbol,
      row,
    ]),
  );
  const toRead = new Set(
    trending.slice(0, READ_POSTS).map((row) => row.symbol),
  );
  let missed = 0;
  const rows: SocialRow[] = [];
  const seen: SocialPost[] = [];
  const read = async (symbol: string | null) => {
    const result = await socialMessages(symbol).catch(() => null);
    seen.push(...(result?.data.posts ?? []));
  };
  await read(null);
  for (const row of [...gauges, ...trending]) {
    const days = await socialTicker(row.symbol).then(
      (result) => result.data.days,
      (error: unknown) => {
        if (error instanceof AltUnavailable && error.status === 404) return [];
        missed++;
        return null;
      },
    );
    const previous = before.get(row.symbol);
    rows.push(
      days || !previous
        ? withIndices(row, days ?? [])
        : { ...previous, ...row },
    );
    if (row.symbol === "SPY" || toRead.has(row.symbol)) await read(row.symbol);
  }
  if (missed > rows.length / 4 || rows.every((row) => row.bullish === null))
    throw new AltUnavailable(`${LABEL} gave no sentiment.`);
  checkRefused();
  await writeDocument(SOURCE, BOARD, {
    market: rows.slice(0, gauges.length),
    trending: rows.slice(gauges.length),
  } satisfies SocialBoard);
  await writeDocument(
    SOURCE,
    LIKED,
    {
      symbol: null,
      posts: mergeLiked(await storedLiked(), seen),
    } satisfies SocialPosts,
    { versions: false },
  );
}

async function storedBoard(): Promise<SocialBoard | null> {
  const stored = await readDocument(SOURCE, BOARD);
  const parsed = stored ? socialBoardSchema.safeParse(stored.value) : null;
  return parsed?.success ? parsed.data : null;
}

async function storedLiked(): Promise<SocialPost[]> {
  const stored = await readDocument(SOURCE, LIKED);
  const parsed = stored ? socialPostsSchema.safeParse(stored.value) : null;
  return parsed?.success ? parsed.data.posts : [];
}

const boardFresh = (fetchedAt: number) =>
  Date.now() - fetchedAt < BOARD_TTL_MS - MINUTE;

export async function warmBoard() {
  const stored = await readDocument(SOURCE, BOARD);
  if (stored && boardFresh(stored.fetchedAt)) return;
  await singleFlight("stocktwits-board", buildBoard);
}

export async function socialBoard(): Promise<AltResult<SocialBoard>> {
  const stored = await readDocument(SOURCE, BOARD);
  const parsed = stored ? socialBoardSchema.safeParse(stored.value) : null;
  if (!stored || !boardFresh(stored.fetchedAt))
    startInBackground("stocktwits-board", buildBoard);
  if (!stored || !parsed?.success) {
    checkRefused();
    throw new AltUnavailable(
      `${LABEL} is being read. Try again in a few minutes.`,
      503,
    );
  }
  return {
    data: parsed.data,
    source: LABEL,
    asOf: new Date(stored.fetchedAt).toISOString(),
    fetchedAt: stored.fetchedAt,
    stale: Date.now() - stored.fetchedAt > 3 * BOARD_TTL_MS,
  };
}

export async function socialLiked(): Promise<AltResult<SocialPosts>> {
  const board = await socialBoard();
  return { ...board, data: { symbol: null, posts: await storedLiked() } };
}

const articlesProps = z.object({
  props: z.object({
    pageProps: z.object({
      articles: z.array(
        z.object({
          sid: z.string(),
          headline: z.string(),
          summary: z.string().nullish(),
          created_at: z.string(),
          symbol_codes: z.array(z.string()).nullish(),
        }),
      ),
    }),
  }),
});
export type SocialArticle = {
  id: string;
  title: string;
  summary: string | undefined;
  time: number;
  symbols: string[];
  url: string;
};
const locations = (sitemap: string) =>
  new Map(
    [...sitemap.matchAll(/<loc>([^<]+\/([A-Za-z0-9]+))<\/loc>/g)].map(
      (match) => [match[2] ?? "", match[1] ?? ""] as const,
    ),
  );

/** The page lists tickers and summaries, the news sitemap the links. */
export function socialArticles(page: string, sitemap: string): SocialArticle[] {
  const json = page.match(
    /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
  )?.[1];
  if (!json)
    throw new AltUnavailable(`${LABEL} news came in an unknown format.`);
  const links = locations(sitemap);
  return articlesProps
    .parse(JSON.parse(json))
    .props.pageProps.articles.flatMap((article): SocialArticle[] => {
      const url = links.get(article.sid);
      const time = Date.parse(article.created_at);
      const symbols = (article.symbol_codes ?? []).map(fromStocktwits);
      if (!url || !Number.isFinite(time) || !symbols.length) return [];
      return [
        {
          id: article.sid,
          title: plain(article.headline),
          summary: plain(article.summary ?? "").slice(0, 600) || undefined,
          time: Math.floor(time / 1000),
          symbols,
          url,
        },
      ];
    });
}

export async function readArticles() {
  return socialArticles(
    await stocktwits(`${SITE}/news-articles`, "text/html"),
    await stocktwits(`${SITE}/sitemap/latest_st_articles.xml`, "text/xml"),
  );
}

export function symbolParam(params: URLSearchParams) {
  const symbol = params.get("symbol")?.trim().toUpperCase() ?? "";
  if (!/^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/.test(symbol))
    throw new AltBadRequest("symbol is required.");
  return symbol;
}
