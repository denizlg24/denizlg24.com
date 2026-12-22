/** Black-Scholes pricing, greeks and option-chain statistics. Pure and client-safe. */

export type OptionSide = "call" | "put";

/** Used when no Treasury curve is available. */
export const DEFAULT_RATE = 0.04;
export const CONTRACT_MULTIPLIER = 100;

const finite = (value: number) => Number.isFinite(value);

export const normalPdf = (x: number) =>
  Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

export function normalCdf(x: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly =
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = normalPdf(x) * poly;
  return x >= 0 ? 1 - tail : tail;
}

function d1(
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate: number,
  dividendYield: number,
) {
  const drift =
    Math.log(spot / strike) + (rate - dividendYield + (vol * vol) / 2) * T;
  // With no time or volatility left, exactly on the strike is 0/0.
  return drift === 0 ? 0 : drift / (vol * Math.sqrt(T));
}

/** European option value; `vol`, `rate` and `dividendYield` are annual fractions, `T` years. */
export function blackScholes(
  side: OptionSide,
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate = DEFAULT_RATE,
  dividendYield = 0,
) {
  if (T <= 0)
    return Math.max(0, side === "call" ? spot - strike : strike - spot);
  const a = d1(spot, strike, vol, T, rate, dividendYield);
  const b = a - vol * Math.sqrt(T);
  const pv = strike * Math.exp(-rate * T);
  const forward = spot * Math.exp(-dividendYield * T);
  return side === "call"
    ? forward * normalCdf(a) - pv * normalCdf(b)
    : pv * normalCdf(-b) - forward * normalCdf(-a);
}

export function bsDelta(
  side: OptionSide,
  spot: number,
  strike: number,
  vol: number,
  T: number,
  rate = DEFAULT_RATE,
  dividendYield = 0,
) {
  const call = normalCdf(d1(spot, strike, vol, T, rate, dividendYield));
  return Math.exp(-dividendYield * T) * (side === "call" ? call : call - 1);
}

