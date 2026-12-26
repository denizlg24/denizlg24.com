import { marketStatsSchema, quotesResponseSchema } from "@repo/markets/schemas";
import type { z } from "zod";

/**
 * In-process access to the relay's own endpoints for the data layer: the
 * Python worker's Yahoo and FRED routes and the archive's reads, without a
 * network round trip or the data token.
 */
type Local = {
  workerUrl: string;
  archive: (url: URL) => Promise<Response>;
};

let local: Local | null = null;

export function configureLocal(next: Local) {
  local = next;
}

export const symbolPattern = /^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/;

export class RelayUnavailable extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function relayGet<T>(
  schema: z.ZodType<T>,
  path: string,
  params: Record<string, string | number | undefined>,
  _revalidate = 0,
): Promise<T> {
  if (!local) throw new RelayUnavailable(503, "The relay is starting.");
  const url = new URL(
    path,
    path.startsWith("/v1/archive/") ? "http://archive" : local.workerUrl,
  );
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(key, String(value));
  const response = path.startsWith("/v1/archive/")
    ? await local.archive(url)
    : await fetch(url, { signal: AbortSignal.timeout(25_000) }).catch(
        () => null,
      );
  if (!response)
    throw new RelayUnavailable(502, "The markets worker did not respond.");
  if (!response.ok) {
    const passthrough = response.status === 404 || response.status === 503;
    throw new RelayUnavailable(
      passthrough ? response.status : 502,
      response.status === 404
        ? "No data for this symbol."
        : "Markets worker request failed",
    );
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new RelayUnavailable(502, "The markets worker sent unexpected data.");
  return parsed.data;
}

/** A worker route for the data layer alone, its failures left to the caller. */
export async function readWorker(
  path: string,
  params: Record<string, string | number>,
): Promise<Response | null> {
  if (!local) return null;
  const url = new URL(path, local.workerUrl);
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, String(value));
  return fetch(url, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
}

export const relay = {
  stats: (ticker: string) =>
    relayGet(marketStatsSchema, `/v1/stats/${encodeURIComponent(ticker)}`, {}),
};

/** Last price and currency for up to 200 symbols. */
export async function quotes(symbols: string[]) {
  const response = await relayGet(quotesResponseSchema, "/v1/quotes", {
    tickers: symbols.join(","),
  });
  return response.quotes.map((quote) => ({
    symbol: quote.ticker,
    price: quote.last,
    name: null,
    currency: quote.currency ?? null,
  }));
}
