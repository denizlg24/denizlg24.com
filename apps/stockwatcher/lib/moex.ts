import "server-only";
import { z } from "zod";
import type { BarSize } from "./chart-interval";
import type { ChartPoint, MarketSeries, Quote } from "./models";
import { relayDataset } from "./relay-datasets";
import type { Range } from "./universes";

export const isMoex = (symbol: string) => symbol.endsWith(".ME");
const block = z.object({
  columns: z.array(z.string()),
  data: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
});
type Block = z.infer<typeof block>;
const issResponse = z.object({
  securities: block.optional(),
  marketdata: block.optional(),
  candles: block.optional(),
});
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const localTime = (value: string) =>
  Date.parse(`${value.replace(" ", "T")}+03:00`) / 1000;
const rows = (source: Block | undefined) =>
  (source?.data ?? []).map((row) =>
    Object.fromEntries(
      (source?.columns ?? []).map((name, index) => [name, row[index]]),
    ),
  );

async function iss(path: string, params: Record<string, string>) {
  try {
    return (await relayDataset("moex.iss", { path, ...params }, issResponse))
      .data;
  } catch {
    throw new Error("Moscow Exchange data is temporarily unavailable.");
  }
}

export async function moexQuotes(
  symbols: string[],
  since?: string,
): Promise<Quote[]> {
  if (!symbols.length) return [];
  const { securities, marketdata } = await iss("/securities.json", {
    securities: symbols.map((symbol) => symbol.slice(0, -3)).join(","),
    "iss.only": "securities,marketdata",
  });
  const requested = new Set(symbols);
  const metadata = new Map(rows(securities).map((row) => [row.SECID, row]));
  const quotes = rows(marketdata).flatMap((row) => {
    const symbol = `${row.SECID}.ME`;
    const info = metadata.get(row.SECID);
    const price = number(row.LAST);
    const time =
      typeof row.SYSTIME === "string" && typeof row.TIME === "string"
        ? localTime(`${row.SYSTIME.slice(0, 10)} ${row.TIME}`)
        : NaN;
    if (!requested.has(symbol) || price == null || !Number.isFinite(time))
      return [];
    const change = number(row.CHANGE);
    const previous = change != null ? price - change : number(info?.PREVPRICE);
    return [
      {
        symbol,
        name: String(info?.SECNAME ?? row.SECID),
        currency: "RUB",
        exchange: "Moscow Exchange",
        price,
        previous,
        change,
        percent: previous && change != null ? (change / previous) * 100 : null,
        time,
        open: number(row.OPEN),
        high: number(row.HIGH),
        low: number(row.LOW),
        volume: number(row.VOLTODAY),
        cap: number(row.ISSUECAPITALIZATION),
        yearHigh: null,
        yearLow: null,
      },
    ];
  });
  if (!since) return quotes;
  const till = new Date(Date.parse(since) + 14 * 86400000)
    .toISOString()
    .slice(0, 10);
  const valuations: Quote[] = [];
  for (let i = 0; i < quotes.length; i += 4) {
    const batch = await Promise.all(
      quotes.slice(i, i + 4).map(async (quote) => {
        try {
          const path = `/securities/${encodeURIComponent(quote.symbol.slice(0, -3))}/candles.json`;
          const data = await iss(path, { from: since, till, interval: "24" });
          const first = number(rows(data.candles)[0]?.close);
          return {
            ...quote,
            periodPercent: first ? (quote.price / first - 1) * 100 : null,
          };
        } catch {
          return { ...quote, periodPercent: null };
        }
      }),
    );
    valuations.push(...batch);
  }
  return valuations;
}

