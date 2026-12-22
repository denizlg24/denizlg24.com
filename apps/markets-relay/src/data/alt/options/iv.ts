import { z } from "zod";
import { errorMessage } from "../../../archive/util";
import { listDocuments, readDocument, writeDocument } from "../../store";
import { singleFlight } from "../background";
import { mapLimit } from "../congress/pool";
import { altText } from "../http";
import { inSession, lastClosedSession, newYorkDate } from "../market-time";
import { readThrough } from "../passthrough";
import { type AltResult, AltUnavailable } from "../types";
import { fetchChain } from "./chain";
import { liquidSymbols } from "./liquid";
import { atmIv, bracket, constantMaturityIv, yearsTo } from "./math";
import type { IvHistory, IvPoint } from "./types";

const ARCHIVE = "options-iv-archive";
const REQUESTED = "options-iv-requested";
const REQUEST_MEMORY_MS = 30 * 86_400_000;
const HOURS_12 = 12 * 3_600_000;

const seriesSchema = z.array(z.object({ date: z.string(), iv: z.number() }));
type Series = z.infer<typeof seriesSchema>;

async function archived(symbol: string): Promise<Series> {
  const stored = await readDocument(ARCHIVE, symbol);
  const parsed = seriesSchema.safeParse(stored?.value);
  return parsed.success ? parsed.data : [];
}

/** Today's 30-day ATM IV from the chains either side of it. */
export async function constantMaturityNow(symbol: string) {
  const first = await fetchChain(symbol);
  const points: { T: number; iv: number }[] = [];
  for (const expiration of bracket(first.expirations, first.asOf)) {
    const set =
      first.set?.expiration === expiration
        ? first.set
        : (await fetchChain(symbol, expiration)).set;
    const iv = set ? atmIv(first, set) : null;
    if (iv != null) points.push({ T: yearsTo(expiration, first.asOf), iv });
  }
  return {
    date: newYorkDate(new Date(first.asOf * 1000)),
    iv: constantMaturityIv(points),
  };
}

/** Adds the last session's point, once that session has closed. */
async function record(symbol: string) {
  const session = lastClosedSession();
  const series = await archived(symbol);
  if (inSession() || series.at(-1)?.date === session) return series;
  const { date, iv } = await constantMaturityNow(symbol);
  if (iv == null || date > session || series.some((p) => p.date === date))
    return series;
  const next = [...series, { date, iv }].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  await writeDocument(ARCHIVE, symbol, next, { versions: false });
  return next;
}

/** Symbols already tried this session, so a holiday or a dead name is asked once. */
const attempted = new Map<string, string>();

export const warmIvArchive = () =>
  singleFlight("options-iv", async () => {
    if (inSession()) return;
    const session = lastClosedSession();
    const requested = await listDocuments(
      REQUESTED,
      "",
      new Date(Date.now() - REQUEST_MEMORY_MS),
    );
    const symbols = [
      ...new Set([...liquidSymbols, ...requested.map((doc) => doc.key)]),
    ].filter((symbol) => attempted.get(symbol) !== session);
    let failed = 0;
    await mapLimit(symbols, 3, async (symbol) => {
      try {
        await record(symbol);
        attempted.set(symbol, session);
      } catch (error) {
        if (error instanceof AltUnavailable && error.status === 404)
          attempted.set(symbol, session);
        else failed++;
      }
    });
    if (failed > symbols.length / 2)
      throw new Error(`${failed} of ${symbols.length} IV snapshots failed.`);
  });

const alphaQuerySchema = z.array(
  z.object({ x: z.string(), value: z.number().nullable() }),
);

async function alphaQuery(symbol: string): Promise<Series> {
  if (symbol.startsWith("^")) return [];
  const result = await readThrough({
    source: "alphaquery-iv",
    key: symbol,
    ttlMs: HOURS_12,
    schema: seriesSchema,
    versions: false,
    load: async () => {
      const text = await altText(
        "AlphaQuery",
        `https://www.alphaquery.com/data/option-statistic-chart?${new URLSearchParams(
          {
            ticker: symbol.replace("-", "."),
            perType: "30-Day",
            identifier: "iv-mean",
          },
        )}`,
        { timeoutMs: 15_000, maxBytes: 2_000_000 },
      );
      return alphaQuerySchema
        .parse(JSON.parse(text))
        .flatMap(({ x, value }) =>
          value && value > 0 ? [{ date: x.slice(0, 10), iv: value }] : [],
        );
    },
  });
  return result.value;
}

