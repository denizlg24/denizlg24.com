import type { Chain, Expiry, RawContract } from "./chain";
import { SETTLEMENT_OFFSET } from "./chain";

/** Same pricing as apps/stockwatcher/lib/options.ts: Black-Scholes, solved from the mid. */
const RISK_FREE = 0.04;
const YEAR_SECONDS = 365 * 86400;
/** A last trade older than this belongs to another price of the underlying. */
const FRESH_TRADE_SECONDS = 3600;
const SMILE_WINDOW = 0.15;

export type Side = "call" | "put";

function cdf(x: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly =
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) * poly;
  return x >= 0 ? 1 - tail : tail;
}

export function blackScholes(
  side: Side,
  spot: number,
  strike: number,
  vol: number,
  T: number,
) {
  const a =
    (Math.log(spot / strike) + (RISK_FREE + (vol * vol) / 2) * T) /
    (vol * Math.sqrt(T));
  const b = a - vol * Math.sqrt(T);
  const discount = Math.exp(-RISK_FREE * T);
  return side === "call"
    ? spot * cdf(a) - strike * discount * cdf(b)
    : strike * discount * cdf(-b) - spot * cdf(-a);
}

export function impliedVol(
  side: Side,
  price: number,
  spot: number,
  strike: number,
  T: number,
) {
  const intrinsic =
    side === "call"
      ? Math.max(0, spot - strike * Math.exp(-RISK_FREE * T))
      : Math.max(0, strike * Math.exp(-RISK_FREE * T) - spot);
  if (price <= intrinsic + 1e-6) return null;
  let low = 0.01;
  let high = 5;
  if (blackScholes(side, spot, strike, high, T) < price) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (blackScholes(side, spot, strike, mid, T) < price) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export const yearsTo = (expiration: number, asOf: number) =>
  Math.max(
    (expiration + SETTLEMENT_OFFSET - asOf) / YEAR_SECONDS,
    1 / 365 / 24,
  );

export function contractIv(
  side: Side,
  raw: RawContract,
  chain: Pick<Chain, "spot" | "asOf">,
  T: number,
) {
  if (!raw.strike) return null;
  const { bid, ask, lastPrice, lastTradeDate } = raw;
  const price =
    bid && ask && ask >= bid
      ? (bid + ask) / 2
      : lastPrice &&
          lastTradeDate &&
          chain.asOf - lastTradeDate <= FRESH_TRADE_SECONDS
        ? lastPrice
        : null;
  return price ? impliedVol(side, price, chain.spot, raw.strike, T) : null;
}

/** At-the-money IV of one expiry, from the out-of-the-money side of each strike. */
export function atmIv(chain: Pick<Chain, "spot" | "asOf">, set: Expiry) {
  const T = yearsTo(set.expiration, chain.asOf);
  const near = (raw: RawContract) =>
    raw.strike != null && Math.abs(raw.strike / chain.spot - 1) <= SMILE_WINDOW;
  const points = [
    ...set.puts
      .filter((raw) => near(raw) && raw.strike! < chain.spot)
      .map((raw) => ({
        strike: raw.strike!,
        iv: contractIv("put", raw, chain, T),
      })),
    ...set.calls
      .filter((raw) => near(raw) && raw.strike! >= chain.spot)
      .map((raw) => ({
        strike: raw.strike!,
        iv: contractIv("call", raw, chain, T),
      })),
  ]
    .flatMap(({ strike, iv }) => (iv == null ? [] : [{ strike, iv }]))
    .sort((a, b) => a.strike - b.strike);
  const upper = points.findIndex((point) => point.strike >= chain.spot);
  const a = points[upper - 1];
  const b = points[upper];
  if (!b) return null;
  if (b.strike === chain.spot) return b.iv;
  if (!a) return null;
  return (
    a.iv + ((b.iv - a.iv) * (chain.spot - a.strike)) / (b.strike - a.strike)
  );
}

const pdf = (x: number) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

export function deltaGamma(
  side: Side,
  spot: number,
  strike: number,
  vol: number,
  T: number,
) {
  const a =
    (Math.log(spot / strike) + (RISK_FREE + (vol * vol) / 2) * T) /
    (vol * Math.sqrt(T));
  return {
    delta: side === "call" ? cdf(a) : cdf(a) - 1,
    gamma: pdf(a) / (spot * vol * Math.sqrt(T)),
  };
}

/** IV where the curve of one side crosses `target` delta; null outside the quoted strikes. */
export function ivAtDelta(
  points: { strike: number; iv: number; delta: number }[],
  target: number,
) {
  const sorted = [...points].sort((a, b) => a.strike - b.strike);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    if (!a || !b || a.delta === b.delta) continue;
    if (
      target >= Math.min(a.delta, b.delta) &&
      target <= Math.max(a.delta, b.delta)
    )
      return a.iv + ((b.iv - a.iv) * (target - a.delta)) / (b.delta - a.delta);
  }
  return null;
}

/**
 * Volatility at `days`, interpolated in total variance between the expiries
 * around it. Past the last expiry or before the first it is null, except
 * within a fifth of the horizon, where the nearest expiry stands in.
 */
export function ivAtTenor(points: { T: number; iv: number }[], days: number) {
  const target = days / 365;
  const sorted = [...points].sort((a, b) => a.T - b.T);
  const below = sorted.filter((point) => point.T <= target).at(-1);
  const above = sorted.find((point) => point.T >= target);
  if (below && above) {
    if (above.T === below.T) return above.iv;
    const weight = (target - below.T) / (above.T - below.T);
    const variance =
      below.iv ** 2 * below.T * (1 - weight) + above.iv ** 2 * above.T * weight;
    return Math.sqrt(variance / target);
  }
  const only = below ?? above;
  return only && Math.abs(only.T / target - 1) <= 0.2 ? only.iv : null;
}

const TARGET = 30 / 365;
/** An expiry days from settlement prices gamma, not a month of volatility. */
const SHORTEST = 5 / 365;

/** The listed expiries either side of 30 days. */
export function bracket(expirations: number[], asOf: number) {
  const usable = expirations.filter((date) => yearsTo(date, asOf) >= SHORTEST);
  const above = usable.findIndex((date) => yearsTo(date, asOf) >= TARGET);
  if (above < 0) return usable.slice(-1);
  return usable.slice(Math.max(0, above - 1), above + 1);
}

/** 30-day constant maturity: total variance interpolated between two expiries. */
export function constantMaturityIv(points: { T: number; iv: number }[]) {
  const sorted = [...points].sort((a, b) => a.T - b.T);
  const below = sorted.filter((point) => point.T <= TARGET).at(-1);
  const above = sorted.find((point) => point.T >= TARGET);
  if (below && above) {
    if (above.T === below.T) return above.iv;
    const weight = (TARGET - below.T) / (above.T - below.T);
    const variance =
      below.iv ** 2 * below.T * (1 - weight) + above.iv ** 2 * above.T * weight;
    return Math.sqrt(variance / TARGET);
  }
  const only = below ?? above;
  return only && only.T >= 20 / 365 && only.T <= 45 / 365 ? only.iv : null;
}
