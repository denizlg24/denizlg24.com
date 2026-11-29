import "server-only";
import { z } from "zod";
import { type AltResult, AltUnavailable } from "./alt/types";
import { relayDataConfig } from "./relay-data";

export type DatasetParams = Record<string, string | number | undefined>;

function datasetUrl(dataset: string, params: DatasetParams | URLSearchParams) {
  const config = relayDataConfig();
  if (!config)
    throw new AltUnavailable(
      "Market data needs the markets relay (MARKETS_RELAY_URL).",
      503,
    );
  const url = new URL(`/v1/data/${encodeURIComponent(dataset)}`, config.origin);
  const entries =
    params instanceof URLSearchParams ? [...params] : Object.entries(params);
  for (const [key, value] of entries)
    if (value !== undefined) url.searchParams.set(key, String(value));
  return { url, token: config.token };
}

/** The relay's answer for one dataset, status and body untouched, for the browser proxy. */
export async function relayDatasetResponse(
  dataset: string,
  params: URLSearchParams,
): Promise<Response> {
  const { url, token } = datasetUrl(dataset, params);
  return fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
    redirect: "error",
  });
}

const resultShape = z.object({
  source: z.string(),
  asOf: z.string().nullable(),
  fetchedAt: z.number(),
  stale: z.boolean(),
});
const failure = z.object({
  detail: z.string(),
  transient: z.boolean().optional(),
});

/**
 * One relay dataset as `AltResult<T>`. Relay errors come back as
 * `AltUnavailable` with the relay's status and message, so callers handle
 * them exactly as they handled the local data layer's.
 */
export async function relayDataset<T>(
  dataset: string,
  params: DatasetParams,
  data: z.ZodType<T> = z.custom<T>(),
): Promise<AltResult<T>> {
  const { url, token } = datasetUrl(dataset, params);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
    redirect: "error",
  }).catch(() => null);
  if (!response) throw new AltUnavailable("The markets relay did not respond.");
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = failure.safeParse(body);
    throw new AltUnavailable(
      parsed.success ? parsed.data.detail : "The markets relay request failed.",
      response.status === 401 ? 502 : response.status,
      parsed.success ? (parsed.data.transient ?? true) : true,
    );
  }
  const parsed = resultShape.extend({ data }).safeParse(body);
  if (!parsed.success)
    throw new AltUnavailable("The markets relay sent unexpected data.");
  return parsed.data;
}

/** A document the relay already holds, without making it fetch; null when it has none. */
export async function relayDocument<T>(
  source: string,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const config = relayDataConfig();
  if (!config) return null;
  const url = new URL("/v1/data/document", config.origin);
  url.searchParams.set("source", source);
  url.searchParams.set("key", key);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${config.token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  }).catch(() => null);
  if (!response?.ok) return null;
  const parsed = z
    .object({ value: schema })
    .safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data.value : null;
}
