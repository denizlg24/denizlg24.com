import { type FxRate, unitFactor } from "./fx-rates";
import type { ChartPoint, Quote } from "./models";
import {
  bookDay,
  type DayMove,
  dayMove,
  daySession,
  type Position,
} from "./portfolio";

export type IntradayPoint = {
  time: number;
  /** Session P&L in the base currency. */
  pnl: number;
  /** `pnl` over the session's capital at work. */
  percent: number | null;
  /** Benchmark move since its previous close, percent. */
  bench: number | null;
};

export type IntradayCurve = {
  base: string;
  points: IntradayPoint[];
  dayChange: number;
  dayBase: number;
  /** Symbols left out, with why. */
  missing: { symbol: string; reason: string }[];
  sessions: string[];
};

type Leg = {
  quantity: number;
  move: DayMove;
  factor: number;
  rate: number;
  previousRate: number;
  bars: ChartPoint[];
  quote: Quote;
  /** Its exchange has not opened on the book's day: it sits at its last price. */
  stale: boolean;
};

const maxPoints = 390;

/** The last close at or before `time`, or null before the first bar. */
function closeAt(bars: ChartPoint[], time: number) {
  let low = 0;
  let high = bars.length - 1;
  let found: number | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (bars[mid].time <= time) {
      found = bars[mid].close;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** Thins a sorted timeline evenly, keeping the first and last instant. */
function thin(times: number[]) {
  if (times.length <= maxPoints) return times;
  const step = (times.length - 1) / (maxPoints - 1);
  return Array.from(
    { length: maxPoints },
    (_, i) => times[Math.round(i * step)],
  );
}

/**
 * Rebuilds the book's session P&L through the day from each listing's
 * intraday bars. Fills carry dates, not times, so a session's own trades are
 * in from the first bar at their fill price; the last point uses each quote's
 * live price and so equals the headline day change. Before a listing's first
 * bar (a later-opening exchange) it sits at its previous close, and a listing
 * whose exchange has not opened on the book's day sits at its last price, so
 * the curve starts at zero at the book's first open.
 */
export function intradayCurve(input: {
  positions: Position[];
  series: Map<string, { quote: Quote | null; points: ChartPoint[] }>;
  rates: Map<string, FxRate>;
  base: string;
  benchmark?: { quote: Quote | null; points: ChartPoint[] } | null;
}): IntradayCurve {
  const missing: IntradayCurve["missing"] = [];
  const legs: Leg[] = [];
  const sessions = new Set<string>();
  const day = bookDay(
    input.positions.map(
      (position) => input.series.get(position.symbol)?.quote ?? undefined,
    ),
  );
  for (const position of input.positions) {
    const found = input.series.get(position.symbol);
    const quote = found?.quote;
    if (!quote) {
      missing.push({ symbol: position.symbol, reason: "no intraday quote" });
      continue;
    }
    const factor = unitFactor(quote.currency, position.currency);
    if (factor == null) {
      missing.push({
        symbol: position.symbol,
        reason: `quoted in ${quote.currency}, held in ${position.currency}`,
      });
      continue;
    }
    const fx = input.rates.get(position.currency);
    if (!fx) {
      missing.push({
        symbol: position.symbol,
        reason: `no ${position.currency}/${input.base} rate`,
      });
      continue;
    }
    const { session, stale } = daySession(quote, day);
    const move = dayMove(
      position,
      session,
      stale
        ? quote.price * factor
        : quote.previous == null
          ? null
          : quote.previous * factor,
    );
    if (!move) {
      missing.push({ symbol: position.symbol, reason: "no previous close" });
      continue;
    }
    if (!move.heldBefore && !move.bought && !move.sold) continue;
    sessions.add(session);
    legs.push({
      quantity: position.quantity,
      move,
      factor,
      rate: fx.rate,
      previousRate: fx.previousRate ?? fx.rate,
      bars: stale
        ? []
        : (found?.points ?? []).toSorted((a, b) => a.time - b.time),
      quote,
      stale,
    });
  }
  const dayBase = legs.reduce(
    (sum, leg) =>
      sum +
      Math.abs(leg.move.previousValue) * leg.previousRate +
      leg.move.opened * leg.rate,
    0,
  );
  const bench = input.benchmark?.quote?.previous
    ? {
        previous: input.benchmark.quote.previous,
        quote: input.benchmark.quote,
        bars: input.benchmark.points.toSorted((a, b) => a.time - b.time),
      }
    : null;
  const stamps = new Set<number>();
  for (const leg of legs) {
    for (const bar of leg.bars) stamps.add(bar.time);
    if (!leg.stale) stamps.add(leg.quote.time);
  }
  const times = thin([...stamps].sort((a, b) => a - b));
  const last = times.at(-1);
  const priceAt = (leg: Leg, time: number) => {
    if (leg.stale || time >= leg.quote.time)
      return leg.quote.price * leg.factor;
    const close = closeAt(leg.bars, time);
    if (close != null) return close * leg.factor;
    const previous = leg.quote.previous;
    if (previous != null) return previous * leg.factor;
    return (leg.bars[0]?.close ?? leg.quote.price) * leg.factor;
  };
  const benchAt = (time: number) => {
    if (!bench) return null;
    const price =
      time >= bench.quote.time
        ? bench.quote.price
        : (closeAt(bench.bars, time) ?? bench.previous);
    return (price / bench.previous - 1) * 100;
  };
  const points = times.map((time) => {
    const pnl = legs.reduce(
      (sum, leg) =>
        sum +
        leg.quantity * priceAt(leg, time) * leg.rate -
        leg.move.previousValue * leg.previousRate -
        (leg.move.bought - leg.move.sold) * leg.rate,
      0,
    );
    return {
      time,
      pnl,
      percent: dayBase ? (pnl / dayBase) * 100 : null,
      bench: benchAt(time),
    };
  });
  return {
    base: input.base,
    points,
    dayChange: last == null ? 0 : (points.at(-1)?.pnl ?? 0),
    dayBase,
    missing,
    sessions: [...sessions].sort(),
  };
}
