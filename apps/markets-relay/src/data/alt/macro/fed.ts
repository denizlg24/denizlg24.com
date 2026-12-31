import { z } from "zod";
import { fredSeries } from "../../fred";
import { yahooJson } from "../../yahoo/http";
import { cached } from "../cache";
import { altJson, altText } from "../http";
import { type AltResult, AltUnavailable } from "../types";

const HOUR = 3_600_000;
const STEP = 0.25;
const MEETINGS = 8;
const monthNames =
  "January February March April May June July August September October November December".split(
    " ",
  );

/** Decision days (the last day of each scheduled meeting) from the Fed's calendar page. */
export function decisionDays(html: string): string[] {
  const parts = html.split(/(\d{4}) FOMC Meetings/);
  const days: string[] = [];
  for (let i = 1; i < parts.length; i += 2)
    for (const match of (parts[i + 1] ?? "").matchAll(
      /fomc-meeting__month[^>]*>\s*(?:<strong>)?([^<]+)[\s\S]*?fomc-meeting__date[^>]*>([^<]+)/g,
    )) {
      const span = match[2]?.trim().match(/^(\d+)-(\d+)\*?$/);
      if (!span) continue;
      const name = match[1]?.trim().split("/").at(-1)?.slice(0, 3) ?? "";
      const month = monthNames.findIndex((item) => item.startsWith(name));
      if (month < 0) continue;
      days.push(
        `${parts[i]}-${String(month + 1).padStart(2, "0")}-${(span[2] ?? "").padStart(2, "0")}`,
      );
    }
  return [...new Set(days)].sort();
}

const monthOf = (date: string) => date.slice(0, 7);
const addMonths = (month: string, count: number) => {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 7);
};
const daysIn = (month: string) =>
  new Date(Date.parse(`${addMonths(month, 1)}-01`) - 86_400_000).getUTCDate();

export const contractFor = (month: string) =>
  `ZQ${"FGHJKMNQUVXZ"[Number(month.slice(5)) - 1]}${month.slice(2, 4)}.CBT`;

export type PathStep = { date: string; before: number; after: number };

/**
 * The effective rate around each meeting, from each month's average rate
 * (100 minus its contract). A month without a meeting trades at one rate all
 * month, so it pins the rate either side of it; otherwise the month's average
 * is split at the decision, which takes effect the next day. A meeting whose
 * months have no price is left out, and the path resumes at the next clean month.
 */
export function impliedPath(
  rateNow: number,
  averages: Map<string, number>,
  meetings: string[],
): PathStep[] {
  const busy = new Set(meetings.map(monthOf));
  const path: PathStep[] = [];
  let before: number | null = rateNow;
  for (const [i, date] of meetings.entries()) {
    const month = monthOf(date);
    const previous = addMonths(month, -1);
    const next = addMonths(month, 1);
    if (i > 0 && !busy.has(previous)) before = averages.get(previous) ?? before;
    const clean = busy.has(next) ? undefined : averages.get(next);
    const average = averages.get(month);
    const days = daysIn(month);
    const held = Number(date.slice(8));
    const after: number | null =
      clean ??
      (average === undefined || before === null || held >= days
        ? null
        : (average * days - before * held) / (days - held));
    if (after !== null)
      path.push({ date, before: before ?? average ?? after, after });
    before = after;
  }
  return path;
}

export type Outcome = { steps: number; probability: number };

/**
 * Chances of ending each meeting so many quarter points from today's target.
 * A move between two quarter points is a bet between them, and each meeting
 * builds on the outcomes of the one before.
 */
export function outcomes(path: PathStep[]): Outcome[][] {
  let current = new Map([[0, 1]]);
  return path.map(({ before, after }) => {
    const moves = (after - before) / STEP;
    const low = Math.floor(moves + 1e-9);
    const share = Math.max(0, moves - low);
    const next = new Map<number, number>();
    for (const [steps, chance] of current)
      for (const [move, part] of [
        [low, 1 - share],
        [low + 1, share],
      ] as const)
        if (chance * part > 0)
          next.set(steps + move, (next.get(steps + move) ?? 0) + chance * part);
    current = next;
    return [...next]
      .filter(([, probability]) => probability >= 0.001)
      .map(([steps, probability]) => ({ steps, probability }))
      .sort((a, b) => a.steps - b.steps);
  });
}

const chart = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          timestamp: z.array(z.number()),
          indicators: z.object({
            quote: z
              .array(z.object({ close: z.array(z.number().nullable()) }))
              .min(1),
          }),
        }),
      )
      .min(1),
  }),
});
const chicago = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Chicago",
});

export function averagesByDay(body: unknown): [string, number][] {
  const result = chart.parse(body).chart.result[0];
  const closes = result?.indicators.quote[0]?.close ?? [];
  const days = new Map<string, number>();
  result?.timestamp.forEach((time, i) => {
    const close = closes[i];
    if (close != null && close > 0)
      days.set(
        chicago.format(time * 1000),
        Math.round((100 - close) * 1e4) / 1e4,
      );
  });
  return [...days];
}

const kalshi = z.object({
  events: z.array(
    z.object({
      strike_date: z.string().nullish(),
      markets: z.array(
        z.object({
          yes_sub_title: z.string(),
          yes_bid_dollars: z.string().nullish(),
          yes_ask_dollars: z.string().nullish(),
          volume_fp: z.string().nullish(),
        }),
      ),
    }),
  ),
});

