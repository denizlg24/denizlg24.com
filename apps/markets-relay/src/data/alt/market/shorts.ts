import { z } from "zod";
import { quotes, relay } from "../../local";
import { cached, peekCached } from "../cache";
import { ftpDownload } from "../ftp";
import { altFetch, altText } from "../http";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";
import { offExchangeTicker, weekdaysBack } from "./finra";
import type {
  BorrowPoint,
  BorrowRate,
  FailPoint,
  FailRow,
  FailsTop,
  ShortInterestPoint,
  ShortRow,
  ShortSort,
  ShortTicker,
  ShortTop,
} from "./short-types";
import { zipEntries } from "./xlsx";

const HOUR = 3_600_000;
const symbolPattern = /^[A-Z][A-Z0-9.-]{0,9}$/;
const listedMarkets = ["NYSE", "NNM", "SC", "ARCA", "BZX", "AMEX", "TXSE"];
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function checkSymbol(raw: string) {
  const symbol = raw.trim().toUpperCase();
  if (!symbolPattern.test(symbol)) throw new AltBadRequest("Invalid symbol.");
  return symbol;
}

async function settle<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

/* FINRA consolidated short interest: twice-monthly settlement dates, published about eight business days later. */

const FINRA_SI =
  "https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest";

const siRow = z.object({
  symbolCode: z.string(),
  issueName: z.string().nullable().optional(),
  marketClassCode: z.string().nullable().optional(),
  settlementDate: z.string(),
  currentShortPositionQuantity: z.number().nullable(),
  previousShortPositionQuantity: z.number().nullable(),
  changePercent: z.number().nullable(),
  averageDailyVolumeQuantity: z.number().nullable(),
  daysToCoverQuantity: z.number().nullable(),
});
type SiRow = z.infer<typeof siRow>;

async function finraQuery<S extends z.ZodType>(
  body: object,
  schema: S,
): Promise<z.infer<S>[]> {
  const text = await altText("FINRA short interest", FINRA_SI, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 30_000,
  });
  return text.trim() ? z.array(schema).parse(JSON.parse(text)) : [];
}

const toPoint = (row: SiRow): ShortInterestPoint => ({
  settlementDate: row.settlementDate,
  shortInterest: row.currentShortPositionQuantity ?? 0,
  previous: row.previousShortPositionQuantity,
  changePercent: row.changePercent,
  averageDailyVolume: row.averageDailyVolumeQuantity,
  daysToCover: row.daysToCoverQuantity,
});

async function shortInterestHistory(symbol: string) {
  const since = isoDay(new Date(Date.now() - 400 * 86_400_000));
  return cached({
    source: "finra-short-interest",
    key: `${symbol}:${isoDay(new Date())}`,
    ttlMs: 6 * HOUR,
    schema: z.array(siRow),
    load: () =>
      finraQuery(
        {
          limit: 60,
          compareFilters: [
            {
              compareType: "EQUAL",
              fieldName: "symbolCode",
              fieldValue: symbol,
            },
            {
              compareType: "GREATER",
              fieldName: "settlementDate",
              fieldValue: since,
            },
          ],
        },
        siRow,
      ),
  });
}

/** The newest settlement date FINRA has published, found through a symbol that is always listed. */
async function latestSettlement() {
  const { value } = await cached({
    source: "finra-short-interest",
    key: "latest-settlement",
    ttlMs: 3 * HOUR,
    schema: z.string(),
    load: async () => {
      const rows = await finraQuery(
        {
          limit: 10,
          fields: ["settlementDate"],
          compareFilters: [
            {
              compareType: "EQUAL",
              fieldName: "symbolCode",
              fieldValue: "AAPL",
            },
            {
              compareType: "GREATER",
              fieldName: "settlementDate",
              fieldValue: isoDay(new Date(Date.now() - 75 * 86_400_000)),
            },
          ],
        },
        z.object({ settlementDate: z.string() }),
      );
      const latest = rows
        .map((row) => row.settlementDate)
        .sort()
        .at(-1);
      if (!latest)
        throw new AltUnavailable("FINRA has no recent short interest.");
      return latest;
    },
  });
  return value;
}

