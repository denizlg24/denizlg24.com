import type { z } from "zod";
import { type Cached, cached } from "../cache";
import { altText } from "../http";
import { type AltResult, AltUnavailable } from "../types";
import {
  type Dividend,
  dividendBody,
  dividendsSchema,
  earningsBody,
  economicBody,
  type Release,
  type Report,
  releasesSchema,
  reportsSchema,
  seasonBody,
} from "./types";

/**
 * Finviz renders each calendar from JSON embedded in its page. A page lists
 * one day of earnings or dividends, 50 at most, so days are read largest
 * company first and the rest are only counted.
 */
const LABEL = "Finviz";
const HOUR = 3_600_000;
const ROOT = "https://finviz.com/calendar";

export function embedded<S extends z.ZodType>(
  html: string,
  key: string,
  schema: S,
): z.infer<S> {
  const json = html.match(
    /<script type="application\/json" data-ssr-props[^>]*>([\s\S]*?)<\/script>/,
  )?.[1];
  const props: unknown = json ? JSON.parse(json) : null;
  const body =
    props && typeof props === "object"
      ? Object.entries(props).find(([name]) => name === key)?.[1]
      : null;
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new AltUnavailable(`${LABEL}'s calendar came in an unknown format.`);
  return parsed.data as z.infer<S>;
}

const page = (path: string) =>
  altText(LABEL, `${ROOT}/${path}`, {
    headers: { "User-Agent": "markets-relay-archive", Accept: "text/html" },
    maxBytes: 5_000_000,
  });

const millions = (value: number | null) =>
  value === null ? null : value * 1_000_000;
/** Finviz writes a time of 12:00 when it knows only the day. */
const timeOf = (stamp: string): Report["time"] => {
  const hour = Number(stamp.slice(11, 13));
  if (!hour || hour === 12) return "unknown";
  return hour < 12 ? "before" : "after";
};

type Entry = z.infer<typeof seasonBody>["entries"][number] &
  Partial<z.infer<typeof earningsBody>["entries"]["items"][number]>;
export const reportOf = (entry: Entry): Report => ({
  symbol: entry.ticker,
  name: entry.company,
  date: entry.earningsDate.slice(0, 10),
  time: timeOf(entry.earningsDate),
  estimated: entry.isEarningDateEstimate ?? false,
  industry: entry.boxoverData?.industry ?? null,
  marketCap: millions(entry.marketCap),
  epsForecast: entry.epsEstimate,
  epsActual: entry.epsActual,
  epsSurprise: entry.epsSurprise ?? null,
  salesForecast: millions(entry.salesEstimate),
  salesActual: millions(entry.salesActual),
  salesSurprise: entry.salesSurprise ?? null,
  reaction: entry.oneDayPriceReaction ?? null,
});

const wrap = <T>(cache: Cached<T>): AltResult<T> => ({
  data: cache.value,
  source: LABEL,
  asOf: null,
  fetchedAt: cache.fetchedAt,
  stale: cache.stale,
});

export async function seasonPreview() {
  return wrap(
    await cached({
      source: "finviz.season",
      key: "preview",
      ttlMs: 3 * HOUR,
      schema: reportsSchema,
      load: async () => {
        const body = embedded(
          await page("earnings/season-preview"),
          "earningsSeasonPreview",
          seasonBody,
        );
        return {
          reports: body.entries.map(reportOf),
          totals: body.totalsPerDay,
        };
      },
    }),
  );
}

/**
 * A copy read once the day had settled keeps its figures; one read before then
 * may still hold estimates, however old the day is now.
 */
const ttlFor = (date: string) => (fetchedAt: number) => {
  const age = fetchedAt - Date.parse(`${date}T00:00:00Z`);
  return age > 5 * 24 * HOUR
    ? 7 * 24 * HOUR
    : age > -24 * HOUR
      ? HOUR / 2
      : 6 * HOUR;
};

export async function earningsDay(date: string) {
  return wrap(
    await cached({
      source: "finviz.earnings",
      key: date,
      ttlMs: ttlFor(date),
      schema: reportsSchema,
      load: async () => {
        const { entries } = embedded(
          await page(`earnings?dateFrom=${date}&sort=-marketCap`),
          "earnings",
          earningsBody,
        );
        return {
          reports: entries.items
            .map(reportOf)
            .filter((report) => report.date === date),
          totals: { [date]: entries.totalItemsCount },
        };
      },
    }),
  );
}

const direction = (value: number | null | undefined) =>
  value === 1 ? true : value === -1 ? false : null;

/** The week that holds `date`. */
export async function economicWeek(date: string) {
  return wrap(
    await cached({
      source: "finviz.economic",
      key: date,
      ttlMs: (fetchedAt) => {
        const ttl = ttlFor(date)(fetchedAt);
        return ttl > HOUR ? ttl : HOUR / 4;
      },
      schema: releasesSchema,
      load: async () => {
        const { entries } = embedded(
          await page(`economic?dateFrom=${date}`),
          "economic",
          economicBody,
        );
        return {
          releases: entries.map(
            (entry): Release => ({
              id: entry.calendarId,
              event: entry.event,
              category: entry.category,
              date: entry.date,
              allDay: entry.allDay ?? false,
              period: entry.reference,
              actual: entry.actual,
              forecast: entry.forecast ?? entry.teforecast,
              previous: entry.previous,
              importance: entry.importance ?? 1,
              higherIsBetter: direction(entry.isHigherPositive),
            }),
          ),
        };
      },
    }),
  );
}

/** Fifty a page and no second page: a busy day is read in several orders. */
const DIVIDEND_ORDERS = ["-ticker", "-yield", "yield", "-ordinary"];

async function dividendEntries(date: string) {
  const read = async (sort: string) =>
    embedded(
      await page(`dividends?dateFrom=${date}&sort=${sort}`),
      "dividends",
      dividendBody,
    ).entries;
  const first = await read("ticker");
  const items = new Map(first.items.map((item) => [item.ticker, item]));
  if (first.totalItemsCount > first.items.length)
    for (const sort of DIVIDEND_ORDERS)
      for (const item of (await read(sort)).items) items.set(item.ticker, item);
  return { items: [...items.values()], total: first.totalItemsCount };
}

export async function dividendDay(date: string) {
  return wrap(
    await cached({
      source: "finviz.dividends",
      key: date,
      ttlMs: 12 * HOUR,
      schema: dividendsSchema,
      load: async () => {
        const { items, total } = await dividendEntries(date);
        return {
          dividends: items
            .map(
              (entry): Dividend => ({
                symbol: entry.ticker,
                name: entry.company,
                date: entry.exdate.slice(0, 10),
                amount: entry.ordinary,
                special: entry.special,
                yield: entry.yield,
                size: millions(
                  entry.boxoverData?.marketCap ??
                    entry.boxoverData?.aum ??
                    null,
                ),
              }),
            )
            .filter((dividend) => dividend.date === date),
          totals: { [date]: total },
        };
      },
    }),
  );
}
