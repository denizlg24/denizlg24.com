import { z } from "zod";
import { usMarketHours } from "../../../archive/feargreed";
import { fredSeries } from "../../fred";
import { famaFrenchRows } from "../../french";
import { RelayUnavailable, relayGet } from "../../local";
import {
  type ComparisonKey,
  comparisonOffsets,
  yieldCurve,
} from "../../treasury";
import { cached } from "../cache";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { altJson } from "../http";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";

const HOUR = 3_600_000;
const looseObject = z.record(z.string(), z.unknown());

const result = <T>(
  data: T,
  source: string,
  cache: { fetchedAt: number; stale: boolean },
  asOf: string | null = null,
): AltResult<T> => ({
  data,
  source,
  asOf,
  fetchedAt: cache.fetchedAt,
  stale: cache.stale,
});

const macroSeries = z.object({
  id: z.string(),
  title: z.string().nullable(),
  frequency: z.string().nullable(),
  units: z.string().nullable(),
  observations: z.array(z.object({ date: z.string(), value: z.number() })),
  source: z.enum(["FRED API", "FRED"]),
});

async function fredFull(params: URLSearchParams) {
  const id = params.get("id")?.trim().toUpperCase() ?? "";
  if (!/^[A-Z0-9_.-]{1,40}$/.test(id))
    throw new AltBadRequest("id must be a FRED series id.");
  const from = params.get("from") ?? undefined;
  if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from))
    throw new AltBadRequest("from must be YYYY-MM-DD.");
  const withTitle = params.get("title") === "1";
  const cache = await cached({
    source: "fred.full",
    key: `${id}:${withTitle ? "titled" : "bare"}`,
    ttlMs: HOUR,
    schema: macroSeries,
    versions: false,
    load: () =>
      fredSeries(id, undefined, withTitle).catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : "FRED is unavailable.";
        throw /has no series/.test(message)
          ? new AltUnavailable(message, 404, false)
          : new AltUnavailable(message);
      }),
  });
  const series = from
    ? {
        ...cache.value,
        observations: cache.value.observations.filter(
          (item) => item.date >= from,
        ),
      }
    : cache.value;
  return result(
    series,
    "Federal Reserve Bank of St. Louis (FRED)",
    cache,
    series.observations.at(-1)?.date ?? null,
  );
}

const parCurves = z.array(
  z.object({
    label: z.string(),
    requested: z.string().nullable(),
    date: z.string(),
    yields: z.record(z.string(), z.number()),
  }),
);

const isComparison = (value: string): value is ComparisonKey =>
  Object.hasOwn(comparisonOffsets, value);

async function treasuryPar(params: URLSearchParams) {
  const compare = (params.get("compare") ?? "")
    .split(",")
    .filter(Boolean)
    .map((item) => {
      if (!isComparison(item))
        throw new AltBadRequest(
          `compare takes ${Object.keys(comparisonOffsets).join(", ")}.`,
        );
      return item;
    });
  const on = params.get("on") ?? undefined;
  if (on !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(on))
    throw new AltBadRequest("on must be YYYY-MM-DD.");
  const cache = await cached({
    source: "treasury.par",
    key: `${on ?? "latest"}:${compare.join(",")}`,
    ttlMs: 30 * 60_000,
    schema: parCurves,
    load: () =>
      yieldCurve(compare, on).catch((error: unknown) => {
        throw new AltUnavailable(
          error instanceof Error
            ? error.message
            : "Treasury curve unavailable.",
        );
      }),
  });
  return result(
    cache.value,
    "U.S. Treasury daily par yield curve",
    cache,
    cache.value[0]?.date ?? null,
  );
}

const CNN_ENDPOINT =
  "https://production.dataviz.cnn.io/index/fearandgreed/graphdata";
/** CNN answers 418 to anything that does not look like a page on cnn.com. */
const CNN_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Referer: "https://www.cnn.com/markets/fear-and-greed",
  Origin: "https://www.cnn.com",
};

/** The full CNN document; the archive collector already keeps its snapshots, so no version per refresh. */
async function fearGreedCurrent() {
  const cache = await cached({
    source: "feargreed.current",
    key: "graphdata",
    ttlMs: usMarketHours(new Date()) ? 60_000 : 15 * 60_000,
    schema: looseObject,
    versions: false,
    load: async () =>
      looseObject.parse(
        await altJson("CNN Fear & Greed", CNN_ENDPOINT, {
          headers: CNN_HEADERS,
          timeoutMs: 10_000,
        }),
      ),
  });
  return result(cache.value, "CNN Fear & Greed", cache);
}

const fearGreedRows = z.object({
  rows: z.array(
    z.object({
      day: z.string(),
      score: z.number(),
      rating: z.string().nullable(),
    }),
  ),
});