const tableRow = z.tuple([
  z.string(),
  z.string(),
  z.string(),
  z.number(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().nullable(),
]);
const tableDoc = z.array(tableRow);

/** Every exchange-listed security's short interest on one settlement date (about 13k rows). */
async function settlementTable(date: string) {
  return cached({
    source: "finra-short-interest",
    key: `table:${date}`,
    ttlMs: Number.POSITIVE_INFINITY,
    schema: tableDoc,
    load: async () => {
      const out: z.infer<typeof tableDoc> = [];
      for (let offset = 0; offset < 30_000; offset += 5_000) {
        const rows = await finraQuery(
          {
            limit: 5_000,
            offset,
            fields: [
              "symbolCode",
              "issueName",
              "marketClassCode",
              "settlementDate",
              "currentShortPositionQuantity",
              "previousShortPositionQuantity",
              "changePercent",
              "averageDailyVolumeQuantity",
              "daysToCoverQuantity",
            ],
            compareFilters: [
              {
                compareType: "EQUAL",
                fieldName: "settlementDate",
                fieldValue: date,
              },
            ],
            domainFilters: [
              { fieldName: "marketClassCode", values: listedMarkets },
            ],
          },
          siRow,
        );
        for (const row of rows)
          if (row.currentShortPositionQuantity != null)
            out.push([
              row.symbolCode,
              row.issueName ?? "",
              row.marketClassCode ?? "",
              row.currentShortPositionQuantity,
              row.changePercent,
              row.averageDailyVolumeQuantity,
              row.daysToCoverQuantity,
            ]);
        if (rows.length < 5_000) break;
      }
      if (!out.length)
        throw new AltUnavailable(
          `FINRA has no short interest for ${date} yet.`,
          404,
          false,
        );
      return out;
    },
  });
}

/* IBKR stock loan: fee, rebate and lendable shares, refreshed by IBKR about every 15 minutes. */

const borrowDoc = z.object({
  asOf: z.string(),
  rows: z.array(
    z.tuple([
      z.string(),
      z.string(),
      z.number(),
      z.number(),
      z.number(),
      z.boolean(),
    ]),
  ),
});
type BorrowDoc = z.infer<typeof borrowDoc>;

/** "BF B" is Yahoo's BF-B; preferreds and units ("BFH PRA") have no Yahoo equity symbol here. */
function yahooSymbol(ib: string) {
  const parts = ib.trim().split(" ");
  if (parts.length === 1) return parts[0] ?? null;
  if (parts.length === 2 && /^[A-Z]$/.test(parts[1] ?? ""))
    return `${parts[0]}-${parts[1]}`;
  return null;
}

export function parseIbkrBorrow(text: string): BorrowDoc {
  const lines = text.split(/\r?\n/);
  const header = /^#BOF\|(\d{4})\.(\d{2})\.(\d{2})\|(\d{2}:\d{2}:\d{2})/.exec(
    lines[0] ?? "",
  );
  const asOf = header
    ? `${header[1]}-${header[2]}-${header[3]}T${header[4]}`
    : new Date().toISOString().slice(0, 19);
  const rows: BorrowDoc["rows"] = [];
  for (const line of lines) {
    if (line.startsWith("#") || !line) continue;
    const [sym, currency, name, , , rebate, fee, available] = line.split("|");
    if (currency !== "USD" || !sym) continue;
    const symbol = yahooSymbol(sym);
    if (!symbol || !symbolPattern.test(symbol)) continue;
    const feeRate = Number(fee);
    const rebateRate = Number(rebate);
    if (!Number.isFinite(feeRate) || !Number.isFinite(rebateRate)) continue;
    const more = available?.startsWith(">") ?? false;
    const amount = Number((available ?? "").replace(/[^0-9]/g, ""));
    rows.push([
      symbol,
      (name ?? "").trim(),
      rebateRate,
      feeRate,
      Number.isFinite(amount) ? amount : 0,
      more,
    ]);
  }
  return { asOf, rows };
}

