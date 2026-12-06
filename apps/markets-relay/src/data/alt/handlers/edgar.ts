import { z } from "zod";
import { allTickers, lookupCik, secFetch } from "../../sec-data";
import { resolveName } from "../entities";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { readThrough } from "../passthrough";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";

const SOURCE = "SEC EDGAR";
const HOSTS = new Set(["www.sec.gov", "data.sec.gov", "efts.sec.gov"]);
const MAX_BYTES = 60_000_000;
const MAX_TEXT_CHARS = 15_000_000;
const DAY = 86_400;

function target(params: URLSearchParams) {
  const host = params.get("host") ?? "";
  const path = params.get("path") ?? "";
  if (!HOSTS.has(host)) throw new AltBadRequest("host is not allowed.");
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.length > 800 ||
    path.includes("..") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejects control characters in a forwarded path
    /[\u0000-\u001f\s]/.test(path.replace(/%20/g, ""))
  )
    throw new AltBadRequest("path is not allowed.");
  const raw = Number(
    params.get("ttl") ?? (path.startsWith("/Archives/") ? 7 * DAY : 3600),
  );
  if (!Number.isInteger(raw) || raw < 5 || raw > 30 * DAY)
    throw new AltBadRequest("ttl must be 5 to 2592000 seconds.");
  return {
    url: `https://${host}${path}`,
    key: `${host}${path}`,
    ttlMs: raw * 1000,
  };
}

async function load(url: string) {
  try {
    return await secFetch(url, { timeoutMs: 30_000, maxBytes: MAX_BYTES });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "SEC EDGAR failed.";
    const missing = /HTTP 404/.test(message);
    throw new AltUnavailable(message, missing ? 404 : 502, !missing);
  }
}

const envelope = <T>(
  data: T,
  cache: { fetchedAt: number; stale: boolean },
): AltResult<T> => ({
  data,
  source: SOURCE,
  asOf: null,
  fetchedAt: cache.fetchedAt,
  stale: cache.stale,
});

const company = z.object({ cik: z.string(), name: z.string() }).nullable();
const tickers = z.array(
  z.object({ ticker: z.string(), cik: z.string(), name: z.string() }),
);

export const handlers: AltHandlers = {
  "sec.json": async (params) => {
    const { url, key, ttlMs } = target(params);
    const cache = await readThrough({
      source: "sec.json",
      key,
      ttlMs,
      schema: z.unknown(),
      versions: false,
      load: async () => (await load(url)).json(),
    });
    return envelope(cache.value, cache);
  },

  "sec.text": async (params) => {
    const { url, key, ttlMs } = target(params);
    const cache = await readThrough({
      source: "sec.text",
      key,
      ttlMs,
      schema: z.string(),
      versions: false,
      load: async () => {
        const text = await (await load(url)).text();
        if (text.length > MAX_TEXT_CHARS)
          throw new AltUnavailable(
            "The SEC document is too large to process.",
            413,
            false,
          );
        return text;
      },
    });
    return envelope(cache.value, cache);
  },

  "sec.company": async (params) => {
    const symbol = params.get("symbol")?.trim().toUpperCase();
    if (!symbol) throw new AltBadRequest("symbol is required.");
    const found = await lookupCik(symbol).catch(() => {
      throw new AltUnavailable("SEC EDGAR is unavailable right now.");
    });
    return {
      data: company.parse(found),
      source: SOURCE,
      asOf: null,
      fetchedAt: Date.now(),
      stale: false,
    };
  },

  "entities.resolve": async (params) => {
    const name = params.get("name")?.trim() ?? "";
    if (!name || name.length > 200)
      throw new AltBadRequest("name is required.");
    const resolved = await resolveName(name).catch(() => {
      throw new AltUnavailable("SEC EDGAR is unavailable right now.");
    });
    return {
      data: resolved,
      source: SOURCE,
      asOf: null,
      fetchedAt: Date.now(),
      stale: false,
    };
  },

  "sec.tickers": async () => {
    const cache = await readThrough({
      source: "sec.tickers",
      key: "all",
      ttlMs: 24 * 3_600_000,
      schema: tickers,
      versions: false,
      load: allTickers,
    });
    return envelope(cache.value, cache);
  },
};

export const warmers: AltWarmer[] = [];
