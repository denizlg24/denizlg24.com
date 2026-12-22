import type { WatchPosition, Workspace } from "./models";

/** Performance of the paper positions tracked on a watchlist. Pure and safe for client code. */

type List = Workspace["watchlists"][number];

export type DailyClose = { time: number; close: number };

export type WatchPrice = {
  price: number;
  previous: number | null;
  /** Exchange-local date of the session `price` belongs to. */
  session: string;
  /** Daily closes, oldest first, for the 1W and 1M moves. */
  closes?: DailyClose[];
};

export const watchWindows = ["since", "day", "week", "month"] as const;
export type WatchWindow = (typeof watchWindows)[number];

export type WatchLeg = {
  /** Symbols on this leg, priced or not. */
  count: number;
} & Record<WatchWindow, number | null>;

export type WatchSummary = Record<"all" | "long" | "short", WatchLeg>;

const dateOf = (time: number) =>
  new Date(time * 1000).toISOString().slice(0, 10);

/** The last close on or before `date`. */
export function closeOn(closes: DailyClose[], date: string) {
  let found: number | null = null;
  for (const bar of closes) {
    if (dateOf(bar.time) > date) break;
    found = bar.close;
  }
  return found;
}

/** Percent gained from `from` to `to` by a position on `side`; a short gains as the price falls. */
const move = (side: WatchPosition["side"], from: number, to: number) =>
  (side === "short" ? -1 : 1) * (to / from - 1) * 100;

export const sinceEntry = (
  position: WatchPosition,
  price: number | null | undefined,
) => (price == null ? null : move(position.side, position.price, price));

function startOfWindow(session: string, window: "week" | "month") {
  const date = new Date(`${session}T00:00:00Z`);
  if (window === "week") date.setUTCDate(date.getUTCDate() - 7);
  else {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - 1);
    const last = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate();
    date.setUTCDate(Math.min(day, last));
  }
  return date.toISOString().slice(0, 10);
}

/**
 * A position's move over a window. A position entered inside the window is
 * measured from its entry price, never from before it existed.
 */
export function windowReturn(
  position: WatchPosition,
  quote: WatchPrice | undefined,
  window: WatchWindow,
) {
  if (!quote) return null;
  if (window === "since") return sinceEntry(position, quote.price);
  const start =
    window === "day" ? quote.session : startOfWindow(quote.session, window);
  const from =
    position.since >= start
      ? position.price
      : window === "day"
        ? quote.previous
        : closeOn(quote.closes ?? [], start);
  return from ? move(position.side, from, quote.price) : null;
}

const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;

/** Equal-weighted performance of a list's positions, overall and by leg. */
export function watchPerformance(
  list: Pick<List, "symbols" | "positions">,
  prices: Map<string, WatchPrice>,
): WatchSummary {
  const tracked = list.symbols.flatMap((symbol) => {
    const position = list.positions?.[symbol];
    return position ? [{ position, quote: prices.get(symbol) }] : [];
  });
  const leg = (side?: WatchPosition["side"]): WatchLeg => {
    const rows = side
      ? tracked.filter((row) => row.position.side === side)
      : tracked;
    const over = (window: WatchWindow) =>
      mean(
        rows.flatMap((row) => {
          const value = windowReturn(row.position, row.quote, window);
          return value == null ? [] : [value];
        }),
      );
    return {
      count: rows.length,
      since: over("since"),
      day: over("day"),
      week: over("week"),
      month: over("month"),
    };
  };
  return { all: leg(), long: leg("long"), short: leg("short") };
}

/** Drops the positions of symbols no longer on the list. */
export function pruneWatchPositions<
  T extends Pick<List, "symbols" | "positions">,
>(list: T): T {
  if (!list.positions) return list;
  const kept = new Set(list.symbols);
  return {
    ...list,
    positions: Object.fromEntries(
      Object.entries(list.positions).filter(([symbol]) => kept.has(symbol)),
    ),
  };
}

/** Sets a symbol's paper position, or clears it with null. */
export function setWatchPosition<T extends Pick<List, "symbols" | "positions">>(
  list: T,
  symbol: string,
  position: WatchPosition | null,
): T {
  const { [symbol]: _previous, ...others } = list.positions ?? {};
  return {
    ...list,
    positions: position ? { ...others, [symbol]: position } : others,
  };
}