let borrowIndex: { asOf: string; map: Map<string, BorrowRate> } | null = null;

async function borrowSnapshot() {
  const result = await cached({
    source: "ibkr-borrow",
    key: "usa",
    ttlMs: 20 * 60_000,
    schema: borrowDoc,
    load: async () => {
      const file = await ftpDownload({
        label: "IBKR stock loan file",
        host: "ftp2.interactivebrokers.com",
        user: "shortstock",
        path: "usa.txt",
        maxBytes: 8_000_000,
      });
      const doc = parseIbkrBorrow(file.toString("utf8"));
      if (doc.rows.length < 1_000)
        throw new AltUnavailable("IBKR stock loan file was incomplete.");
      return doc;
    },
  });
  if (borrowIndex?.asOf !== result.value.asOf) {
    const map = new Map<string, BorrowRate>();
    for (const [
      symbol,
      name,
      rebateRate,
      feeRate,
      available,
      availableMore,
    ] of result.value.rows)
      map.set(symbol, {
        symbol,
        name,
        rebateRate,
        feeRate,
        available,
        availableMore,
      });
    borrowIndex = { asOf: result.value.asOf, map };
  }
  return { ...result, index: borrowIndex };
}

const historyDoc = z.record(
  z.string(),
  z.array(z.tuple([z.string(), z.number(), z.number()])),
);
type HistoryPoint = [string, number, number];
const HISTORY_DAYS = 120;
const INTRADAY_DAYS = 14;
const AVAILABLE_STEP = 0.05;
const bucketOf = (symbol: string) => symbol.charAt(0);

/**
 * Appends one IBKR snapshot to a symbol's series. Within the last two weeks
 * every change in fee, or a 5% move in lendable shares, is a point; older
 * days keep only their closing point.
 */
export function appendBorrowPoint(
  points: readonly HistoryPoint[],
  point: HistoryPoint,
): HistoryPoint[] {
  const [stamp, feeRate, available] = point;
  const day = stamp.slice(0, 10);
  const next = points.filter((item) => item[0] < stamp);
  const previous = next.at(-1);
  const unchanged =
    previous &&
    previous[0].slice(0, 10) === day &&
    previous[1] === feeRate &&
    Math.abs(available - previous[2]) <=
      Math.max(previous[2], 1) * AVAILABLE_STEP;
  if (!unchanged) next.push(point);
  const cutoff = new Date(`${day}T00:00:00Z`);
  const intradayFrom = new Date(cutoff.getTime() - INTRADAY_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const keepFrom = new Date(cutoff.getTime() - HISTORY_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return next.filter((item, index) => {
    const itemDay = item[0].slice(0, 10);
    if (itemDay < keepFrom) return false;
    if (itemDay >= intradayFrom) return true;
    return next[index + 1]?.[0].slice(0, 10) !== itemDay;
  });
}

/**
 * IBKR publishes only the current file, so borrow history is ours, built
 * from every snapshot the warmer sees and kept in first-letter buckets so a
 * ticker read loads one small document.
 */
async function recordBorrowHistory() {
  const snapshot = await borrowSnapshot();
  const stamp = snapshot.value.asOf;
  const byBucket = new Map<string, BorrowDoc["rows"]>();
  for (const row of snapshot.value.rows) {
    const bucket = bucketOf(row[0]);
    byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), row]);
  }
  for (const [bucket, rows] of byBucket) {
    const recorded = await peekCached(
      "ibkr-borrow-history",
      `${bucket}:stamp`,
      z.string(),
    );
    if (recorded && recorded >= stamp) continue;
    const next = {
      ...((await peekCached("ibkr-borrow-history", bucket, historyDoc)) ?? {}),
    };
    for (const [symbol, , , feeRate, available] of rows)
      next[symbol] = appendBorrowPoint(next[symbol] ?? [], [
        stamp,
        feeRate,
        available,
      ]);
    await cached({
      source: "ibkr-borrow-history",
      key: bucket,
      ttlMs: 0,
      schema: historyDoc,
      load: async () => next,
    });
    await cached({
      source: "ibkr-borrow-history",
      key: `${bucket}:stamp`,
      ttlMs: 0,
      schema: z.string(),
      load: async () => stamp,
    });
  }
}