export async function moexSeries(
  symbol: string,
  range: Range,
  since?: string,
): Promise<MarketSeries> {
  const now = new Date();
  const from = new Date(now);
  if (range === "YTD") from.setUTCMonth(0, 1);
  else if (range === "MAX") from.setTime(0);
  else {
    const days: Record<Exclude<Range, "YTD" | "MAX">, number> = {
      "1D": 1,
      "5D": 7,
      "1M": 30,
      "3M": 90,
      "6M": 185,
      "1Y": 365,
      "2Y": 731,
      "5Y": 1826,
      "10Y": 3653,
    };
    from.setUTCDate(from.getUTCDate() - days[range]);
  }
  const start = since ?? from.toISOString().slice(0, 10);
  const length = (now.getTime() - Date.parse(start)) / 86_400_000;
  const interval = since
    ? length > 730
      ? "7"
      : "24"
    : range === "1D"
      ? "10"
      : range === "5D"
        ? "60"
        : range === "5Y" || range === "10Y" || range === "MAX"
          ? "7"
          : "24";
  const quote = moexQuotes([symbol])
    .then((items) => items[0] ?? null)
    .catch(() => null);
  const points = await candles(symbol, start, interval, 3000);
  return { quote: await quote, points, source: "Moscow Exchange" };
}

const DATED = new Set(["24", "7", "31"]);

async function candles(
  symbol: string,
  from: string,
  interval: string,
  limit: number,
): Promise<ChartPoint[]> {
  const path = `/securities/${encodeURIComponent(symbol.slice(0, -3))}/candles.json`;
  const points: ChartPoint[] = [];
  for (let offset = 0; offset < limit; ) {
    const result = await iss(path, { from, interval, start: String(offset) });
    const page = rows(result.candles);
    for (const row of page) {
      const open = number(row.open),
        high = number(row.high),
        low = number(row.low),
        close = number(row.close);
      const time =
        typeof row.begin === "string"
          ? DATED.has(interval)
            ? Date.parse(`${row.begin.slice(0, 10)}T12:00:00Z`) / 1000
            : localTime(row.begin)
          : NaN;
      if (
        open != null &&
        high != null &&
        low != null &&
        close != null &&
        Number.isFinite(time)
      ) {
        points.push({
          time,
          open,
          high,
          low,
          close,
          volume: number(row.volume),
        });
      }
    }
    if (page.length < 500) break;
    offset += page.length;
  }
  return points;
}

/** Merges bars into clock-aligned buckets of `minutes`. */
export function mergeBars(points: ChartPoint[], minutes: number): ChartPoint[] {
  const merged: ChartPoint[] = [];
  const seconds = minutes * 60;
  for (const point of points) {
    const time = Math.floor(point.time / seconds) * seconds;
    const last = merged.at(-1);
    if (last?.time !== time) {
      merged.push({ ...point, time });
      continue;
    }
    last.high = Math.max(last.high, point.high);
    last.low = Math.min(last.low, point.low);
    last.close = point.close;
    if (point.volume != null) last.volume = (last.volume ?? 0) + point.volume;
  }
  return merged;
}

const issIntervals: Partial<Record<BarSize, string>> = {
  "1m": "1",
  "10m": "10",
  // Built from 10-minute candles; the exchange has no half-hour series.
  "30m": "10",
  "1h": "60",
  "1d": "24",
  "1wk": "7",
  "1mo": "31",
};

/** Candles from `from` (unix seconds) to now at one bar size. */
export async function moexBars(symbol: string, from: number, size: BarSize) {
  const interval = issIntervals[size];
  if (!interval)
    throw new Error("Moscow Exchange does not publish this bar size.");
  const [quote, points] = await Promise.all([
    moexQuotes([symbol])
      .then((items) => items[0] ?? null)
      .catch(() => null),
    // Candles come oldest first, so a cap that bites would drop the latest.
    candles(
      symbol,
      new Date(from * 1000).toISOString().slice(0, 10),
      interval,
      15_000,
    ),
  ]);
  return {
    quote,
    points: size === "30m" ? mergeBars(points, 30) : points,
    offset: 3 * 3600,
    timezone: "Europe/Moscow",
    source: "Moscow Exchange",
  };
}
