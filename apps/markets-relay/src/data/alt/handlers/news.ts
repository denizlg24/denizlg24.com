import { z } from "zod";
import { parseFeed } from "../../news/feed";
import { lookupCik, secFetch } from "../../sec-data";
import { writeDocument } from "../../store";
import { cached } from "../cache";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { altText } from "../http";
import { readArticles } from "../social/stocktwits";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";

const itemSchema = z.object({
  id: z.string(),
  source: z.string(),
  publisher: z.string(),
  title: z.string(),
  url: z.string(),
  time: z.number(),
  symbols: z.array(z.string()),
  summary: z.string().optional(),
});
type Item = z.infer<typeof itemSchema>;
const itemsSchema = z.array(itemSchema);

const fetchText = (label: string, url: string, timeoutMs = 12_000) =>
  altText(label, url, {
    timeoutMs,
    headers: {
      Accept: "application/rss+xml, application/xml, application/json, */*",
    },
  });

const legalSuffix =
  /[,.]?\s+(inc|corp|corporation|co|ltd|plc|holdings|group|sa|nv|ag)\.?$/i;

/** "NVIDIA CORP" becomes "NVIDIA": the name a headline would use. */
function nameFor(symbol: string, registered: string | null) {
  let name = (registered ?? symbol).trim();
  for (let previous = ""; previous !== name; ) {
    previous = name;
    name = name.replace(legalSuffix, "").trim();
  }
  return name;
}

async function registeredName(symbol: string) {
  if (!/^[A-Z.]{1,6}$/.test(symbol)) return null;
  return (await lookupCik(symbol).catch(() => null))?.name ?? null;
}

const eightKItems: Record<string, string> = {
  "1.01": "material agreement",
  "1.02": "agreement terminated",
  "1.03": "bankruptcy",
  "2.01": "acquisition or disposal",
  "2.02": "results of operations",
  "2.03": "new debt obligation",
  "2.05": "restructuring costs",
  "2.06": "impairment",
  "3.01": "listing notice",
  "3.02": "unregistered share sale",
  "4.01": "auditor change",
  "4.02": "non-reliance on financials",
  "5.01": "change in control",
  "5.02": "officer or director change",
  "5.03": "bylaws amended",
  "5.07": "shareholder vote",
  "7.01": "Regulation FD disclosure",
  "8.01": "other events",
};

const submissions = z.object({
  name: z.string(),
  filings: z.object({
    recent: z.object({
      accessionNumber: z.array(z.string()),
      filingDate: z.array(z.string()),
      acceptanceDateTime: z.array(z.string()),
      form: z.array(z.string()),
      primaryDocument: z.array(z.string()),
      items: z.array(z.string()).optional(),
    }),
  }),
});

const secForms = new Set(["8-K", "8-K/A", "6-K", "4"]);
const secWindowDays = 14;

async function secItems(symbol: string): Promise<Item[]> {
  const company = await lookupCik(symbol);
  if (!company) return [];
  const response = await secFetch(
    `https://data.sec.gov/submissions/CIK${company.cik.padStart(10, "0")}.json`,
    { maxBytes: 20_000_000 },
  );
  const data = submissions.parse(await response.json());
  const recent = data.filings.recent;
  const since = Date.now() - secWindowDays * 86_400_000;
  const items: Item[] = [];
  for (let i = 0; i < recent.form.length && items.length < 12; i++) {
    const form = recent.form[i] ?? "";
    if (!secForms.has(form)) continue;
    const accepted = Date.parse(recent.acceptanceDateTime[i] ?? "");
    const time = Number.isFinite(accepted)
      ? accepted
      : Date.parse(recent.filingDate[i] ?? "");
    if (!Number.isFinite(time) || time < since) break;
    const accession = recent.accessionNumber[i] ?? "";
    const described =
      form === "4"
        ? "insider transaction (Form 4)"
        : (recent.items?.[i] ?? "")
            .split(",")
            .map((code) => eightKItems[code.trim()])
            .filter(Boolean)
            .join(", ") || form;
    items.push({
      id: `sec:${accession}`,
      source: "sec",
      publisher: "SEC EDGAR",
      title: `${data.name} files ${form}: ${described}`,
      url: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/${accession.replace(/-/g, "")}/${recent.primaryDocument[i] ?? ""}`,
      time: Math.floor(time / 1000),
      symbols: [symbol],
    });
  }
  return items;
}

async function googleItems(symbol: string): Promise<Item[]> {
  const name = nameFor(symbol, await registeredName(symbol));
  const query = `"${name}" OR "${symbol} stock" when:3d`;
  const xml = await fetchText(
    "Google News",
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
  );
  return parseFeed(xml)
    .slice(0, 15)
    .map((entry) => ({
      id: `google:${entry.link}`,
      source: "google",
      publisher: entry.source ?? "Google News",
      title: entry.source
        ? entry.title.replace(
            new RegExp(
              ` - ${entry.source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
            ),
            "",
          )
        : entry.title,
      url: entry.link,
      time: entry.time,
      symbols: [symbol],
    }));
}

