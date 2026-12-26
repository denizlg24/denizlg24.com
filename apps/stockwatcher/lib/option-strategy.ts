import { blackScholes, CONTRACT_MULTIPLIER, greeks } from "./greeks";
import {
  type MarketInputs,
  probabilityAbove,
  yearsToExpiry,
} from "./options-analytics";
import type { OptionContract } from "./options-types";

/** Multi-leg option positions: value, payoff, breakevens, greeks. Pure and client-safe. */

export type OptionLeg = {
  kind: "call" | "put";
  /** Contracts; negative when sold. */
  quantity: number;
  strike: number;
  expiry: string;
  /** Per share, as paid or received. */
  price: number;
  /** Fraction; null values the leg at intrinsic value only. */
  iv: number | null;
};
/** Shares, in lots of 100. */
export type StockLeg = { kind: "stock"; quantity: number; price: number };
export type Leg = OptionLeg | StockLeg;

/** What the position cost to open; negative when it paid a credit. */
export const costOf = (legs: readonly Leg[]) =>
  legs.reduce(
    (sum, leg) => sum + leg.quantity * leg.price * CONTRACT_MULTIPLIER,
    0,
  );

const intrinsic = (leg: OptionLeg, price: number) =>
  Math.max(0, leg.kind === "call" ? price - leg.strike : leg.strike - price);

const settlesAt = (expiry: string) => Date.parse(`${expiry}T21:00:00Z`);

/** The first expiry among the legs: past it the position is a different one. */
export const horizonOf = (legs: readonly Leg[]) =>
  legs.reduce<string | null>(
    (first, leg) =>
      leg.kind !== "stock" && (first === null || leg.expiry < first)
        ? leg.expiry
        : first,
    null,
  );

/** What the legs would be worth with the underlying at `price` at time `when` (ms). */
export function valueAt(
  legs: readonly Leg[],
  price: number,
  when: number,
  { rate, dividendYield }: Pick<MarketInputs, "rate" | "dividendYield">,
  ivShift = 0,
) {
  return legs.reduce((sum, leg) => {
    if (leg.kind === "stock")
      return sum + leg.quantity * CONTRACT_MULTIPLIER * price;
    const worth =
      when >= settlesAt(leg.expiry) || leg.iv == null || price <= 0
        ? intrinsic(leg, price)
        : blackScholes(
            leg.kind,
            price,
            leg.strike,
            Math.max(0.01, leg.iv + ivShift),
            yearsToExpiry(leg.expiry, when),
            rate,
            dividendYield,
          );
    return sum + leg.quantity * CONTRACT_MULTIPLIER * worth;
  }, 0);
}

export const profitAt = (...args: Parameters<typeof valueAt>) =>
  valueAt(...args) - costOf(args[0]);

export type StrategySummary = {
  cost: number;
  horizon: string | null;
  /** Null when unlimited. */
  maxProfit: number | null;
  /** Zero or negative; null when unlimited. */
  maxLoss: number | null;
  breakevens: number[];
  /** Lognormal chance of any profit at the horizon; null without a volatility. */
  probabilityOfProfit: number | null;
  greeks: { delta: number; gamma: number; theta: number; vega: number };
};

const CENT = 0.005;

/**
 * The position at its first expiry. Legs that all expire together make a
 * payoff of straight lines between strikes, so the answers are exact; with a
 * later leg they are read off a fine grid.
 */