async function borrowHistory(symbol: string): Promise<BorrowPoint[]> {
  const doc = await peekCached(
    "ibkr-borrow-history",
    bucketOf(symbol),
    historyDoc,
  );
  return (doc?.[symbol] ?? []).map(([date, feeRate, available]) => ({
    date,
    feeRate,
    available,
  }));
}

/* SEC fails-to-deliver: half-month files, published about two weeks after each half ends. */

const failDoc = z.array(
  z.tuple([
    z.string(),
    z.string(),
    z.string(),
    z.number(),
    z.number().nullable(),
  ]),
);
const MIN_FAIL_VALUE = 10_000;
const missingFails = new Set<string>();

export function parseFails(text: string): z.infer<typeof failDoc> {
  const rows: z.infer<typeof failDoc> = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [date, , symbol, quantity, description, price] = line.split("|");
    if (!date || !/^\d{8}$/.test(date) || !symbol) continue;
    const qty = Number(quantity);
    const px = price && price !== "." ? Number(price) : null;
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const value = px != null && Number.isFinite(px) ? qty * px : null;
    if (value != null && value < MIN_FAIL_VALUE) continue;
    rows.push([
      `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`,
      symbol.trim(),
      (description ?? "").trim(),
      qty,
      px != null && Number.isFinite(px) ? px : null,
    ]);
  }
  return rows;
}

