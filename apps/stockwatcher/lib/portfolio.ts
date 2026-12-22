import { unitFactor } from "./fx-rates";
import type { Quote, Trade } from "./models";

export type Fill = Pick<Trade, "date" | "side" | "quantity" | "price" | "fees">;

export type Position = {
  symbol: string;
  currency: string;
  /** Negative for a short. */
  quantity: number;
  /** Signed like `quantity`: a short's proceeds net of fees, negated. */
  cost: number;
  realized: number;
  /** Every trade that built the position, oldest first. */
  fills: Fill[];
};

const quantityEpsilon = 1e-8;

/** Adds one trade to a position, refusing a trade that would cross zero. */
function applyTrade(position: Position, trade: Trade) {
  const { side, quantity, price, fees, symbol, currency, date } = trade;
  if (side === "buy") {
    if (position.quantity < -quantityEpsilon)
      throw new Error(
        `${symbol} is short in ${currency} on ${date}; record a cover to buy it back.`,
      );
    position.quantity += quantity;
    position.cost += quantity * price + fees;
    return;
  }
  if (side === "short") {
    if (position.quantity > quantityEpsilon)
      throw new Error(
        `${symbol} is held long in ${currency} on ${date}; sell it before going short.`,
      );
    position.quantity -= quantity;
    position.cost -= quantity * price - fees;
    return;
  }
  const direction = side === "sell" ? 1 : -1;
  const open = position.quantity * direction;
  if (quantity - open > quantityEpsilon || open <= 0)
    throw new Error(
      side === "sell"
        ? `${symbol} has too few shares in ${currency} for the sale on ${date}.`
        : open <= 0
          ? `${symbol} has no short position in ${currency} to cover on ${date}.`
          : `${symbol} has too few shares short in ${currency} for the cover on ${date}.`,
    );
  const closedCost = position.cost * Math.min(1, quantity / open);
  position.cost -= closedCost;
  position.realized += direction * quantity * price - fees - closedCost;
  position.quantity -= direction * quantity;
  if (Math.abs(position.quantity) <= quantityEpsilon) {
    position.quantity = 0;
    position.cost = 0;
  }
}

export type PositionSide = "long" | "short";

/** The leg a trade belongs to: short and cover build and unwind shorts. */
export const tradeLeg = (side: Trade["side"]): PositionSide =>
  side === "short" || side === "cover" ? "short" : "long";

/** A closed position keeps the leg of its last trade. */
export function positionSide(
  position: Pick<Position, "quantity" | "fills">,
): PositionSide {
  if (position.quantity > quantityEpsilon) return "long";
  if (position.quantity < -quantityEpsilon) return "short";
  const last = position.fills.at(-1);
  return last ? tradeLeg(last.side) : "long";
}

export const positionId = (position: Position) =>
  `${position.symbol}:${position.currency}:${positionSide(position)}`;

export function positionsFor(trades: Trade[]) {
  const positions = new Map<string, Position>();
  const ordered = trades.toSorted((a, b) => a.date.localeCompare(b.date));
  for (const trade of ordered) {
    const key = `${trade.symbol}:${trade.currency}`;
    const position = positions.get(key) ?? {
      symbol: trade.symbol,
      currency: trade.currency,
      quantity: 0,
      cost: 0,
      realized: 0,
      fills: [],
    };
    applyTrade(position, trade);
    position.fills.push({
      date: trade.date,
      side: trade.side,
      quantity: trade.quantity,
      price: trade.price,
      fees: trade.fees,
    });
    positions.set(key, position);
  }
  return [...positions.values()];
}

/**
 * Every book's positions, one per listing and leg: a long in one book and a
 * short in another are never netted.
 */
export function bookPositions(books: { id: string }[], trades: Trade[]) {
  const merged = new Map<string, Position>();
  for (const book of books)
    for (const position of positionsFor(
      trades.filter((trade) => trade.bookId === book.id),
    )) {
      const key = positionId(position);
      const current = merged.get(key);
      merged.set(key, current ? mergePositions(current, position) : position);
    }
  return [...merged.values()];
}

export type Exposure = {
  long: number;
  /** A positive amount. */
  short: number;
  gross: number;
  net: number;
};

export function exposureOf(values: number[]): Exposure {
  let long = 0;
  let short = 0;
  for (const value of values)
    if (value > 0) long += value;
    else short -= value;
  return { long, short, gross: long + short, net: long - short };
}

/** Two books' holdings of one listing and leg as a single position. */
export function mergePositions(a: Position, b: Position): Position {
  return {
    ...a,
    quantity: a.quantity + b.quantity,
    cost: a.cost + b.cost,
    realized: a.realized + b.realized,
    fills: [...a.fills, ...b.fills].toSorted((x, y) =>
      x.date.localeCompare(y.date),
    ),
  };
}

export function checkTrades(trades: Trade[], books: { id: string }[]) {
  const byBook = new Map(books.map((book) => [book.id, [] as Trade[]]));
  for (const trade of trades) {
    const book = byBook.get(trade.bookId);
    if (!book)
      throw new Error("Choose a valid portfolio for each transaction.");
    book.push(trade);
  }
  for (const book of byBook.values()) positionsFor(book);
}

/**
 * The exchange-local date of the session a quote belongs to. Quotes without
 * one (MOEX, cached payloads from before it existed) fall back to UTC, which
 * agrees with the local date everywhere but the first hours of Asia-Pacific.
 */
export const sessionOf = (quote: Pick<Quote, "time" | "session">) =>
  quote.session ?? new Date(quote.time * 1000).toISOString().slice(0, 10);

const roundTheClock = 20 * 3600;
const tradesAllDay = (quote: Pick<Quote, "market">) =>
  quote.market != null &&
  quote.market.close - quote.market.open >= roundTheClock;