export function summarise(
  legs: readonly Leg[],
  inputs: MarketInputs,
  /** Volatility for the odds; the legs' average when left out. */
  oddsIv?: number | null,
): StrategySummary {
  const { spot, at, rate, dividendYield } = inputs;
  const horizon = horizonOf(legs);
  const options = legs.filter((leg) => leg.kind !== "stock");
  const when = horizon ? settlesAt(horizon) : at;
  const curved = options.some((leg) => leg.expiry !== horizon);
  const strikes = [...new Set(options.map((leg) => leg.strike))];
  const ceiling = Math.max(spot, ...strikes) * 3;
  const knots = [
    ...new Set([
      0,
      spot,
      ...strikes,
      ceiling,
      ...(curved
        ? Array.from({ length: 600 }, (_, index) => (ceiling * index) / 600)
        : []),
    ]),
  ].sort((a, b) => a - b);
  const line = knots.map((price) => ({
    price,
    profit: profitAt(legs, price, when, inputs),
  }));
  // Past every strike only calls and shares still move.
  const slope = legs.reduce(
    (sum, leg) => sum + (leg.kind === "put" ? 0 : leg.quantity),
    0,
  );

  const breakevens: number[] = [];
  const winning: [number, number][] = [];
  const push = (from: number, to: number) => {
    const last = winning.at(-1);
    if (last && last[1] === from) last[1] = to;
    else winning.push([from, to]);
  };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const up = a.profit > CENT;
    const down = b.profit > CENT;
    if (up === down) {
      if (up) push(a.price, b.price);
      continue;
    }
    const cross =
      a.profit === b.profit
        ? a.price
        : a.price + ((b.price - a.price) * -a.profit) / (b.profit - a.profit);
    breakevens.push(cross);
    if (up) push(a.price, cross);
    else push(cross, b.price);
  }
  const profits = line.map((point) => point.profit);
  const end = line[line.length - 1];
  if (slope > 0 && end.profit <= CENT) {
    const cross = end.price - end.profit / (slope * CONTRACT_MULTIPLIER);
    breakevens.push(cross);
    winning.push([cross, Number.POSITIVE_INFINITY]);
  } else if (slope < 0 && end.profit > CENT)
    breakevens.push(end.price - end.profit / (slope * CONTRACT_MULTIPLIER));
  else if (end.profit > CENT) {
    const last = winning.at(-1);
    if (last) last[1] = Number.POSITIVE_INFINITY;
  }

  const vols = options.flatMap((leg) => (leg.iv == null ? [] : [leg.iv]));
  const iv =
    oddsIv ??
    (vols.length ? vols.reduce((sum, v) => sum + v, 0) / vols.length : null);
  const T = horizon ? yearsToExpiry(horizon, at) : null;
  const above = (price: number) =>
    !Number.isFinite(price)
      ? 0
      : iv == null || T == null
        ? Number.NaN
        : probabilityAbove(price, iv, T, inputs);
  const net = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const leg of legs) {
    const size = leg.quantity * CONTRACT_MULTIPLIER;
    if (leg.kind === "stock") {
      net.delta += size;
      continue;
    }
    const greek = greeks(
      leg.kind,
      spot,
      leg.strike,
      leg.iv,
      yearsToExpiry(leg.expiry, at),
      rate,
      dividendYield,
    );
    if (!greek) continue;
    net.delta += size * greek.delta;
    net.gamma += size * greek.gamma;
    net.theta += size * greek.theta;
    net.vega += size * greek.vega;
  }
  return {
    cost: costOf(legs),
    horizon,
    maxProfit: slope > 0 ? null : Math.max(...profits),
    maxLoss: slope < 0 ? null : Math.min(0, ...profits),
    breakevens: breakevens.sort((a, b) => a - b),
    probabilityOfProfit:
      iv == null || T == null
        ? null
        : winning.reduce((sum, [from, to]) => sum + above(from) - above(to), 0),
    greeks: net,
  };
}

export const strategies = [
  { key: "long-call", label: "Long call", view: "Up" },
  { key: "long-put", label: "Long put", view: "Down" },
  { key: "bull-call", label: "Bull call spread", view: "Up" },
  { key: "bear-put", label: "Bear put spread", view: "Down" },
  { key: "bull-put", label: "Bull put spread", view: "Up" },
  { key: "bear-call", label: "Bear call spread", view: "Down" },
  { key: "straddle", label: "Long straddle", view: "Big move" },
  { key: "strangle", label: "Long strangle", view: "Big move" },
  { key: "iron-condor", label: "Iron condor", view: "Quiet" },
  { key: "iron-butterfly", label: "Iron butterfly", view: "Quiet" },
  { key: "butterfly", label: "Call butterfly", view: "Quiet" },
  { key: "calendar", label: "Call calendar", view: "Quiet, then IV up" },
  { key: "covered-call", label: "Covered call", view: "Income" },
  { key: "cash-put", label: "Short put", view: "Income" },
  { key: "protective-put", label: "Protective put", view: "Hedge" },
  { key: "collar", label: "Collar", view: "Hedge" },
] as const;
export type StrategyKey = (typeof strategies)[number]["key"];

/** The midpoint, or the last trade without a two-sided quote. */
export const contractPrice = (
  item: Pick<OptionContract, "mid" | "last">,
): number | null => item.mid ?? item.last;

export const legFrom = (
  item: OptionContract,
  quantity: number,
): OptionLeg | null => {
  const price = contractPrice(item);
  return price == null
    ? null
    : {
        kind: item.side,
        quantity,
        strike: item.strike,
        expiry: item.expiry,
        price,
        iv: item.iv,
      };
};

/**
 * A named strategy on real contracts: strikes are picked by delta, so the
 * wings sit at comparable odds on any underlying. Null when the chain lacks
 * a priced contract for one of the legs.
 */