/** Newest-first file names (`202610b`) for the last `count` half months. */
export function failFiles(now: Date, count: number) {
  const files: string[] = [];
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  while (files.length < count) {
    const month = `${cursor.getUTCFullYear()}${String(cursor.getUTCMonth() + 1).padStart(2, "0")}`;
    files.push(`${month}b`, `${month}a`);
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return files.slice(0, count);
}

async function failFile(file: string) {
  if (missingFails.has(file)) return null;
  try {
    const { value } = await cached({
      source: "sec-fails",
      key: file,
      ttlMs: Number.POSITIVE_INFINITY,
      schema: failDoc,
      load: async () => {
        const response = await altFetch(
          "SEC fails-to-deliver",
          `https://www.sec.gov/files/data/fails-deliver-data/cnsfails${file}.zip`,
          { timeoutMs: 30_000, maxBytes: 20_000_000 },
        );
        const entries = zipEntries(Buffer.from(await response.arrayBuffer()));
        const text = [...entries.values()][0]?.toString("latin1") ?? "";
        const rows = parseFails(text);
        if (!rows.length)
          throw new AltUnavailable("SEC fails file was empty.", 404, false);
        return rows;
      },
    });
    return value;
  } catch (error) {
    if (error instanceof AltUnavailable && error.status === 404) {
      missingFails.add(file);
      return null;
    }
    throw error;
  }
}

async function recentFails(symbol: string, files: number) {
  // SEC writes share classes without the separator: BRK-B is BRKB.
  const secSymbol = symbol.replace(/[-.]/g, "");
  const out: FailPoint[] = [];
  for (const file of failFiles(new Date(), files + 2)) {
    const rows = await settle(failFile(file));
    if (!rows) continue;
    for (const row of rows)
      if (row[1] === secSymbol)
        out.push({
          date: row[0],
          quantity: row[3],
          price: row[4],
          value: row[4] == null ? null : row[3] * row[4],
        });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/* Nasdaq Reg SHO threshold list: Nasdaq-listed securities with persistent fails. */

async function thresholdList() {
  for (const day of weekdaysBack(new Date(), 6)) {
    const compact = day.replaceAll("-", "");
    const list = await settle(
      cached({
        source: "nasdaq-threshold",
        key: day,
        ttlMs: Number.POSITIVE_INFINITY,
        schema: z.array(z.string()),
        load: async () => {
          const text = await altText(
            "Nasdaq threshold list",
            `https://www.nasdaqtrader.com/dynamic/symdir/regsho/nasdaqth${compact}.txt`,
            { timeoutMs: 15_000, maxBytes: 2_000_000 },
          );
          const lines = text.split(/\r?\n/);
          if (!lines[0]?.startsWith("Symbol|"))
            throw new AltUnavailable(
              "No threshold list for that day.",
              404,
              false,
            );
          return lines
            .slice(1)
            .map((line) => line.split("|"))
            .flatMap((cells) =>
              cells[3] === "Y" && cells[0] !== undefined ? [cells[0]] : [],
            );
        },
      }),
    );
    if (list) return { date: day, symbols: new Set(list.value) };
  }
  return null;
}

/* Public reads */

export async function shortTicker(
  raw: string,
): Promise<AltResult<ShortTicker>> {
  const symbol = checkSymbol(raw);
  const [interest, quote, stats, borrow, history, volume, fails, threshold] =
    await Promise.all([
      settle(shortInterestHistory(symbol)),
      settle(quotes([symbol])),
      settle(relay.stats(symbol)),
      settle(borrowSnapshot()),
      settle(borrowHistory(symbol)),
      settle(offExchangeTicker(symbol, 30)),
      settle(recentFails(symbol, 6)),
      settle(thresholdList()),
    ]);
  const points = (interest?.value ?? [])
    .map(toPoint)
    .sort((a, b) => a.settlementDate.localeCompare(b.settlementDate));
  const latestRow = (interest?.value ?? [])
    .sort((a, b) => a.settlementDate.localeCompare(b.settlementDate))
    .at(-1);
  const latest = points.at(-1) ?? null;
  const price = quote?.[0]?.price ?? null;
  const floatShares = stats?.trading.floatShares ?? null;
  const rate = borrow?.index.map.get(symbol) ?? null;
  const shortValue =
    latest && price != null ? latest.shortInterest * price : null;
  const missing = [
    !interest && "FINRA short interest",
    !borrow && "IBKR borrow",
    !volume && "FINRA short volume",
    !fails && "SEC fails-to-deliver",
  ].filter((item): item is string => Boolean(item));
  if (!points.length && !rate && !volume)
    throw new AltUnavailable(
      `No short data for ${symbol}. FINRA and IBKR cover US-listed equities.`,
      404,
      false,
    );
  const market = latestRow?.marketClassCode ?? null;
  return {
    data: {
      symbol,
      name: latestRow?.issueName ?? rate?.name ?? quote?.[0]?.name ?? null,
      market,
      interest: points,
      latest,
      price,
      currency: quote?.[0]?.currency ?? null,
      floatShares,
      sharesOutstanding: stats?.trading.sharesOutstanding ?? null,
      percentOfFloat:
        latest && floatShares ? latest.shortInterest / floatShares : null,
      shortValue,
      borrow: rate,
      borrowAsOf: borrow?.value.asOf ?? null,
      borrowHistory:
        rate && borrow && (history?.at(-1)?.date ?? "") < borrow.value.asOf
          ? [
              ...(history ?? []),
              {
                date: borrow.value.asOf,
                feeRate: rate.feeRate,
                available: rate.available,
              },
            ]
          : (history ?? []),
      borrowCost:
        shortValue != null && rate
          ? {
              annual: (shortValue * rate.feeRate) / 100,
              daily: (shortValue * rate.feeRate) / 100 / 360,
            }
          : null,
      shortVolume: volume?.data ?? null,
      fails: fails ?? [],
      threshold:
        threshold && (market === "NNM" || market === "SC")
          ? threshold.symbols.has(symbol)
          : null,
      thresholdDate: threshold?.date ?? null,
      missing,
    },
    source:
      "FINRA consolidated short interest · IBKR stock loan · FINRA Reg SHO · SEC fails-to-deliver · Nasdaq threshold list",
    asOf: latest?.settlementDate ?? null,
    fetchedAt: Date.now(),
    stale: Boolean(interest?.stale || borrow?.stale),
  };
}

/** Both settlement dates carry at least a million shares short, so a change is not a new listing's first print. */
function established(row: ShortRow) {
  if (row.shortInterest < 1_000_000 || row.changePercent == null) return false;
  return row.shortInterest / (1 + row.changePercent / 100) >= 1_000_000;
}

export async function shortTop(
  sort: ShortSort,
  limit: number,
  minVolume: number,
): Promise<AltResult<ShortTop>> {
  const date = await latestSettlement();
  const [table, borrow] = await Promise.all([
    settlementTable(date),
    settle(borrowSnapshot()),
  ]);
  const map = borrow?.index.map;
  const rows: ShortRow[] = table.value
    .filter((row) => (row[5] ?? 0) >= minVolume)
    .map(([symbol, name, market, shortInterest, change, adv, dtc]) => {
      const rate = map?.get(symbol);
      return {
        symbol,
        name,
        market,
        shortInterest,
        changePercent: change,
        averageDailyVolume: adv,
        daysToCover: dtc,
        feeRate: rate?.feeRate ?? null,
        available: rate?.available ?? null,
        availableMore: rate?.availableMore ?? false,
      };
    });
  const key: Record<ShortSort, (row: ShortRow) => number> = {
    daysToCover: (row) => row.daysToCover ?? -1,
    shortInterest: (row) => row.shortInterest,
    rising: (row) => (established(row) ? (row.changePercent ?? -1e9) : -1e9),
    falling: (row) => (established(row) ? -(row.changePercent ?? 1e9) : -1e9),
    borrowFee: (row) => row.feeRate ?? -1,
  };
  rows.sort((a, b) => key[sort](b) - key[sort](a));
  return {
    data: {
      settlementDate: date,
      borrowAsOf: borrow?.value.asOf ?? null,
      sort,
      minVolume,
      rows: rows.slice(0, limit),
    },
    source: "FINRA consolidated short interest · IBKR stock loan",
    asOf: date,
    fetchedAt: table.fetchedAt,
    stale: table.stale || Boolean(borrow?.stale),
  };
}

export async function failsTop(limit: number): Promise<AltResult<FailsTop>> {
  for (const file of failFiles(new Date(), 4)) {
    const rows = await failFile(file);
    if (!rows) continue;
    const latest = new Map<string, FailRow>();
    for (const [date, symbol, description, quantity, price] of rows) {
      const value = price == null ? null : quantity * price;
      const known = latest.get(symbol);
      if (!known || date > known.date)
        latest.set(symbol, {
          symbol,
          description,
          date,
          quantity,
          price,
          value,
        });
    }
    const sorted = [...latest.values()]
      .filter((row) => symbolPattern.test(row.symbol))
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
      .slice(0, limit);
    return {
      data: { file, rows: sorted },
      source: "SEC fails-to-deliver",
      asOf: rows.reduce((max, row) => (row[0] > max ? row[0] : max), ""),
      fetchedAt: Date.now(),
      stale: false,
    };
  }
  throw new AltUnavailable("SEC fails-to-deliver files are unavailable.");
}

export async function warmShorts() {
  const date = await latestSettlement();
  await settlementTable(date);
}

export const warmBorrow = recordBorrowHistory;
