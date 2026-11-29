import { z } from "zod";
import { yahooAuthedJson, yahooJson } from "../../yahoo/http";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { readThrough } from "../passthrough";
import { AltBadRequest, type AltResult } from "../types";

const SOURCE = "Yahoo Finance";
const rawSchema = z.record(z.string(), z.unknown());
const SYMBOL = /^[A-Za-z0-9^][A-Za-z0-9.^=_-]{0,29}$/;
const HOUR = 3600;

function symbolParam(params: URLSearchParams, name = "symbol") {
  const value = params.get(name)?.trim() ?? "";
  if (!SYMBOL.test(value)) throw new AltBadRequest(`${name} is not a symbol.`);
  return value;
}

function ttlMs(params: URLSearchParams, fallbackSeconds: number) {
  const raw = params.get("ttl");
  if (raw === null || raw === "") return fallbackSeconds * 1000;
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 86_400)
    throw new AltBadRequest("ttl must be 5 to 86400 seconds.");
  return seconds * 1000;
}

function pick(params: URLSearchParams, names: readonly string[]) {
  const query: Record<string, string> = {};
  for (const name of names) {
    const value = params.get(name);
    if (value === null || value === "") continue;
    if (!/^[A-Za-z0-9,._-]{1,300}$/.test(value))
      throw new AltBadRequest(`${name} is not valid.`);
    query[name] = value;
  }
  return query;
}

/** Window bounds move every second; an hour bucket lets callers share one cached chart. */
function bucketBounds(query: Record<string, string>) {
  for (const name of ["period1", "period2"]) {
    const raw = query[name];
    if (raw === undefined) continue;
    const seconds = Number(raw);
    if (!Number.isInteger(seconds) || seconds < 0)
      throw new AltBadRequest(`${name} must be unix seconds.`);
    query[name] = String(seconds - (seconds % HOUR));
  }
  return query;
}

async function fetchRaw(options: {
  dataset: string;
  key: string;
  ttl: number;
  versions: boolean;
  load: () => Promise<unknown>;
}): Promise<AltResult<unknown>> {
  const result = await readThrough({
    source: options.dataset,
    key: options.key,
    ttlMs: options.ttl,
    schema: rawSchema,
    versions: options.versions,
    load: async () => rawSchema.parse(await options.load()),
  });
  return {
    data: result.value,
    source: SOURCE,
    asOf: null,
    fetchedAt: result.fetchedAt,
    stale: result.stale,
  };
}

const keyOf = (parts: Record<string, string>) =>
  Object.entries(parts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

export const handlers: AltHandlers = {
  "yahoo.chart": (params) => {
    const symbol = symbolParam(params);
    const query = bucketBounds(
      pick(params, ["range", "interval", "period1", "period2", "events"]),
    );
    return fetchRaw({
      dataset: "yahoo.chart",
      key: `${symbol}?${keyOf(query)}`,
      ttl: ttlMs(params, 240),
      versions: false,
      load: () =>
        yahooJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, query),
    });
  },

  "yahoo.spark": (params) => {
    const symbols = (params.get("symbols") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (symbols.length === 0 || symbols.length > 50)
      throw new AltBadRequest("symbols takes 1 to 50 symbols.");
    for (const symbol of symbols)
      if (!SYMBOL.test(symbol)) throw new AltBadRequest("Not a symbol list.");
    const query = {
      symbols: symbols.join(","),
      ...pick(params, ["range", "interval"]),
    };
    return fetchRaw({
      dataset: "yahoo.spark",
      key: keyOf(query),
      ttl: ttlMs(params, 65),
      versions: false,
      load: () => yahooJson("/v7/finance/spark", query),
    });
  },

  "yahoo.search": (params) => {
    const q = params.get("q")?.trim() ?? "";
    if (!q || q.length > 100) throw new AltBadRequest("q is required.");
    const query = {
      q,
      ...pick(params, ["quotesCount", "newsCount", "enableFuzzyQuery"]),
    };
    return fetchRaw({
      dataset: "yahoo.search",
      key: keyOf(query),
      ttl: ttlMs(params, 300),
      versions: true,
      load: () => yahooJson("/v1/finance/search", query),
    });
  },

  "yahoo.trending": (params) => {
    const region = (params.get("region") ?? "US").toUpperCase();
    if (!/^[A-Z]{2}$/.test(region))
      throw new AltBadRequest("region is a two-letter code.");
    const query = pick(params, ["count"]);
    return fetchRaw({
      dataset: "yahoo.trending",
      key: `${region}?${keyOf(query)}`,
      ttl: ttlMs(params, 300),
      versions: true,
      load: () => yahooJson(`/v1/finance/trending/${region}`, query),
    });
  },

  "yahoo.summary": (params) => {
    const symbol = symbolParam(params);
    const modules = params.get("modules")?.trim() ?? "";
    if (!/^[A-Za-z]+(,[A-Za-z]+)*$/.test(modules) || modules.length > 300)
      throw new AltBadRequest("modules is a comma-separated list.");
    return fetchRaw({
      dataset: "yahoo.summary",
      key: `${symbol}?modules=${modules}`,
      ttl: ttlMs(params, 600),
      versions: true,
      load: () =>
        yahooAuthedJson(
          `/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`,
          { modules },
        ),
    });
  },

  "yahoo.options": (params) => {
    const symbol = symbolParam(params);
    const query = pick(params, ["date"]);
    return fetchRaw({
      dataset: "yahoo.options",
      key: `${symbol}?${keyOf(query)}`,
      ttl: ttlMs(params, 60),
      versions: false,
      load: () =>
        yahooAuthedJson(
          `/v7/finance/options/${encodeURIComponent(symbol)}`,
          query,
        ),
    });
  },
};

export const warmers: AltWarmer[] = [];