async function fearGreedDaily(params: URLSearchParams) {
  const from = params.get("from") ?? undefined;
  if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from))
    throw new AltBadRequest("from must be YYYY-MM-DD.");
  const body = await relayGet(fearGreedRows, "/v1/archive/fear-greed", {
    view: "daily",
    from,
    limit: 5000,
  }).catch((error: unknown) => {
    if (error instanceof RelayUnavailable)
      throw new AltUnavailable(
        error.message,
        error.status,
        error.status !== 503,
      );
    throw error;
  });
  const rows = [...body.rows].sort((a, b) => a.day.localeCompare(b.day));
  return {
    data: { rows },
    source: "CNN Fear & Greed (relay archive)",
    asOf: rows.at(-1)?.day ?? null,
    fetchedAt: Date.now(),
    stale: false,
  } satisfies AltResult<z.infer<typeof fearGreedRows>>;
}

const frenchRows = z.object({
  rows: z.array(
    z.object({
      day: z.number(),
      mkt: z.number(),
      smb: z.number(),
      hml: z.number(),
      rmw: z.number(),
      cma: z.number(),
      mom: z.number(),
      rf: z.number(),
    }),
  ),
});

async function frenchFactors() {
  const cache = await cached({
    source: "french.factors",
    key: "daily-5f-mom",
    ttlMs: 24 * HOUR,
    schema: frenchRows,
    versions: false,
    load: async () => ({ rows: await famaFrenchRows() }),
  });
  const last = cache.value.rows.at(-1);
  return result(
    cache.value,
    "Kenneth R. French data library",
    cache,
    last ? new Date(last.day * 86_400_000).toISOString().slice(0, 10) : null,
  );
}

const MOEX_BOARD =
  "https://iss.moex.com/iss/engines/stock/markets/shares/boards/TQBR";
const MOEX_PATH = /^\/securities(?:\/[A-Za-z0-9]{1,12}\/candles)?\.json$/;
const MOEX_QUERY = [
  "securities",
  "iss.only",
  "from",
  "till",
  "interval",
  "start",
];

async function moexIss(params: URLSearchParams) {
  const path = params.get("path") ?? "";
  if (!MOEX_PATH.test(path)) throw new AltBadRequest("path is not allowed.");
  const query: Record<string, string> = { "iss.meta": "off", lang: "en" };
  for (const name of MOEX_QUERY) {
    const value = params.get(name);
    if (value === null || value === "") continue;
    if (!/^[A-Za-z0-9,._-]{1,300}$/.test(value))
      throw new AltBadRequest(`${name} is not valid.`);
    query[name] = value;
  }
  const search = new URLSearchParams(query);
  search.sort();
  const cache = await cached({
    source: "moex.iss",
    key: `${path}?${search}`,
    ttlMs: 120_000,
    schema: looseObject,
    versions: false,
    load: async () =>
      looseObject.parse(
        await altJson("Moscow Exchange", `${MOEX_BOARD}${path}?${search}`, {
          timeoutMs: 8_000,
        }),
      ),
  });
  return result(cache.value, "Moscow Exchange", cache);
}

async function nasdaqEarnings(params: URLSearchParams) {
  const date = params.get("date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw new AltBadRequest("date must be YYYY-MM-DD.");
  const cache = await cached({
    source: "nasdaq.earnings",
    key: date,
    ttlMs: HOUR,
    schema: looseObject,
    load: async () =>
      looseObject.parse(
        await altJson(
          "Nasdaq earnings calendar",
          `https://api.nasdaq.com/api/calendar/earnings?date=${date}`,
          { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 10_000 },
        ),
      ),
  });
  return result(cache.value, "Nasdaq earnings calendar", cache, date);
}

const apeWisdom = z.object({
  results: z.array(
    z.object({
      ticker: z.string(),
      name: z.string(),
      mentions: z.number(),
      mentions_24h_ago: z.number().nullable(),
      rank: z.number(),
      upvotes: z.number(),
    }),
  ),
});

/** Current page 1 only; the archive's wsb collector keeps the history. */
async function apeWisdomMentions() {
  const cache = await cached({
    source: "apewisdom.mentions",
    key: "wallstreetbets:1",
    ttlMs: 10 * 60_000,
    schema: apeWisdom,
    versions: false,
    load: async () =>
      apeWisdom.parse(
        await altJson(
          "ApeWisdom",
          "https://apewisdom.io/api/v1.0/filter/wallstreetbets/page/1",
          { timeoutMs: 10_000 },
        ),
      ),
  });
  return result(cache.value, "ApeWisdom (r/wallstreetbets)", cache);
}

export const handlers: AltHandlers = {
  "apewisdom.mentions": apeWisdomMentions,
  "fred.full": fredFull,
  "treasury.par": treasuryPar,
  "feargreed.current": fearGreedCurrent,
  "feargreed.daily": fearGreedDaily,
  "french.factors": frenchFactors,
  "moex.iss": moexIss,
  "nasdaq.earnings": nasdaqEarnings,
};

export const warmers: AltWarmer[] = [
  {
    name: "treasury-par",
    everyMs: 60 * 60_000,
    run: () => treasuryPar(new URLSearchParams()),
  },
];