/** The volatility that prices the option at `price`, or null when none between 1% and 500% does. */
export function impliedVol(
  side: OptionSide,
  price: number,
  spot: number,
  strike: number,
  T: number,
  rate = DEFAULT_RATE,
  dividendYield = 0,
) {
  if (![price, spot, strike, T].every((value) => finite(value) && value > 0))
    return null;
  const value = (vol: number) =>
    blackScholes(side, spot, strike, vol, T, rate, dividendYield);
  let low = 0.01;
  let high = 5;
  if (price <= value(low) + 1e-6 || price > value(high)) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (value(mid) < price) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export type Greeks = {
  delta: number;
  /** Change in delta per 1.00 move in the underlying. */
  gamma: number;
  /** Per calendar day. */
  theta: number;
  /** Per volatility point (0.01). */
  vega: number;
  /** Per rate point (0.01). */
  rho: number;
  /** Change in delta per volatility point (0.01). */
  vanna: number;
};

/** Greeks per share, or null when the volatility or any other input is unusable. */
export function greeks(
  side: OptionSide,
  spot: number,
  strike: number,
  vol: number | null,
  T: number,
  rate = DEFAULT_RATE,
  dividendYield = 0,
): Greeks | null {
  if (
    vol == null ||
    ![spot, strike, vol, T].every((value) => finite(value) && value > 0) ||
    !finite(rate) ||
    !finite(dividendYield)
  )
    return null;
  const root = Math.sqrt(T);
  const a = d1(spot, strike, vol, T, rate, dividendYield);
  const b = a - vol * root;
  const carry = Math.exp(-dividendYield * T);
  const pv = strike * Math.exp(-rate * T);
  const density = normalPdf(a);
  const sign = side === "call" ? 1 : -1;
  const decay = -(spot * carry * density * vol) / (2 * root);
  return {
    delta: bsDelta(side, spot, strike, vol, T, rate, dividendYield),
    gamma: (carry * density) / (spot * vol * root),
    theta:
      (decay -
        sign * rate * pv * normalCdf(sign * b) +
        sign * dividendYield * spot * carry * normalCdf(sign * a)) /
      365,
    vega: (spot * carry * density * root) / 100,
    rho: (sign * pv * T * normalCdf(sign * b)) / 100,
    vanna: (-carry * density * b) / vol / 100,
  };
}

const tenorYears: Record<string, number> = {
  "1M": 1 / 12,
  "2M": 2 / 12,
  "3M": 3 / 12,
  "4M": 4 / 12,
  "6M": 0.5,
  "1Y": 1,
  "2Y": 2,
  "3Y": 3,
  "5Y": 5,
};

/**
 * Continuously compounded rate for `T` years from Treasury par yields in
 * percent, interpolated between tenors and flat beyond them. Null without yields.
 */
export function treasuryRate(
  yields: Partial<Record<string, number>>,
  T: number,
) {
  const points = Object.entries(tenorYears)
    .flatMap(([tenor, years]) => {
      const value = yields[tenor];
      return value != null && finite(value) ? [{ years, value }] : [];
    })
    .sort((a, b) => a.years - b.years);
  if (!points.length) return null;
  const upper = points.findIndex((point) => point.years >= T);
  let value: number;
  if (upper === 0) value = points[0].value;
  else if (upper < 0) value = points[points.length - 1].value;
  else {
    const a = points[upper - 1];
    const b = points[upper];
    value =
      a.value + ((b.value - a.value) * (T - a.years)) / (b.years - a.years);
  }
  return 2 * Math.log(1 + value / 200);
}

type OpenContract = {
  side: OptionSide;
  strike: number;
  openInterest: number | null;
};

/** The strike at which open contracts would pay holders least at expiry. */
export function maxPain(contracts: OpenContract[]) {
  const open = contracts.filter((item) => (item.openInterest ?? 0) > 0);
  if (!open.length) return null;
  let best: { strike: number; pain: number } | null = null;
  const strikes = [...new Set(contracts.map((item) => item.strike))].sort(
    (a, b) => a - b,
  );
  for (const candidate of strikes) {
    const pain = open.reduce(
      (sum, item) =>
        sum +
        (item.openInterest ?? 0) *
          Math.max(
            0,
            item.side === "call"
              ? candidate - item.strike
              : item.strike - candidate,
          ),
      0,
    );
    if (!best || pain < best.pain) best = { strike: candidate, pain };
  }
  return best?.strike ?? null;
}

export type GammaStrike = {
  strike: number;
  call: number;
  put: number;
  net: number;
};

/**
 * Dealer gamma by strike, in currency of shares to trade per 1% move.
 * An estimate: it assumes dealers are long every call and short every put.
 * Contracts without a gamma or open interest are left out.
 */
export function gammaExposure(
  contracts: (OpenContract & { gamma: number | null })[],
  spot: number,
  multiplier = CONTRACT_MULTIPLIER,
): GammaStrike[] {
  const byStrike = new Map<number, GammaStrike>();
  for (const item of contracts) {
    if (item.gamma == null || !item.openInterest) continue;
    const row = byStrike.get(item.strike) ?? {
      strike: item.strike,
      call: 0,
      put: 0,
      net: 0,
    };
    const exposure =
      item.gamma * item.openInterest * multiplier * spot * spot * 0.01;
    if (item.side === "call") row.call += exposure;
    else row.put -= exposure;
    row.net = row.call + row.put;
    byStrike.set(item.strike, row);
  }
  return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
}

export type IvRank = {
  current: number;
  low: number;
  high: number;
  /** Where the latest value sits between the low and high, 0 to 100. */
  rank: number | null;
  /** Share of earlier observations below the latest value, 0 to 100. */
  percentile: number;
  /** Daily observations in the sample, the latest included. */
  observations: number;
  from: string;
  to: string;
};

export const MIN_RANK_OBSERVATIONS = 20;

/** IV rank and percentile over the year to the latest point; null under 20 observations. */
export function ivRank(points: { date: string; iv: number }[]): IvRank | null {
  const usable = points
    .filter((point) => finite(point.iv) && point.iv > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const last = usable.at(-1);
  if (!last) return null;
  const start = new Date(`${last.date}T00:00:00Z`);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  const from = start.toISOString().slice(0, 10);
  const sample = usable.filter((point) => point.date >= from);
  if (sample.length < MIN_RANK_OBSERVATIONS) return null;
  const values = sample.map((point) => point.iv);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const earlier = values.slice(0, -1);
  return {
    current: last.iv,
    low,
    high,
    rank: high > low ? ((last.iv - low) / (high - low)) * 100 : null,
    percentile:
      (earlier.filter((value) => value < last.iv).length / earlier.length) *
      100,
    observations: sample.length,
    from: sample[0].date,
    to: last.date,
  };
}

/**
 * ATM volatility at a fixed horizon, interpolated between expiries in total
 * variance. Null when no expiry sits on both sides of it.
 */
export function constantMaturityIv(
  term: { days: number; iv: number | null }[],
  target = 30,
) {
  const points = term
    .flatMap(({ days, iv }) => (iv != null && days > 0 ? [{ days, iv }] : []))
    .sort((a, b) => a.days - b.days);
  const upper = points.findIndex((point) => point.days >= target);
  if (upper < 0) return null;
  const b = points[upper];
  if (b.days === target) return b.iv;
  if (upper === 0) return null;
  const a = points[upper - 1];
  const va = a.iv ** 2 * a.days;
  const vb = b.iv ** 2 * b.days;
  const variance = va + ((vb - va) * (target - a.days)) / (b.days - a.days);
  return variance > 0 ? Math.sqrt(variance / target) : null;
}

type TradedContract = {
  volume: number | null;
  openInterest: number | null;
  premium: number | null;
};

/** Volume above the contracts already open: at least part of it is new positions. */
export const isUnusual = (
  contract: Pick<TradedContract, "volume" | "openInterest">,
  minVolume = 100,
) =>
  contract.volume != null &&
  contract.openInterest != null &&
  contract.volume >= minVolume &&
  contract.volume > contract.openInterest;

/** Contracts whose volume exceeds their open interest, largest premium first. */
export function unusualContracts<T extends TradedContract>(
  contracts: T[],
  minVolume = 100,
): T[] {
  return contracts
    .filter((item) => isUnusual(item, minVolume))
    .sort((a, b) => (b.premium ?? 0) - (a.premium ?? 0));
}

export type Moneyness = "itm" | "atm" | "otm";

/** At the money is within `band` of spot, 1% unless told otherwise. */
export function moneyness(
  side: OptionSide,
  strike: number,
  spot: number,
  band = 0.01,
): Moneyness {
  if (Math.abs(strike / spot - 1) <= band) return "atm";
  return (side === "call") === strike < spot ? "itm" : "otm";
}

/**
 * A flow contract's volatility, or null when it is in the money without a
 * two-sided quote: its last trade is nearly all intrinsic value, so the
 * volatility solved from it is noise.
 */
export const flowIv = (item: {
  side: OptionSide;
  strike: number;
  spot: number;
  bid: number | null;
  ask: number | null;
  iv: number | null;
}) =>
  (!item.bid || !item.ask) &&
  moneyness(item.side, item.strike, item.spot, 0) === "itm"
    ? null
    : item.iv;
