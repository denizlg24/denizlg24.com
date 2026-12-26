import "server-only";
import { createHash } from "node:crypto";
import type { AltResult } from "./alt/types";
import { screenFundamentals } from "./fundamentals";
import { fundamentalMetrics } from "./fundamentals-data";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";
import {
  type UniverseSnapshot,
  universeSnapshotSchema,
  withoutSideListings,
} from "./universe";
import {
  type PackedResult,
  packedResultSchema,
  packUniverse,
  unpackUniverse,
} from "./universe-wire";

const TTL_MS = 5 * 60_000;
const STALE_TTL_MS = 60_000;

const packed = (): Promise<PackedResult> =>
  remember({
    key: "universe:v4",
    ttlMs: TTL_MS,
    ttlFor: (value) =>
      value.stale || !value.data.fundamentals || !value.data.europe
        ? STALE_TTL_MS
        : TTL_MS,
    schema: packedResultSchema,
    load: async () => {
      const [result, europe, filings] = await Promise.all([
        relayDataset("universe.stocks", {}, universeSnapshotSchema),
        relayDataset("universe.europe", {}, universeSnapshotSchema).catch(
          (error: unknown) => {
            console.warn("[universe] Europe unavailable", error);
            return null;
          },
        ),
        fundamentalMetrics().catch((error: unknown) => {
          console.warn("[universe] fundamentals unavailable", error);
          return null;
        }),
      ]);
      const metrics = filings?.data.metrics;
      return {
        ...result,
        data: packUniverse({
          ...result.data,
          europe: europe !== null,
          rows: withoutSideListings([
            ...(metrics
              ? result.data.rows.map((row) => ({
                  ...row,
                  fundamentals: screenFundamentals(metrics[row.symbol], row),
                }))
              : result.data.rows),
            ...(europe?.data.rows ?? []),
          ]),
        }),
      };
    },
  });

/** Every stock the relay covers. Throws `AltUnavailable` (503 while the relay is still building it). */
export async function universeSnapshot(): Promise<AltResult<UniverseSnapshot>> {
  const result = await packed();
  return { ...result, data: unpackUniverse(result.data) };
}

type Body = { etag: string; text: string };
let last: { key: string; body: Body } | undefined;

/** The browser's copy, serialised once per snapshot. */
export async function universeBody(): Promise<Body> {
  const result = await packed();
  const key = `${result.fetchedAt}:${result.stale}:${result.data.symbol.length}:${result.data.price.at(-1)}`;
  if (last?.key === key) return last.body;
  const text = JSON.stringify(result);
  const hash = createHash("sha256").update(text).digest("base64url");
  const body = { etag: `"${hash.slice(0, 22)}"`, text };
  last = { key, body };
  return body;
}
