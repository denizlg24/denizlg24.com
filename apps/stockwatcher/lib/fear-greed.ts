import "server-only";
import { z } from "zod";
import { store } from "./db";
import {
  type Close,
  dayOf,
  daysFromDocument,
  type FearGreedDay,
  type FearGreedDocument,
  type FearGreedHistory,
  type FearGreedResult,
  fearGreedDaySchema,
  fearGreedSource,
  mergeDays,
  parseFearGreed,
} from "./fear-greed-model";
import { history } from "./market";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";

type Entry = { data: FearGreedDocument; fetchedAt: number; stale: boolean };

/** The relay fetches CNN and caches it, so every call reads through. */
async function current(): Promise<Entry> {
  const result = await relayDataset(
    "feargreed.current",
    {},
    z.record(z.string(), z.unknown()),
  );
  return {
    data: parseFearGreed(result.data),
    fetchedAt: result.fetchedAt,
    stale: result.stale,
  };
}

/** The current reading; the relay serves its last good copy marked stale when CNN fails. */
export async function getFearGreed(): Promise<FearGreedResult> {
  const entry = await current().catch((error: unknown) => {
    console.warn("Stockwatcher fear & greed refresh failed", {
      error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    throw new Error("CNN Fear & Greed is unavailable right now.");
  });
  const { rawHistory: _raw, ...data } = entry.data;
  return {
    ...data,
    source: fearGreedSource,
    fetchedAt: entry.fetchedAt,
    stale: entry.stale,
  };
}

const storedTtlMs = 5 * 60_000;

/** Days Stockwatcher recorded itself before the relay archive took over; read only. */
async function readLegacy(): Promise<FearGreedDay[]> {
  const s = await store();
  if (s.kind !== "pg") return [];
  const rows = await s.sql<
    { day: string; score: number; indicators: unknown }[]
  >`SELECT day::text AS day, score, indicators
    FROM stockwatcher_fear_greed_daily ORDER BY day`;
  return rows.flatMap((row) => {
    const parsed = fearGreedDaySchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

const archiveRows = z.object({
  rows: z.array(z.object({ day: z.iso.date(), score: z.number() })),
});

/** The relay archive's daily scores, which carry no sub-scores. */
async function readArchive(): Promise<FearGreedDay[]> {
  const { data } = await relayDataset("feargreed.daily", {}, archiveRows).catch(
    () => ({ data: { rows: [] } }),
  );
  return data.rows.map((row) => ({
    day: row.day,
    score: row.score,
    indicators: {},
  }));
}

async function readStored(): Promise<FearGreedDay[]> {
  const [legacy, archived] = await Promise.all([
    readLegacy().catch(() => []),
    readArchive(),
  ]);
  return mergeDays(legacy, archived);
}

/** Every day we know: stored rows plus CNN's year, which wins on overlap. */
export async function getFearGreedHistory(): Promise<FearGreedHistory> {
  const [entry, stored] = await Promise.all([
    current().catch(() => null),
    remember({
      key: "fear-greed:stored",
      ttlMs: storedTtlMs,
      schema: z.array(fearGreedDaySchema),
      load: readStored,
    }),
  ]);
  if (!entry && !stored.length)
    throw new Error("CNN Fear & Greed is unavailable right now.");
  return {
    days: entry ? mergeDays(stored, daysFromDocument(entry.data)) : stored,
    storedDays: stored.length,
    firstStored: stored[0]?.day ?? null,
    source: fearGreedSource,
    fetchedAt: entry?.fetchedAt ?? null,
  };
}

const closesTtlMs = 60 * 60_000;
const closesSchema = z.array(z.object({ date: z.string(), close: z.number() }));

/** S&P 500 daily closes from `from` (YYYY-MM-DD), for overlays and forward returns. */
export async function spxCloses(from: string): Promise<Close[]> {
  return remember({
    key: `fear-greed:spx:${from}`,
    ttlMs: closesTtlMs,
    schema: closesSchema,
    load: async () => {
      const years = Math.min(
        30,
        (Date.now() - Date.parse(`${from}T00:00:00Z`)) / (365.25 * 86_400_000) +
          0.1,
      );
      const data = await history("^GSPC", Math.max(0.2, years), "1d");
      return data.points.map((point) => ({
        date: dayOf(point.time * 1000),
        close: point.close,
      }));
    },
  });
}