const gdeltArticles = z.object({
  articles: z
    .array(
      z.object({
        url: z.string(),
        title: z.string(),
        seendate: z.string(),
        domain: z.string(),
      }),
    )
    .optional(),
});

/** GDELT allows one request every five seconds per client. */
let gdeltNext = 0;
async function gdeltSlot() {
  const now = Date.now();
  const slot = Math.max(now, gdeltNext);
  gdeltNext = slot + 5_500;
  if (slot > now)
    await new Promise((resolve) => setTimeout(resolve, slot - now));
}

const gdeltTime = (seen: string) => {
  const match = seen.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return 0;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  return Math.floor(
    Date.UTC(
      year ?? 0,
      (month ?? 1) - 1,
      day ?? 1,
      hour ?? 0,
      minute ?? 0,
      second ?? 0,
    ) / 1000,
  );
};

async function gdeltItems(symbols: string[]): Promise<Item[]> {
  const targets = (
    await Promise.all(
      symbols.map(async (symbol) => ({
        symbol,
        name: nameFor(symbol, await registeredName(symbol)),
      })),
    )
  ).filter((company) => company.name.length >= 3);
  if (!targets.length) return [];
  const query = `(${targets.map((company) => `"${company.name}"`).join(" OR ")}) sourcelang:english`;
  await gdeltSlot();
  const body = await fetchText(
    "GDELT",
    `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=75&timespan=2d&sort=datedesc`,
    20_000,
  );
  const parsed = gdeltArticles.safeParse(JSON.parse(body));
  if (!parsed.success) return [];
  return (parsed.data.articles ?? []).flatMap((article): Item[] => {
    const lower = article.title.toLowerCase();
    const matched = targets
      .filter((company) => lower.includes(company.name.toLowerCase()))
      .map((company) => company.symbol);
    if (!matched.length || !article.url.startsWith("https://")) return [];
    return [
      {
        id: `gdelt:${article.url}`,
        source: "gdelt",
        publisher: article.domain,
        title: article.title,
        url: article.url,
        time: gdeltTime(article.seendate),
        symbols: matched,
      },
    ];
  });
}

const finnhubNews = z.array(
  z.object({
    id: z.number(),
    headline: z.string(),
    url: z.string(),
    source: z.string(),
    datetime: z.number(),
    summary: z.string().optional(),
  }),
);

const finnhubKey = () => process.env.FINNHUB_API_KEY?.trim() || null;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function finnhubItems(symbol: string, token: string): Promise<Item[]> {
  const now = Date.now();
  const body = await fetchText(
    "Finnhub",
    `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(symbol)}&from=${isoDay(now - 3 * 86_400_000)}&to=${isoDay(now)}&token=${token}`,
  );
  const parsed = finnhubNews.safeParse(JSON.parse(body));
  if (!parsed.success) return [];
  return parsed.data
    .filter((item) => item.url.startsWith("https://") && item.headline)
    .slice(0, 15)
    .map((item) => ({
      id: `finnhub:${item.id}`,
      source: "finnhub",
      publisher: item.source,
      title: item.headline,
      url: item.url,
      time: item.datetime,
      symbols: [symbol],
      summary: item.summary?.slice(0, 600) || undefined,
    }));
}

/** Company-news feeds of the wires that serve server requests (GlobeNewswire refuses them). */
const wireFeeds = [
  {
    publisher: "PR Newswire",
    url: "https://www.prnewswire.com/rss/news-releases-list.rss",
  },
  {
    publisher: "PR Newswire",
    url: "https://www.prnewswire.com/rss/financial-services-latest-news/financial-services-latest-news-list.rss",
  },
  {
    publisher: "Business Wire",
    url: "https://feed.businesswire.com/rss/home/?rss=G1QFDERJXkJeGVtRWA==",
  },
];

const listingTag =
  /\b(?:NYSE(?:\s+American)?|NASDAQ|Nasdaq(?:GS|GM|CM)?|AMEX|TSX(?:-V)?|OTCQX|OTCQB|LSE|ASX)\s*:\s*([A-Z][A-Z.]{0,6})\b/g;

/** Every wire release that names a listing, so one cached read serves every watchlist. */
async function wireItems(): Promise<Item[]> {
  const feeds = await Promise.allSettled(
    wireFeeds.map(async (feed) => ({
      feed,
      entries: parseFeed(await fetchText(feed.publisher, feed.url)),
    })),
  );
  return feeds.flatMap((result) => {
    if (result.status !== "fulfilled") return [];
    const { feed, entries } = result.value;
    return entries.flatMap((entry): Item[] => {
      const tagged = [
        ...`${entry.title} ${entry.summary}`.matchAll(listingTag),
      ].map((match) => (match[1] ?? "").replace(/\.$/, ""));
      const symbols = [...new Set(tagged)].filter(Boolean);
      return symbols.length
        ? [
            {
              id: `wires:${entry.link}`,
              source: "wires",
              publisher: feed.publisher,
              title: entry.title,
              url: entry.link,
              time: entry.time,
              symbols,
              summary: entry.summary || undefined,
            },
          ]
        : [];
    });
  });
}