/**
 * The book's trading day: the latest session any of its exchanges has
 * opened. It starts at the first open and holds through the last close, until
 * the next first open. Markets that trade around the clock (crypto) do not
 * move it.
 */
export function bookDay(
  quotes: Iterable<Pick<Quote, "time" | "session" | "market"> | undefined>,
) {
  let day: string | undefined;
  for (const quote of quotes) {
    if (!quote || tradesAllDay(quote)) continue;
    const session = sessionOf(quote);
    if (!day || session > day) day = session;
  }
  return day;
}

/**
 * Where a position's day starts on the book's day. A listing whose last
 * session came before it has not opened yet today, so its day starts at its
 * current price: it contributes nothing until its own exchange trades.
 */
export function daySession(
  quote: Pick<Quote, "time" | "session" | "market">,
  day?: string,
): { session: string; stale: boolean } {
  const session = sessionOf(quote);
  return day && session < day && !tradesAllDay(quote)
    ? { session: day, stale: true }
    : { session, stale: false };
}

/** The parts of a position's session P&L, in the position's currency. */
export type DayMove = {
  /** Shares held at the previous close, negative when short. */
  heldBefore: number;
  /** Those shares at the previous close. */
  previousValue: number;
  /** Bought or covered this session, fees included. */
  bought: number;
  /** Sale and short proceeds this session, net of fees. */
  sold: number;
  /** New capital at work: purchases plus short sales, not covers. */
  opened: number;
};

/**
 * Splits a position at the quote's session: fills dated on or after it are
 * the session's own trades, everything earlier was held at the previous close.
 * Fills carry dates, not times, so a fill dated after the quote's session (a
 * trade logged on a weekend) counts as part of it.
 */
export function dayMove(
  position: Pick<Position, "quantity" | "fills">,
  session: string,
  previous: number | null,
): DayMove | null {
  let bought = 0;
  let sold = 0;
  let opened = 0;
  let traded = 0;
  for (const fill of position.fills) {
    if (fill.date < session) continue;
    if (fill.side === "buy" || fill.side === "cover") {
      const cost = fill.quantity * fill.price + fill.fees;
      bought += cost;
      if (fill.side === "buy") opened += cost;
      traded += fill.quantity;
    } else {
      const proceeds = fill.quantity * fill.price - fill.fees;
      sold += proceeds;
      if (fill.side === "short") opened += Math.abs(proceeds);
      traded -= fill.quantity;
    }
  }
  const held = position.quantity - traded;
  const heldBefore = Math.abs(held) > quantityEpsilon ? held : 0;
  if (heldBefore !== 0 && previous == null) return null;
  return {
    heldBefore,
    previousValue: heldBefore * (previous ?? 0),
    bought,
    sold,
    opened,
  };
}

/** Session P&L of a move at `price`: end value less start value and net money put in. */
export const dayPnl = (move: DayMove, quantity: number, price: number) =>
  quantity * price - move.previousValue - move.bought + move.sold;

/**
 * Values a position at a quote. A quote in another unit of the same currency
 * (a London price in pence for a position kept in pounds) is converted; a
 * quote in a different currency leaves the position unpriced, never valued at
 * parity.
 *
 * The day change is the session's P&L, not the quote's change times today's
 * shares: shares traded this session count from or to their fill price, and a
 * position closed this session still carries its P&L. `dayBase` is the gross
 * capital at work in the session (the previous close's value, long or short,
 * plus today's purchases and short sales), the denominator of the day's return.
 * Pass the book's `day` (`bookDay` over its quotes) so a listing whose
 * exchange has not opened yet today reads zero instead of yesterday's move.
 */
export function valuePosition(position: Position, quote?: Quote, day?: string) {
  const factor = quote ? unitFactor(quote.currency, position.currency) : null;
  const price = quote && factor != null ? quote.price * factor : null;
  const marketValue =
    position.quantity === 0
      ? 0
      : price == null
        ? null
        : position.quantity * price;
  const start = quote ? daySession(quote, day) : null;
  const previous = start?.stale
    ? price
    : quote?.previous != null && factor != null
      ? quote.previous * factor
      : null;
  const move =
    start && price != null ? dayMove(position, start.session, previous) : null;
  const dayChange =
    move && price != null ? dayPnl(move, position.quantity, price) : null;
  const grossPreviousValue = move ? Math.abs(move.previousValue) : null;
  const dayBase = move ? Math.abs(move.previousValue) + move.opened : null;
  return {
    price,
    marketValue,
    unrealized: marketValue == null ? null : marketValue - position.cost,
    dayChange,
    dayBase,
    previousValue: move?.previousValue ?? null,
    grossPreviousValue,
    netFlow: move ? move.bought - move.sold : null,
    dayPercent:
      dayChange != null && dayBase ? (dayChange / dayBase) * 100 : null,
  };
}

/** True when the position traded during its session of the book's day, or is open. */
export const activeToday = (position: Position, quote?: Quote, day?: string) =>
  position.quantity !== 0 ||
  (quote != null &&
    position.fills.some((fill) => fill.date >= daySession(quote, day).session));

/** Symbols whose quotes a day's P&L needs: open positions plus any closed since `since`. */
export const quotedSymbols = (positions: Position[], since: string) => [
  ...new Set(
    positions
      .filter(
        (position) =>
          position.quantity !== 0 ||
          position.fills.some((fill) => fill.date >= since),
      )
      .map((position) => position.symbol),
  ),
];

/** A week back: covers the quote session of any market that traded since. */
export const recentCutoff = (now = Date.now()) =>
  new Date(now - 7 * 86_400_000).toISOString().slice(0, 10);