export function buildStrategy(
  key: StrategyKey,
  spot: number,
  contracts: readonly OptionContract[],
  /** A later expiry, for the calendar. */
  later: readonly OptionContract[] = [],
): Leg[] | null {
  const priced = (side: OptionContract["side"], from = contracts) =>
    from.filter(
      (item) =>
        item.side === side &&
        contractPrice(item) != null &&
        item.greeks != null &&
        item.iv != null,
    );
  const nearest = (
    items: OptionContract[],
    distance: (item: OptionContract) => number,
  ) =>
    items.reduce<OptionContract | null>(
      (best, item) => (!best || distance(item) < distance(best) ? item : best),
      null,
    );
  const byDelta = (
    side: OptionContract["side"],
    delta: number,
    allowed: (item: OptionContract) => boolean = () => true,
  ) =>
    nearest(priced(side).filter(allowed), (item) =>
      Math.abs(Math.abs(item.greeks?.delta ?? 0) - delta),
    );
  const shared = priced("call").filter((item) =>
    priced("put").some((other) => other.strike === item.strike),
  );
  const middle = nearest(shared, (item) => Math.abs(item.strike - spot));
  const paired =
    key === "straddle" || key === "iron-butterfly" || key === "iron-condor";
  const atMoney = (side: OptionContract["side"]) =>
    paired
      ? atStrike(side, middle?.strike)
      : nearest(priced(side), (item) => Math.abs(item.strike - spot));
  const atStrike = (side: OptionContract["side"], strike: number | undefined) =>
    priced(side).find((item) => item.strike === strike) ?? null;
  const legs = (
    ...parts: (readonly [OptionContract | null, number])[]
  ): Leg[] | null => {
    const out = parts.map(([item, quantity]) =>
      item ? legFrom(item, quantity) : null,
    );
    const whole = out.filter((leg) => leg !== null);
    const strikes = whole.map((leg) => `${leg.kind}${leg.strike}${leg.expiry}`);
    return whole.length === parts.length &&
      new Set(strikes).size === strikes.length
      ? whole
      : null;
  };
  const withStock = (rest: Leg[] | null): Leg[] | null =>
    rest && [{ kind: "stock", quantity: 1, price: spot }, ...rest];
  const call = atMoney("call");
  const put = atMoney("put");
  const above = (item: OptionContract | null) => (other: OptionContract) =>
    item !== null && other.strike > item.strike;
  const below = (item: OptionContract | null) => (other: OptionContract) =>
    item !== null && other.strike < item.strike;

  switch (key) {
    case "long-call":
      return legs([call, 1]);
    case "long-put":
      return legs([put, 1]);
    case "bull-call":
      return legs([call, 1], [byDelta("call", 0.25, above(call)), -1]);
    case "bear-put":
      return legs([put, 1], [byDelta("put", 0.25, below(put)), -1]);
    case "bull-put": {
      const short = byDelta("put", 0.3);
      return legs([byDelta("put", 0.15, below(short)), 1], [short, -1]);
    }
    case "bear-call": {
      const short = byDelta("call", 0.3);
      return legs([short, -1], [byDelta("call", 0.15, above(short)), 1]);
    }
    case "straddle":
      return legs([call, 1], [put, 1]);
    case "strangle":
      return legs([byDelta("put", 0.25), 1], [byDelta("call", 0.25), 1]);
    case "iron-condor": {
      const shortPut = byDelta("put", 0.2);
      const shortCall = byDelta("call", 0.2);
      return legs(
        [byDelta("put", 0.1, below(shortPut)), 1],
        [shortPut, -1],
        [shortCall, -1],
        [byDelta("call", 0.1, above(shortCall)), 1],
      );
    }
    case "iron-butterfly":
      return legs(
        [byDelta("put", 0.2, below(put)), 1],
        [put, -1],
        [call, -1],
        [byDelta("call", 0.2, above(call)), 1],
      );
    case "butterfly": {
      const upper = byDelta("call", 0.25, above(call));
      const lower =
        upper && call
          ? nearest(priced("call").filter(below(call)), (item) =>
              Math.abs(
                call.strike - item.strike - (upper.strike - call.strike),
              ),
            )
          : null;
      return legs([lower, 1], [call, -2], [upper, 1]);
    }
    case "calendar": {
      const back = call
        ? nearest(priced("call", [...later]), (item) =>
            Math.abs(item.strike - call.strike),
          )
        : null;
      return legs([call, -1], [back, 1]);
    }
    case "covered-call":
      return withStock(legs([byDelta("call", 0.3), -1]));
    case "cash-put":
      return legs([byDelta("put", 0.3), -1]);
    case "protective-put":
      return withStock(legs([byDelta("put", 0.3), 1]));
    case "collar":
      return withStock(
        legs([byDelta("put", 0.25), 1], [byDelta("call", 0.25), -1]),
      );
  }
}