const cboeIndex: Record<string, string> = {
  AAPL: "VXAPL",
  AMZN: "VXAZN",
  GOOG: "VXGOG",
  GOOGL: "VXGOG",
  GS: "VXGS",
  IBM: "VXIBM",
  SPY: "VIX",
  "^GSPC": "VIX",
  "^SPX": "VIX",
  QQQ: "VXN",
  "^NDX": "VXN",
  IWM: "RVX",
  "^RUT": "RVX",
};

/** "MM/DD/YYYY,…,close" rows with the index in percent. */
export function parseCboeHistory(csv: string): Series {
  return csv.split(/\r?\n/).flatMap((line) => {
    const cells = line.split(",");
    const [, month, day, year] =
      /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[0] ?? "") ?? [];
    const date = `${year}-${month}-${day}`;
    const close = Number(cells[4]);
    return cells.length === 5 &&
      z.iso.date().safeParse(date).success &&
      close > 0
      ? [{ date, iv: close / 100 }]
      : [];
  });
}

async function cboe(symbol: string): Promise<Series> {
  const index = cboeIndex[symbol];
  if (!index) return [];
  const result = await readThrough({
    source: "cboe-volatility",
    key: index,
    ttlMs: HOURS_12,
    schema: seriesSchema,
    versions: false,
    load: async () =>
      parseCboeHistory(
        await altText(
          "Cboe",
          `https://cdn.cboe.com/api/global/us_indices/daily_prices/${index}_History.csv`,
          { timeoutMs: 20_000, maxBytes: 5_000_000 },
        ),
      ),
  });
  return result.value;
}

/** One point per date; the archive beats AlphaQuery, which beats Cboe. */
export function mergeIv(
  series: { source: IvPoint["source"]; points: Series }[],
): IvPoint[] {
  const byDate = new Map<string, IvPoint>();
  for (const source of ["cboe", "alphaquery", "archive"] as const)
    for (const item of series)
      if (item.source === source)
        for (const point of item.points)
          byDate.set(point.date, { ...point, source });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const sourceNames: Record<IvPoint["source"], string> = {
  archive: "relay archive of Yahoo Finance chains",
  alphaquery: "AlphaQuery 30-day IV mean",
  cboe: "Cboe volatility index",
};

export async function ivHistory(
  symbol: string,
  days: number,
): Promise<AltResult<IvHistory>> {
  const soft = (label: string, run: Promise<Series>) =>
    run.catch((error) => {
      console.warn("[markets-relay] IV source failed", {
        label,
        symbol,
        error: errorMessage(error).slice(0, 160),
      });
      return null;
    });
  const [own, backfill, index] = await Promise.all([
    soft(
      "archive",
      record(symbol).catch(async (error) => {
        const kept = await archived(symbol);
        // A name without listed options is an answer, not an outage.
        if (
          kept.length ||
          (error instanceof AltUnavailable && error.status === 404)
        )
          return kept;
        throw error;
      }),
    ),
    soft("alphaquery", alphaQuery(symbol)),
    soft("cboe", cboe(symbol)),
  ]);
  const since = new Date(Date.now() - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const points = mergeIv([
    { source: "archive", points: own ?? [] },
    { source: "alphaquery", points: backfill ?? [] },
    { source: "cboe", points: index ?? [] },
  ]).filter((point) => point.date >= since);
  if (!points.length)
    throw new AltUnavailable(
      `No implied volatility history for ${symbol}.`,
      own && backfill ? 404 : 502,
      !(own && backfill),
    );
  // Only names that answered are worth archiving from now on.
  await writeDocument(REQUESTED, symbol, { symbol }, { versions: false });
  const used = [...new Set(points.map((point) => point.source))];
  return {
    data: { symbol, days, points },
    source: used.map((source) => sourceNames[source]).join("; "),
    asOf: points.at(-1)?.date ?? null,
    fetchedAt: Date.now(),
    stale: false,
  };
}
