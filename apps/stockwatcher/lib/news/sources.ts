import "server-only";
import { z } from "zod";
import { newsWire as yahooWire } from "../market";
import { relayDataset } from "../relay-datasets";
import {
  type Company,
  type NewsItem,
  type NewsSource,
  type NewsSourceId,
  newsSources,
} from "./types";

const newsItem = z.object({
  id: z.string(),
  source: z.enum(newsSources),
  publisher: z.string(),
  title: z.string(),
  url: z.string(),
  time: z.number(),
  symbols: z.array(z.string()),
  summary: z.string().optional(),
});
const relayItems = z.object({ items: z.array(newsItem) });

const fromRelay = (source: Exclude<NewsSourceId, "yahoo">) => ({
  fetch: async (key: string, companies: Company[]): Promise<NewsItem[]> =>
    (
      await relayDataset(
        "news.source",
        {
          source,
          key,
          symbols:
            source === "wires" || source === "stocktwits"
              ? companies.map((company) => company.symbol).join(",")
              : undefined,
        },
        relayItems,
      )
    ).data.items,
});

const byPerSymbol = (limit: number) => (companies: Company[]) =>
  companies.slice(0, limit).map((company) => company.symbol);

const yahoo: NewsSource = {
  id: "yahoo",
  ttlMs: 5 * 60_000,
  keys: byPerSymbol(40),
  fetch: async (symbol) =>
    (await yahooWire([symbol])).map((item) => ({
      id: item.id,
      source: "yahoo",
      publisher: item.publisher,
      title: item.title,
      url: item.url,
      time: item.time,
      symbols: item.symbols,
    })),
};

const sec: NewsSource = {
  id: "sec",
  ttlMs: 10 * 60_000,
  keys: byPerSymbol(15),
  ...fromRelay("sec"),
};

const google: NewsSource = {
  id: "google",
  ttlMs: 10 * 60_000,
  keys: byPerSymbol(12),
  ...fromRelay("google"),
};

const gdelt: NewsSource = {
  id: "gdelt",
  ttlMs: 20 * 60_000,
  keys: (companies) =>
    companies.length
      ? [
          companies
            .slice(0, 10)
            .map((company) => company.symbol)
            .sort()
            .join(","),
        ]
      : [],
  ...fromRelay("gdelt"),
};

const finnhub: NewsSource = {
  id: "finnhub",
  ttlMs: 10 * 60_000,
  keys: (companies) =>
    byPerSymbol(15)(
      companies.filter((company) => /^[A-Z.]{1,6}$/.test(company.symbol)),
    ),
  ...fromRelay("finnhub"),
};

const wires: NewsSource = {
  id: "wires",
  ttlMs: 10 * 60_000,
  keys: (companies) => (companies.length ? ["feeds"] : []),
  ...fromRelay("wires"),
};

const stocktwits: NewsSource = {
  id: "stocktwits",
  ttlMs: 10 * 60_000,
  keys: (companies) => (companies.length ? ["feeds"] : []),
  ...fromRelay("stocktwits"),
};

export const sources: NewsSource[] = [
  sec,
  wires,
  finnhub,
  yahoo,
  stocktwits,
  google,
  gdelt,
];
