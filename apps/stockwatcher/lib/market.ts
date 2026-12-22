import "server-only";
import { z } from "zod";
import constituents from "@/data/sp500.json";
import { AltUnavailable } from "./alt/types";
import {
  autoInterval,
  type BarSize,
  barMinutes,
  historyLimit,
  intervalIssue,
  isContinuous,
  isIntraday,
  rangeDays,
  refineAuto,
  warmupDays,
} from "./chart-interval";
import type {
  ChartPoint,
  CorporateEvent,
  Instrument,
  MarketSeries,
  News,
  Quote,
} from "./models";
import { isMoex, moexBars, moexQuotes, moexSeries } from "./moex";
import { type DatasetParams, relayDataset } from "./relay-datasets";
import {
  type ChartInterval,
  type Range,
  ranges,
  type Universe,
  universes,
} from "./universes";

const index = new Map(constituents.map((item) => [item.symbol, item]));
const str = z.string().optional().catch(undefined);
const num = z.number().optional().catch(undefined);
const column = z.array(z.number().nullable());
const sourceMeta = z.object({
  symbol: str,
  shortName: str,
  longName: str,
  currency: str,
  exchangeName: str,
  fullExchangeName: str,
  regularMarketPrice: num,
  regularMarketTime: num,
  previousClose: num,
  chartPreviousClose: num,
  regularMarketDayHigh: num,
  regularMarketDayLow: num,
  regularMarketVolume: num,
  fiftyTwoWeekHigh: num,
  fiftyTwoWeekLow: num,
  marketCap: num,
  gmtoffset: num,
  exchangeTimezoneName: str,
  currentTradingPeriod: z
    .object({ regular: z.object({ start: num, end: num }).optional() })
    .optional()
    .catch(undefined),
});
const sourceBars = z.object({
  timestamp: z.array(z.number()).optional().catch(undefined),
  meta: sourceMeta.optional().catch(undefined),
  events: z
    .object({
      dividends: z
        .record(z.string(), z.object({ amount: num, date: num }))
        .optional()
        .catch(undefined),
      splits: z
        .record(
          z.string(),
          z.object({
            date: num,
            numerator: num,
            denominator: num,
            splitRatio: str,
          }),
        )
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  indicators: z
    .object({
      quote: z.array(z.record(z.string(), column)).optional().catch(undefined),
      adjclose: z
        .array(z.object({ adjclose: column.optional().catch(undefined) }))
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});
type SourceBars = z.infer<typeof sourceBars>;
const chartResponse = z.object({
  chart: z
    .object({ result: z.array(sourceBars).nullish() })
    .nullish()
    .catch(undefined),
});
const sparkResponse = z.object({
  spark: z
    .object({
      result: z
        .array(
          z.object({
            symbol: z.string(),
            response: z.array(sourceBars).nullish(),
          }),
        )
        .nullish(),
    })
    .nullish()
    .catch(undefined),
});
const searchResponse = z.object({
  quotes: z
    .array(
      z.object({
        symbol: str,
        shortname: str,
        longname: str,
        exchDisp: str,
        typeDisp: str,
      }),
    )
    .optional()
    .catch(undefined),
  news: z
    .array(
      z.object({
        uuid: str,
        title: str,
        publisher: str,
        link: str,
        providerPublishTime: num,
        relatedTickers: z.array(z.string()).optional().catch(undefined),
      }),
    )
    .optional()
    .catch(undefined),
});
const trendingResponse = z.object({
  finance: z
    .object({
      result: z
        .array(
          z.object({ quotes: z.array(z.object({ symbol: str })).optional() }),
        )
        .nullish(),
    })
    .nullish()
    .catch(undefined),
});
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const asNumber = (value: unknown) => (finite(value) ? value : null);

/** Raw Yahoo JSON through the relay, with the errors callers have always matched on. */
export async function yahooData<T>(
  dataset: string,
  params: DatasetParams,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    return (await relayDataset(dataset, params, schema)).data;
  } catch (error) {
    if (error instanceof AltUnavailable && error.status === 404)
      throw new Error("Symbol not found");
    throw new Error("Yahoo Finance is temporarily unavailable");
  }
}

/** Which bars can supply the previous close: intraday, daily, or neither. */
type QuoteBars = "intraday" | "daily" | "coarse";
const quoteBars = (range: Range): QuoteBars =>
  range === "1D" ? "intraday" : ranges[range][1] === "1d" ? "daily" : "coarse";

function makeQuote(
  symbol: string,
  bars: SourceBars,
  kind: QuoteBars,
): Quote | null {
  const meta = bars.meta;
  if (
    !meta?.currency ||
    !finite(meta.regularMarketPrice) ||
    !finite(meta.regularMarketTime)
  )
    return null;
  const closes = bars.indicators?.quote?.[0]?.close ?? [];
  const timestamps = bars.timestamp ?? [];
  // Sessions are dated on the exchange's clock: Sydney opens at 23:00 UTC,
  // so a UTC date would put its first hour in the previous session.
  const offset = meta.gmtoffset ?? 0;
  const localDate = (time: number) =>
    new Date((time + offset) * 1000).toISOString().slice(0, 10);
  const dateKey = localDate(meta.regularMarketTime);
  const lastBar = timestamps.at(-1);
  // Daily Yahoo bars are stamped near the session open. The last dated bar
  // can describe today's still-forming session or the previous completed one.
  const dailyPrevious = closes.findLast(
    (value, i) =>
      finite(value) && timestamps[i] && localDate(timestamps[i]) < dateKey,
  );
  const openIndex = timestamps.findIndex((time) => localDate(time) === dateKey);
  const previous =
    kind === "intraday"
      ? asNumber(meta.previousClose ?? dailyPrevious ?? meta.chartPreviousClose)
      : kind === "daily"
        ? asNumber(dailyPrevious)
        : null;
  const open =
    openIndex >= 0 && lastBar
      ? asNumber(bars.indicators?.quote?.[0]?.open?.[openIndex])
      : null;
  const change = previous != null ? meta.regularMarketPrice - previous : null;
  const regular = meta.currentTradingPeriod?.regular;
  const market =
    finite(regular?.start) &&
    finite(regular?.end) &&
    regular.end > regular.start
      ? {
          open: regular.start,
          close: regular.end,
          session: localDate(regular.start),
        }
      : undefined;
  return {
    symbol,
    name: meta.longName ?? meta.shortName ?? index.get(symbol)?.name ?? symbol,
    exchange: meta.fullExchangeName ?? meta.exchangeName ?? "",
    currency: meta.currency,
    price: meta.regularMarketPrice,
    previous,
    change,
    percent: change != null && previous ? (change / previous) * 100 : null,
    time: meta.regularMarketTime,
    session: dateKey,
    market,
    open,
    high: asNumber(meta.regularMarketDayHigh),
    low: asNumber(meta.regularMarketDayLow),
    yearHigh: asNumber(meta.fiftyTwoWeekHigh),
    yearLow: asNumber(meta.fiftyTwoWeekLow),
    volume: asNumber(meta.regularMarketVolume),
    cap: asNumber(meta.marketCap),
  };
}

const warmupPeriods: Record<Range, string> = {
  "1D": "5d",
  "5D": "1mo",
  "1M": "2y",
  "3M": "2y",
  "6M": "2y",
  YTD: "2y",
  "1Y": "2y",
  "2Y": "5y",
  "5Y": "10y",
  "10Y": "max",
  MAX: "max",
};
const WARMUP_DAYS = 420;

function monthsAgo(months: number) {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() - months);
  return Math.floor(date.getTime() / 1000);
}

/** Index of the first bar the requested range would have shown on its own. */
function visibleFrom(points: ChartPoint[], range: Range, offset: number) {
  if (points.length === 0) return 0;
  const day = (time: number) =>
    new Date((time + offset) * 1000).toISOString().slice(0, 10);
  if (range === "1D" || range === "5D") {
    const sessions = [...new Set(points.map((point) => day(point.time)))];
    const keep = new Set(sessions.slice(range === "1D" ? -1 : -5));
    return Math.max(
      0,
      points.findIndex((point) => keep.has(day(point.time))),
    );
  }
  if (range === "MAX") return 0;
  const cutoff =
    range === "YTD"
      ? Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000
      : monthsAgo(
          {
            "1M": 1,
            "3M": 3,
            "6M": 6,
            "1Y": 12,
            "2Y": 24,
            "5Y": 60,
            "10Y": 120,
          }[range],
        );
  const index = points.findIndex((point) => point.time >= cutoff);
  return index < 0 ? points.length - 1 : index;
}

export async function series(
  symbol: string,
  range: Range,
  since?: string,
  warmup = false,
  barSize?: ChartInterval,
): Promise<MarketSeries> {
  if (barSize) return sizedSeries(symbol, range, barSize, since, warmup);
  if (isMoex(symbol)) return moexSeries(symbol, range, since);
  const [period, interval] = ranges[range];
  const start = since ? Date.parse(since) / 1000 : null;
  const end = Math.floor(Date.now() / 1000);
  const fetchStart =
    start != null && warmup ? start - WARMUP_DAYS * 86400 : start;
  const query: Record<string, string> =
    start == null || fetchStart == null
      ? {
          range: warmup ? warmupPeriods[range] : period,
          interval,
          events: "div,splits",
        }
      : {
          period1: String(fetchStart),
          period2: String(end + 86400),
          interval: end - start > 730 * 86400 ? "1wk" : "1d",
          events: "div,splits",
        };
  const result = await yahooData(
    "yahoo.chart",
    { symbol, ...query, ttl: range === "1D" && !since ? 45 : 240 },
    chartResponse,
  );
  const bars = result.chart?.result?.[0];
  if (!bars) return { quote: null, points: [] };
  const points = barsToPoints(bars);
  const lead = !warmup
    ? 0
    : start != null
      ? Math.max(
          0,
          points.findIndex((point) => point.time >= start),
        )
      : visibleFrom(points, range, bars.meta?.gmtoffset ?? 0);
  return {
    quote: makeQuote(symbol, bars, since ? "daily" : quoteBars(range)),
    points,
    lead,
    source: "Yahoo Finance",
    events: corporateEvents(bars),
  };
}

function barsToPoints(bars: SourceBars): ChartPoint[] {
  const values = bars.indicators?.quote?.[0];
  const adjusted = bars.indicators?.adjclose?.[0]?.adjclose;
  const points: ChartPoint[] = [];
  bars.timestamp?.forEach((time, i) => {
    const open = values?.open?.[i],
      high = values?.high?.[i],
      low = values?.low?.[i],
      close = values?.close?.[i];
    if (finite(open) && finite(high) && finite(low) && finite(close)) {
      points.push({
        time,
        open,
        high,
        low,
        close,
        adjustedClose: asNumber(adjusted?.[i]) ?? undefined,
        volume: asNumber(values?.volume?.[i]),
      });
    }
  });
  return points;
}

/** A bar size that cannot draw the requested window. */
export class IntervalError extends Error {}

/**
 * Yahoo ends a series with a bar stamped at the last trade: the closing
 * print after the final intraday bar, or today on its own beside the month
 * it belongs to. Folding it into the bar before keeps one candle per period.
 */
export function foldLiveBar(
  points: ChartPoint[],
  size: BarSize,
  lastTrade: number | undefined,
  offset = 0,
): ChartPoint[] {
  const live = points.at(-1);
  const prior = points.at(-2);
  if (!live || !prior || size === "1d" || lastTrade == null) return points;
  if (Math.abs(live.time - lastTrade) > 1) return points;
  const month = (time: number) =>
    new Date((time + offset) * 1000).toISOString().slice(0, 7);
  const samePeriod =
    size === "1mo"
      ? month(live.time) === month(prior.time)
      : size === "1wk"
        ? live.time - prior.time < 7 * 86400
        : live.time - prior.time <= barMinutes[size] * 60 &&
          !live.volume &&
          live.high === live.low;
  if (!samePeriod) return points;
  return [
    ...points.slice(0, -2),
    {
      ...prior,
      high: Math.max(prior.high, live.high),
      low: Math.min(prior.low, live.low),
      close: live.close,
      adjustedClose: live.adjustedClose ?? prior.adjustedClose,
      volume:
        prior.volume == null && live.volume == null
          ? null
          : (prior.volume ?? 0) + (live.volume ?? 0),
    },
  ];
}

/** Index of the first bar inside the window; everything before it is history to pan into. */
export function windowStart(
  points: ChartPoint[],
  range: Range,
  since: string | undefined,
  options: { offset?: number; continuous?: boolean; intraday?: boolean } = {},
): number {
  const { offset = 0, continuous = false, intraday = false } = options;
  const last = points.at(-1);
  if (!last) return 0;
  if (!since && continuous && intraday && (range === "1D" || range === "5D")) {
    const cutoff = last.time - rangeDays(range) * 86400;
    return points.findIndex((point) => point.time >= cutoff);
  }
  if (!since) return visibleFrom(points, range, offset);
  const start = Date.parse(since) / 1000;
  const index = points.findIndex((point) => point.time >= start);
  return index < 0 ? points.length - 1 : index;
}

async function sizedSeries(
  symbol: string,
  range: Range,
  interval: ChartInterval,
  since: string | undefined,
  warmup: boolean,
): Promise<MarketSeries> {
  const now = Date.now() / 1000;
  const days = since
    ? Math.max(1, (now - Date.parse(since) / 1000) / 86400)
    : rangeDays(range);
  const issue =
    interval === "auto" ? null : intervalIssue(interval, days, symbol);
  if (issue) throw new IntervalError(`${issue}.`);
  const load = (size: BarSize) => {
    const reach = Math.min(
      days + (warmup ? warmupDays(size, symbol) : isIntraday(size) ? 4 : 1),
      historyLimit(size, symbol) + (isMoex(symbol) ? 5 : 0),
    );
    const from = Math.max(0, Math.floor(now - reach * 86400));
    return isMoex(symbol)
      ? moexBars(symbol, from, size)
      : yahooBars(symbol, from, size);
  };
  let size = interval === "auto" ? autoInterval(days, symbol) : interval;
  let loaded = await load(size);
  if (interval === "auto" && !Number.isFinite(days)) {
    const refined = refineAuto(loaded.points.length);
    if (refined !== size) {
      size = refined;
      loaded = await load(size);
    }
  }
  const { offset, ...result } = loaded;
  const first = windowStart(result.points, range, since, {
    offset,
    continuous: isContinuous(symbol),
    intraday: isIntraday(size),
  });
  return {
    ...result,
    points: warmup ? result.points : result.points.slice(first),
    lead: warmup ? first : 0,
    interval: size,
  };
}

async function yahooBars(symbol: string, from: number, size: BarSize) {
  const result = await yahooData(
    "yahoo.chart",
    {
      symbol,
      period1: from,
      period2: Math.floor(Date.now() / 1000) + 86400,
      interval: size,
      events: "div,splits",
      ttl: barMinutes[size] <= 5 ? 45 : isIntraday(size) ? 120 : 240,
    },
    chartResponse,
  );
  const bars = result.chart?.result?.[0];
  if (!bars) return { quote: null, points: [], offset: 0 };
  const offset = bars.meta?.gmtoffset ?? 0;
  return {
    quote: makeQuote(
      symbol,
      bars,
      isIntraday(size) ? "intraday" : size === "1d" ? "daily" : "coarse",
    ),
    points: foldLiveBar(
      barsToPoints(bars),
      size,
      bars.meta?.regularMarketTime,
      offset,
    ),
    offset,
    timezone: bars.meta?.exchangeTimezoneName,
    source: "Yahoo Finance",
    events: corporateEvents(bars),
  };
}

function corporateEvents(bars: SourceBars): CorporateEvent[] {
  const dividends = Object.values(bars.events?.dividends ?? {}).flatMap(
    (item): CorporateEvent[] =>
      finite(item.amount) && finite(item.date)
        ? [{ kind: "dividend", time: item.date, amount: item.amount }]
        : [],
  );
  const splits = Object.values(bars.events?.splits ?? {}).flatMap(
    (item): CorporateEvent[] =>
      finite(item.date)
        ? [
            {
              kind: "split",
              time: item.date,
              ratio:
                item.splitRatio ??
                `${item.numerator ?? "?"}:${item.denominator ?? "?"}`,
            },
          ]
        : [],
  );
  return [...dividends, ...splits].sort((a, b) => a.time - b.time);
}

function sparkWindow(since?: string) {
  const days = since ? (Date.now() - Date.parse(since)) / 86400000 : 0;
  if (!since || days <= 3) return { range: "5d", interval: "1d" };
  if (days <= 27) return { range: "1mo", interval: "1d" };
  if (days <= 86) return { range: "3mo", interval: "1d" };
  if (days <= 175) return { range: "6mo", interval: "1d" };
  if (days <= 360) return { range: "1y", interval: "1d" };
  if (days <= 720) return { range: "2y", interval: "1d" };
  if (days <= 1815) return { range: "5y", interval: "1wk" };
  return { range: "max", interval: "1wk" };
}

async function spark(symbols: string[], since?: string) {
  const result = await yahooData(
    "yahoo.spark",
    {
      symbols: symbols.join(","),
      ...sparkWindow(since),
      ttl: since ? 180 : 65,
    },
    sparkResponse,
  );
  return (result.spark?.result ?? []).flatMap(({ symbol, response }) => {
    const bars = response?.[0];
    const quote = bars && makeQuote(symbol, bars, "daily");
    if (!bars || !quote) return [];
    if (!since) return [quote];
    const start = Date.parse(since) / 1000;
    const close = bars.indicators?.quote?.[0]?.close?.find(
      (close, i) =>
        finite(close) && close > 0 && (bars.timestamp?.[i] ?? 0) >= start,
    );
    return [
      {
        ...quote,
        periodPercent: close ? (quote.price / close - 1) * 100 : null,
      },
    ];
  });
}

export async function quotes(
  symbols: string[],
  since?: string,
): Promise<Quote[]> {
  const unique = [...new Set(symbols)].sort();
  const ordered = unique.filter((symbol) => !isMoex(symbol));
  const moscow = unique.filter(isMoex);
  const moscowBatches = Array.from(
    { length: Math.ceil(moscow.length / 20) },
    (_, i) => moscow.slice(i * 20, (i + 1) * 20),
  );
  const russianQuotes = Promise.allSettled(
    moscowBatches.map((batch) => moexQuotes(batch, since)),
  );
  const batches = Array.from(
    { length: Math.ceil(ordered.length / 20) },
    (_, i) => ordered.slice(i * 20, (i + 1) * 20),
  );
  const found: Quote[] = [];
  for (let i = 0; i < batches.length; i += 5) {
    const results = await Promise.allSettled(
      batches.slice(i, i + 5).map((batch) => spark(batch, since)),
    );
    for (const result of results)
      if (result.status === "fulfilled") found.push(...result.value);
  }
  // A thinly traded listing can return a single daily bar, which leaves no
  // previous close; the intraday chart's previous close fills the day change,
  // measured against the price this quote already reports.
  const changeless = found
    .filter((quote) => quote.previous == null)
    .slice(0, 12);
  if (changeless.length) {
    const refilled = await Promise.allSettled(
      changeless.map((quote) => series(quote.symbol, "1D")),
    );
    refilled.forEach((result, i) => {
      const quote = changeless[i];
      const fresh = result.status === "fulfilled" ? result.value.quote : null;
      if (!fresh?.previous || fresh.currency !== quote.currency) return;
      const change = quote.price - fresh.previous;
      found[found.indexOf(quote)] = {
        ...quote,
        previous: fresh.previous,
        change,
        percent: (change / fresh.previous) * 100,
      };
    });
  }
  if (found.length === 0 && ordered.length <= 8) {
    const fallback = await Promise.allSettled(
      ordered.map((symbol) => series(symbol, "1D", since)),
    );
    for (const result of fallback) {
      if (result.status === "fulfilled" && result.value.quote) {
        const quote = result.value.quote;
        const base = result.value.points[0]?.close;
        found.push(
          since
            ? {
                ...quote,
                periodPercent: base ? (quote.price / base - 1) * 100 : null,
              }
            : quote,
        );
      }
    }
  }
  for (const result of await russianQuotes)
    if (result.status === "fulfilled") found.push(...result.value);
  return found;
}

export function members(universe: Universe): Instrument[] {
  if (universe === "S&P 500") return constituents;
  return universes[universe].map(
    (symbol) => index.get(symbol) ?? { symbol, name: symbol },
  );
}

export async function search(
  query: string,
): Promise<{ instruments: Instrument[]; news: News[] }> {
  let output: z.infer<typeof searchResponse> = {};
  const needle = query.toLowerCase();
  const local = constituents
    .filter(
      (item) =>
        item.symbol.toLowerCase().startsWith(needle) ||
        item.name.toLowerCase().includes(needle),
    )
    .slice(0, 8);
  try {
    output = await yahooData(
      "yahoo.search",
      {
        q: query,
        quotesCount: 10,
        newsCount: 12,
        enableFuzzyQuery: "true",
        ttl: 300,
      },
      searchResponse,
    );
  } catch (error) {
    if (local.length === 0) throw error;
  }
  const remote = (output.quotes ?? []).flatMap((item): Instrument[] =>
    item.symbol
      ? [
          {
            symbol: item.symbol,
            name: item.longname ?? item.shortname ?? item.symbol,
            exchange: item.exchDisp,
            type: item.typeDisp,
            sector: index.get(item.symbol)?.sector,
          },
        ]
      : [],
  );
  return {
    instruments: [
      ...new Map(
        [...local, ...remote].map((item) => [item.symbol, item]),
      ).values(),
    ],
    news: (output.news ?? []).flatMap((item): News[] =>
      item.title && item.link?.startsWith("https://")
        ? [
            {
              title: item.title,
              url: item.link,
              publisher: item.publisher ?? "Yahoo Finance",
              time: item.providerPublishTime ?? 0,
            },
          ]
        : [],
    ),
  };
}

export async function comparison(
  symbols: string[],
  range: Range,
  since?: string,
) {
  const responses = await Promise.allSettled(
    symbols.map((symbol) => series(symbol, range, since)),
  );
  const available = responses.flatMap((item, i) =>
    item.status === "fulfilled" && item.value.points.length > 1
      ? [{ symbol: symbols[i], points: item.value.points }]
      : [],
  );
  const adjusted =
    available.length > 0 &&
    available.every(({ points }) =>
      points.every((point) => point.adjustedClose != null),
    );
  const historical = available.map(({ symbol, points }) => ({
    symbol,
    byDay: new Map(
      points.map((item) => [
        new Date(item.time * 1000).toISOString().slice(0, 10),
        adjusted ? item.adjustedClose! : item.close,
      ]),
    ),
  }));
  const reported = available.map((item) => item.symbol);
  const dates =
    historical.length < 2
      ? []
      : [...historical[0].byDay.keys()].filter((date) =>
          historical.every((item) => (item.byDay.get(date) ?? 0) > 0),
        );
  const first = dates[0];
  const points =
    dates.length > 1
      ? dates.map((date) => ({
          date,
          ...Object.fromEntries(
            historical.map((item) => [
              item.symbol,
              (item.byDay.get(date)! / item.byDay.get(first)! - 1) * 100,
            ]),
          ),
        }))
      : [];
  return {
    points,
    symbols: reported,
    missing: symbols.filter((symbol) => !reported.includes(symbol)),
    adjusted,
    source: symbols.every(isMoex)
      ? "Moscow Exchange"
      : symbols.some(isMoex)
        ? "Yahoo Finance · Moscow Exchange"
        : "Yahoo Finance",
  };
}

export const historyIntervals = ["1d", "1wk", "1mo"] as const;
export type HistoryInterval = (typeof historyIntervals)[number];
export type History = {
  symbol: string;
  name: string | null;
  currency: string | null;
  points: ChartPoint[];
  /** Share splits in the window; factor 2 means one share became two. */
  splits: { time: number; factor: number }[];
};

/**
 * Long daily, weekly or monthly history for analytics. Closes are adjusted
 * for splits and dividends when Yahoo provides an adjusted series, so
 * returns are total returns; `adjusted: false` keeps the traded closes, for
 * valuing a holding on a past date.
 */
export async function history(
  symbol: string,
  years: number,
  interval: HistoryInterval,
  options: { adjusted?: boolean } = {},
): Promise<History> {
  const adjust = options.adjusted ?? true;
  const end = Math.floor(Date.now() / 1000);
  const result = await yahooData(
    "yahoo.chart",
    {
      symbol,
      period1: end - Math.round(years * 365.25 * 86400),
      period2: end + 86400,
      interval,
      events: "div,splits",
      ttl: interval === "1d" ? 900 : 3600,
    },
    chartResponse,
  );
  const bars = result.chart?.result?.[0];
  if (!bars)
    return { symbol, name: null, currency: null, points: [], splits: [] };
  const values = bars.indicators?.quote?.[0];
  const adjusted = bars.indicators?.adjclose?.[0]?.adjclose;
  const points: ChartPoint[] = [];
  bars.timestamp?.forEach((time, i) => {
    const open = values?.open?.[i],
      high = values?.high?.[i],
      low = values?.low?.[i],
      close = values?.close?.[i];
    if (finite(open) && finite(high) && finite(low) && finite(close)) {
      const adj = adjusted?.[i];
      const adjustment = adjust && finite(adj) ? adj / close : 1;
      points.push({
        time,
        open: open * adjustment,
        high: high * adjustment,
        low: low * adjustment,
        close: close * adjustment,
        volume: asNumber(values?.volume?.[i]),
      });
    }
  });
  return {
    symbol,
    name: bars.meta?.longName ?? bars.meta?.shortName ?? null,
    currency: bars.meta?.currency ?? null,
    points,
    splits: Object.values(bars.events?.splits ?? {}).flatMap((split) =>
      finite(split.date) &&
      finite(split.numerator) &&
      finite(split.denominator) &&
      split.numerator > 0 &&
      split.denominator > 0
        ? [{ time: split.date, factor: split.numerator / split.denominator }]
        : [],
    ),
  };
}

export type WireItem = News & { symbols: string[]; id: string };

/** Recent headlines for each symbol, merged and de-duplicated by story. */
export async function newsWire(symbols: string[]): Promise<WireItem[]> {
  const results = await Promise.allSettled(
    symbols.map((symbol) =>
      yahooData(
        "yahoo.search",
        { q: symbol, quotesCount: 0, newsCount: 8, ttl: 300 },
        searchResponse,
      ).then((output) => ({ symbol, output })),
    ),
  );
  const stories = new Map<string, WireItem>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    const { symbol, output } = result.value;
    for (const item of output.news ?? []) {
      if (!item.title || !item.link?.startsWith("https://")) continue;
      const id = item.uuid || item.link;
      const related = item.relatedTickers ?? [];
      const prior = stories.get(id);
      stories.set(id, {
        id,
        title: item.title,
        url: item.link,
        publisher: item.publisher ?? "Yahoo Finance",
        time: item.providerPublishTime ?? 0,
        symbols: [
          ...new Set([
            ...(prior?.symbols ?? []),
            symbol,
            ...related.filter((ticker) => symbols.includes(ticker)),
          ]),
        ],
      });
    }
  }
  return [...stories.values()].sort((a, b) => b.time - a.time);
}

export async function trending(region = "US") {
  const result = await yahooData(
    "yahoo.trending",
    { region, count: 20, ttl: 300 },
    trendingResponse,
  );
  return (result.finance?.result?.[0]?.quotes ?? []).flatMap((item) =>
    item.symbol ? [item.symbol] : [],
  );
}