const TEN_MINUTES = 10 * 60_000;

/**
 * Every item is also kept as a document of its own, keyed by id, so the first
 * version row of `news.item` is when the relay first saw the story.
 */
async function archiveItems(items: Item[]) {
  for (let i = 0; i < items.length; i += 20)
    await Promise.all(
      items
        .slice(i, i + 20)
        .map((item) => writeDocument("news.item", item.id, item)),
    );
}

const remember = (load: () => Promise<Item[]>) => async (): Promise<Item[]> => {
  const items = await load();
  archiveItems(items).catch((error: unknown) =>
    console.warn("[markets-relay] news archive failed", {
      error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    }),
  );
  return items;
};
const SYMBOL = /^[A-Za-z0-9.^=-]{1,20}$/;

const publishers: Record<string, string> = {
  sec: "SEC EDGAR filings",
  wires: "PR Newswire and Business Wire releases",
  finnhub: "Finnhub company news",
  google: "Google News",
  gdelt: "GDELT",
  stocktwits: "Stocktwits newsroom",
};
/** One read serves every symbol list: `key` is not a symbol. */
const sharedFeeds: Record<string, () => Promise<Item[]>> = {
  wires: wireItems,
  stocktwits: async () =>
    (await readArticles()).map((article) => ({
      ...article,
      id: `stocktwits:${article.id}`,
      source: "stocktwits",
      publisher: "Stocktwits",
    })),
};

async function newsSource(
  params: URLSearchParams,
): Promise<AltResult<{ items: Item[] }>> {
  const source = params.get("source") ?? "";
  const key = (params.get("key") ?? "").trim().toUpperCase();
  if (!Object.hasOwn(publishers, source))
    throw new AltBadRequest(
      `source takes ${Object.keys(publishers).join(", ")}.`,
    );
  const symbols = key.split(",").filter(Boolean);
  const shared = Object.hasOwn(sharedFeeds, source)
    ? sharedFeeds[source]
    : undefined;
  if (!shared && (symbols.length === 0 || symbols.length > 12))
    throw new AltBadRequest("key takes 1 to 12 symbols.");
  if (symbols.some((symbol) => !SYMBOL.test(symbol)))
    throw new AltBadRequest("key is not a symbol list.");
  const label = publishers[source] ?? source;
  const done = (cache: {
    value: Item[];
    fetchedAt: number;
    stale: boolean;
  }) => ({
    data: { items: cache.value },
    source: label,
    asOf: null,
    fetchedAt: cache.fetchedAt,
    stale: cache.stale,
  });

  if (shared) {
    const wanted = new Set(
      (params.get("symbols") ?? "")
        .toUpperCase()
        .split(",")
        .filter((symbol) => SYMBOL.test(symbol)),
    );
    const cache = await cached({
      source: `news.${source}`,
      key: "feeds",
      ttlMs: TEN_MINUTES,
      schema: itemsSchema,
      versions: false,
      load: remember(shared),
    });
    return done({
      ...cache,
      value:
        params.get("symbols") === "*"
          ? cache.value
          : cache.value.flatMap((item) => {
              const matched = item.symbols.filter((symbol) =>
                wanted.has(symbol),
              );
              return matched.length ? [{ ...item, symbols: matched }] : [];
            }),
    });
  }

  const [first = ""] = symbols;
  if (source === "finnhub") {
    const token = finnhubKey();
    if (!token)
      throw new AltUnavailable("Finnhub is not configured.", 503, false);
    return done(
      await cached({
        source: "news.finnhub",
        key: first,
        ttlMs: TEN_MINUTES,
        schema: itemsSchema,
        versions: false,
        load: remember(() => finnhubItems(first, token)),
      }),
    );
  }
  if (source === "gdelt")
    return done(
      await cached({
        source: "news.gdelt",
        key: [...symbols].sort().join(","),
        ttlMs: 2 * TEN_MINUTES,
        schema: itemsSchema,
        versions: false,
        load: remember(() => gdeltItems(symbols)),
      }),
    );
  return done(
    await cached({
      source: `news.${source}`,
      key: first,
      ttlMs: TEN_MINUTES,
      schema: itemsSchema,
      versions: false,
      load: remember(() =>
        source === "sec" ? secItems(first) : googleItems(first),
      ),
    }),
  );
}

export const handlers: AltHandlers = { "news.source": newsSource };

export const warmers: AltWarmer[] = [
  {
    name: "news-wires",
    everyMs: TEN_MINUTES,
    run: () =>
      newsSource(new URLSearchParams({ source: "wires", key: "feeds" })),
  },
  {
    name: "news-stocktwits",
    everyMs: TEN_MINUTES,
    run: () =>
      newsSource(new URLSearchParams({ source: "stocktwits", key: "feeds" })),
  },
];
