import { z } from "zod";
import { readWorker } from "../../local";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { ibkrConfigured } from "../options/tape/ibkr";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";

/**
 * Live data from the owner's IBKR login (`python/ibkr_market.py`). Licensed to
 * that login: callers decide who may read `ibkr.*`.
 */
const amount = z.number().nullable();
const quote = z.object({
  key: z.string(),
  error: z.string().nullable(),
  name: z.string().optional(),
  venue: z.string().optional(),
  currency: z.string().nullish(),
  conId: z.number().optional(),
  bid: amount.optional(),
  ask: amount.optional(),
  bidSize: amount.optional(),
  askSize: amount.optional(),
  last: amount.optional(),
  lastSize: amount.optional(),
  previousClose: amount.optional(),
  open: amount.optional(),
  high: amount.optional(),
  low: amount.optional(),
  volume: amount.optional(),
  at: amount.optional(),
  live: z.boolean().optional(),
  greeks: z
    .object({
      iv: amount,
      delta: amount,
      gamma: amount,
      vega: amount,
      theta: amount,
      price: amount,
      underlying: amount,
    })
    .nullish(),
});
const level = z.object({ price: z.number(), size: z.number() });
const schemas = {
  quotes: z.object({ quotes: z.array(quote) }),
  listing: z.object({
    ticker: z.string(),
    currency: z.string(),
    venues: z.array(quote),
  }),
  book: z.object({
    ticker: z.string(),
    venue: z.string(),
    currency: z.string(),
    bids: z.array(level),
    asks: z.array(level),
  }),
  bonds: z.object({
    issuer: z.string(),
    total: z.number(),
    loading: z.boolean().optional(),
    bonds: z.array(
      z.object({
        conId: z.number(),
        name: z.string(),
        coupon: z.number(),
        maturity: z.string(),
        isin: z.string().nullable(),
        tenor: z.number().optional(),
        years: z.number(),
        price: amount,
        yield: amount,
        live: z.boolean(),
        bid: amount,
        ask: amount,
        bidSize: amount.optional(),
        askSize: amount.optional(),
        previousClose: amount.optional(),
        previousYield: amount,
        error: z.string().nullish(),
      }),
    ),
  }),
};
const failure = z.object({ detail: z.string() });

async function read<K extends keyof typeof schemas>(
  route: K,
  params: Record<string, string>,
): Promise<AltResult<z.infer<(typeof schemas)[K]>>> {
  if (!ibkrConfigured())
    throw new AltUnavailable("IBKR is not connected.", 503, false);
  const response = await readWorker(`/internal/ibkr/${route}`, params);
  const body: unknown = await response?.json().catch(() => null);
  if (!response?.ok) {
    if (response?.status === 422)
      throw new AltBadRequest("Those instruments are not valid.");
    const parsed = failure.safeParse(body);
    throw new AltUnavailable(
      parsed.success ? `${parsed.data.detail}.` : "IBKR did not answer.",
      response?.status === 503 || response?.status === 404
        ? response.status
        : 502,
    );
  }
  const parsed = schemas[route].safeParse(body);
  if (!parsed.success)
    throw new AltUnavailable("The markets worker sent unexpected quotes.");
  const now = Date.now();
  return {
    data: parsed.data as z.infer<(typeof schemas)[K]>,
    source: "Interactive Brokers",
    asOf: new Date(now).toISOString(),
    fetchedAt: now,
    stale: false,
  };
}

function need(params: URLSearchParams, name: string, pattern: RegExp) {
  const value = params.get(name) ?? "";
  if (!pattern.test(value)) throw new AltBadRequest(`${name} is not valid.`);
  return value;
}

export const handlers: AltHandlers = {
  "ibkr.quotes": (params) =>
    read("quotes", { keys: need(params, "keys", /^[A-Z0-9:@.,^-]{4,2400}$/) }),
  "ibkr.listing": (params) =>
    read("listing", { ticker: need(params, "ticker", /^[A-Z0-9.-]{3,20}$/) }),
  "ibkr.book": (params) =>
    read("book", {
      ticker: need(params, "ticker", /^[A-Z0-9.-]{3,20}$/),
      venue: need(params, "venue", /^[A-Z]{3,10}$/),
    }),
  "ibkr.bonds": (params) =>
    read("bonds", {
      issuer: need(params, "issuer", /^[A-Z0-9.-]{1,12}$/),
      tenors: need(params, "tenors", /^[0-9.,]{0,60}$/),
      limit: need(params, "limit", /^\d{0,2}$/) || "40",
    }),
};

export const warmers: AltWarmer[] = [];