/** Kalshi's bid-ask midpoints for one decision, scaled to add up to one. */
export function kalshiOdds(body: unknown) {
  return kalshi.parse(body).events.flatMap((event) => {
    const odds = { cut: 0, hold: 0, hike: 0 };
    let volume = 0;
    for (const market of event.markets) {
      const mid =
        (Number(market.yes_bid_dollars ?? 0) +
          Number(market.yes_ask_dollars ?? 0)) /
        2;
      const side = /^cut/i.test(market.yes_sub_title)
        ? "cut"
        : /^hike/i.test(market.yes_sub_title)
          ? "hike"
          : "hold";
      odds[side] += mid;
      volume += Number(market.volume_fp ?? 0);
    }
    const total = odds.cut + odds.hold + odds.hike;
    return event.strike_date && total > 0
      ? [
          {
            date: event.strike_date.slice(0, 10),
            cut: odds.cut / total,
            hold: odds.hold / total,
            hike: odds.hike / total,
            volume,
          },
        ]
      : [];
  });
}

const pathSchema = z.object({
  effective: z.number(),
  target: z.object({ low: z.number(), high: z.number() }),
  meetings: z.array(
    z.object({
      date: z.string(),
      rate: z.number(),
      outcomes: z.array(
        z.object({ steps: z.number(), probability: z.number() }),
      ),
    }),
  ),
  /** The implied rate after each of `meetings`, as priced on each day. */
  history: z.array(
    z.object({ date: z.string(), rates: z.array(z.number().nullable()) }),
  ),
  kalshi: z.array(
    z.object({
      date: z.string(),
      cut: z.number(),
      hold: z.number(),
      hike: z.number(),
      volume: z.number(),
    }),
  ),
});
export type FedPath = z.infer<typeof pathSchema>;

const calendar = () =>
  cached({
    source: "fed.calendar",
    key: "meetings",
    ttlMs: 24 * HOUR,
    schema: z.array(z.string()).min(8),
    load: async () =>
      decisionDays(
        await altText(
          "Federal Reserve",
          "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
        ),
      ),
  });

async function build(): Promise<FedPath> {
  const [{ value: days }, effective, upper, lower] = await Promise.all([
    calendar(),
    fredSeries("DFF"),
    fredSeries("DFEDTARU"),
    fredSeries("DFEDTARL"),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = days.filter((day) => day > today).slice(0, MEETINGS);
  const last = upcoming.at(-1);
  const rate = effective.observations.at(-1);
  const high = upper.observations.at(-1);
  const low = lower.observations.at(-1);
  if (!last || !rate || !high || !low)
    throw new AltUnavailable("The Fed's rate or calendar is unavailable.");
  const past = days.filter((day) => day <= today).slice(-5);
  const from = monthOf(past[0] ?? today);
  const months: string[] = [];
  for (
    let month = from;
    month <= addMonths(monthOf(last), 1);
    month = addMonths(month, 1)
  )
    months.push(month);
  const contracts = await Promise.all(
    months.map(async (month) => ({
      month,
      days: await yahooJson(
        `/v8/finance/chart/${encodeURIComponent(contractFor(month))}`,
        { range: "6mo", interval: "1d" },
      )
        .then(averagesByDay)
        .catch((): [string, number][] => []),
    })),
  );
  const byDay = new Map<string, Map<string, number>>();
  for (const contract of contracts)
    for (const [day, average] of contract.days) {
      const prices = byDay.get(day) ?? new Map<string, number>();
      prices.set(contract.month, average);
      byDay.set(day, prices);
    }
  const rates = effective.observations.slice(-400);
  const history = [...byDay.keys()].sort().flatMap((day) => {
    const then = rates.filter((row) => row.date <= day).at(-1)?.value;
    if (then === undefined) return [];
    const path = impliedPath(
      then,
      byDay.get(day) ?? new Map(),
      days.filter((date) => date > day && date <= last),
    );
    const after = new Map(path.map((step) => [step.date, step.after]));
    return after.size
      ? [{ date: day, rates: upcoming.map((date) => after.get(date) ?? null) }]
      : [];
  });
  const latest = [...byDay.keys()].sort().at(-1);
  const priced = latest
    ? impliedPath(rate.value, byDay.get(latest) ?? new Map(), upcoming)
    : [];
  // Odds build on the meeting before, so they end at the first one without a price.
  const gap = priced.findIndex((step, i) => step.date !== upcoming[i]);
  const path = gap < 0 ? priced : priced.slice(0, gap);
  if (!path.length)
    throw new AltUnavailable("Fed funds futures have no prices right now.");
  const spread = outcomes(path);
  return {
    effective: rate.value,
    target: { low: low.value, high: high.value },
    meetings: path.map((step, i) => ({
      date: step.date,
      rate: step.after,
      outcomes: spread[i] ?? [],
    })),
    history: history.map((row) => ({
      ...row,
      rates: row.rates.slice(0, path.length),
    })),
    kalshi: await altJson(
      "Kalshi",
      "https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXFEDDECISION&status=open&with_nested_markets=true&limit=20",
    )
      .then(kalshiOdds)
      .then((rows) =>
        rows
          .filter((row) => row.date > today)
          .sort((a, b) => a.date.localeCompare(b.date)),
      )
      .catch(() => []),
  };
}

export async function fedPath(): Promise<AltResult<FedPath>> {
  const { value, fetchedAt, stale } = await cached({
    source: "fed.path",
    key: "us",
    ttlMs: 20 * 60_000,
    versions: false,
    schema: pathSchema,
    load: build,
  });
  return {
    data: value,
    source: "CBOT fed funds futures via Yahoo Finance",
    asOf: value.history.at(-1)?.date ?? null,
    fetchedAt,
    stale,
  };
}
