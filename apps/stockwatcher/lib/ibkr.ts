import type { IbkrBond, IbkrQuote } from "./ibkr-types";
import type { OptionContract } from "./options-types";
import type { IbkrFunction } from "./terminal";

/** The venues IBKR's free feeds carry stand beside a home exchange, or are it. */
type Home = { exchange: string; isVenue?: boolean };
const homes = new Map<string, Home>(
  Object.entries({
    DE: { exchange: "Xetra" },
    AS: { exchange: "Euronext Amsterdam" },
    PA: { exchange: "Euronext Paris" },
    BR: { exchange: "Euronext Brussels" },
    MI: { exchange: "Borsa Italiana" },
    MC: { exchange: "Bolsa de Madrid" },
    L: { exchange: "the London Stock Exchange" },
    SW: { exchange: "SIX Swiss Exchange" },
    CO: { exchange: "Nasdaq Copenhagen" },
    OL: { exchange: "Oslo Børs" },
    ST: { exchange: "Nasdaq Stockholm" },
    HE: { exchange: "Nasdaq Helsinki" },
    KS: { exchange: "the Korea Exchange", isVenue: true },
    AE: { exchange: "the Abu Dhabi Securities Exchange", isVenue: true },
  }),
);
const suffixOf = (ticker: string) =>
  ticker.includes(".") ? ticker.slice(ticker.lastIndexOf(".") + 1) : "";

export const homeExchange = (ticker: string): Home | null =>
  homes.get(suffixOf(ticker)) ?? null;

const venues = new Map([
  ["TGATE", "Tradegate"],
  ["KRX", "Korea Exchange"],
  ["ADX", "Abu Dhabi"],
]);

/** The issuer whose bonds belong to a US ticker; share classes have one. */
export const bondIssuer = (ticker: string) =>
  /^([A-Z]{1,5})(-[A-Z])?$/.exec(ticker)?.[1] ?? null;

export const offersIbkrFunction = (fn: IbkrFunction, ticker: string) =>
  fn === "BOOK" ? homeExchange(ticker) !== null : bondIssuer(ticker) !== null;

export const venueName = (venue: string) =>
  venue.startsWith("CHIX")
    ? "Cboe CXE"
    : venue.startsWith("BATE")
      ? "Cboe BXE"
      : venue.startsWith("AQXE")
        ? "Aquis"
        : (venues.get(venue) ?? venue);

type Prices = Pick<IbkrQuote, "bid" | "ask" | "last">;

/** Someone is quoting it right now; IBKR sends no bid or ask once it closes. */
export const isQuoted = ({ bid, ask }: Prices) => bid != null || ask != null;
export const midOf = ({ bid, ask }: Prices) =>
  bid != null && ask != null ? (bid + ask) / 2 : null;
export const spreadBps = (quote: Prices) => {
  const mid = midOf(quote);
  return mid && quote.bid != null && quote.ask != null
    ? ((quote.ask - quote.bid) / mid) * 10_000
    : null;
};

export type BestSide = { price: number; size: number; venues: string[] };

/** The best price on one side across venues, with the size showing there. */
export function bestSide(
  quotes: IbkrQuote[],
  side: "bid" | "ask",
): BestSide | null {
  const prices = quotes.flatMap((quote) => quote[side] ?? []);
  if (!prices.length) return null;
  const price = side === "bid" ? Math.max(...prices) : Math.min(...prices);
  const at = quotes.filter((quote) => quote[side] === price);
  return {
    price,
    size: at.reduce(
      (total, quote) =>
        total + ((side === "bid" ? quote.bidSize : quote.askSize) ?? 0),
      0,
    ),
    venues: at.flatMap((quote) => quote.venue ?? []),
  };
}

/** Yields by years to maturity as a curve; nothing is guessed past its ends. */
export function yieldCurve(bonds: IbkrBond[]) {
  const points = bonds
    .flatMap((bond) =>
      bond.yield == null ? [] : [{ years: bond.years, yield: bond.yield }],
    )
    .sort((a, b) => a.years - b.years);
  return {
    points,
    at(years: number): number | null {
      const next = points.findIndex((point) => point.years >= years);
      const high = points[next];
      if (!high) return null;
      if (high.years === years) return high.yield;
      const low = points[next - 1];
      if (!low) return null;
      const share = (years - low.years) / (high.years - low.years);
      return low.yield + (high.yield - low.yield) * share;
    },
  };
}

/** Basis points since the previous close; only a live quote has moved. */
export const yieldChange = (bond: IbkrBond) =>
  bond.live && bond.yield != null && bond.previousYield != null
    ? (bond.yield - bond.previousYield) * 100
    : null;

/** A chain's delayed contract with IBKR's live quote in place of its own. */
export function withLiveQuote(
  item: OptionContract,
  quote: IbkrQuote,
): OptionContract {
  const { bid = null, ask = null, last, previousClose } = quote;
  const iv = quote.greeks?.iv;
  const archived =
    item.iv != null && item.ivChange != null ? item.iv - item.ivChange : null;
  return {
    ...item,
    bid,
    ask,
    mid: midOf({ bid, ask }),
    ...(last != null
      ? {
          last,
          change: previousClose ? last - previousClose : null,
          changePercent: previousClose
            ? (last / previousClose - 1) * 100
            : null,
        }
      : {}),
    ...(iv != null
      ? {
          iv,
          ivSource: null,
          ivChange: archived == null ? null : iv - archived,
        }
      : {}),
  };
}
