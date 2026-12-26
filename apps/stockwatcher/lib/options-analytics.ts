import {
  blackScholes,
  bsDelta,
  CONTRACT_MULTIPLIER,
  greeks,
  normalCdf,
  normalPdf,
  type OptionSide,
} from "./greeks";

/** Positioning, distributions and expiry facts read off a chain. Pure and client-safe. */

const DAY_MS = 86_400_000;
const YEAR_MS = 365 * DAY_MS;
/** US options settle at 16:00 New York, 21:00 UTC in winter. */
const SETTLEMENT_MS = 21 * 3_600_000;

/** Years from `at` (ms) to an expiry's settlement, never below an hour. */
export const yearsToExpiry = (expiry: string, at: number) =>
  Math.max((Date.parse(expiry) + SETTLEMENT_MS - at) / YEAR_MS, 1 / 365 / 24);

export type ExpiryKind = "weekly" | "monthly" | "leaps";

/** The third Friday of a month, as a date. */
function thirdFriday(year: number, month: number) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((5 - first + 7) % 7) + 14;
}

/**
 * Standard monthlies fall on the third Friday, or the Thursday before when
 * the exchange is shut that Friday. Monthlies a year or more out are LEAPS.
 */
export function expiryKind(
  expiry: string,
  daysToExpiry: number,
  listed: readonly string[] = [],
): ExpiryKind {
  const date = new Date(`${expiry}T00:00:00Z`);
  const friday = thirdFriday(date.getUTCFullYear(), date.getUTCMonth());
  const day = date.getUTCDate();
  const next = new Date(date.getTime() + DAY_MS).toISOString().slice(0, 10);
  const monthly =
    day === friday || (day === friday - 1 && !listed.includes(next));
  if (!monthly) return "weekly";
  return daysToExpiry >= 365 ? "leaps" : "monthly";
}

/**
 * The expiry to open on: the monthly nearest 30 days, else whichever is
 * nearest 30 days. The front expiry is usually hours from settling, where
 * every volatility is noise.
 */
export function defaultExpiry<
  T extends { expiry: string; daysToExpiry: number },
>(expiries: readonly T[]): T | undefined {
  const listed = expiries.map((item) => item.expiry);
  const closest = (items: readonly T[]) =>
    items.reduce<T | undefined>(
      (best, item) =>
        !best ||
        Math.abs(item.daysToExpiry - 30) < Math.abs(best.daysToExpiry - 30)
          ? item
          : best,
      undefined,
    );
  const monthly = expiries.filter(
    (item) =>
      item.daysToExpiry >= 14 &&
      item.daysToExpiry <= 60 &&
      expiryKind(item.expiry, item.daysToExpiry, listed) === "monthly",
  );
  return closest(monthly) ?? closest(expiries);
}

export type HeldContract = {
  side: OptionSide;
  strike: number;
  expiry: string;
  openInterest: number | null;
  iv: number | null;
};

export type MarketInputs = {
  spot: number;
  /** Valuation time, ms. */
  at: number;
  rate: number;
  dividendYield: number;
};

export type Exposure = { gamma: number; vanna: number; charm: number };

/**
 * One contract line's dealer exposure, in currency of the underlying to
 * trade: per 1% move (gamma), per volatility point (vanna), per calendar day
 * (charm). It assumes dealers are long every call and short every put.
 */
export function contractExposure(
  item: HeldContract,
  { spot, at, rate, dividendYield }: MarketInputs,
): Exposure | null {
  if (!item.openInterest) return null;
  const T = yearsToExpiry(item.expiry, at);
  const greek = greeks(
    item.side,
    spot,
    item.strike,
    item.iv,
    T,
    rate,
    dividendYield,
  );
  if (!greek || item.iv == null) return null;
  const tomorrow = Math.max(T - 1 / 365, 1 / 365 / 24);
  const charm =
    bsDelta(
      item.side,
      spot,
      item.strike,
      item.iv,
      tomorrow,
      rate,
      dividendYield,
    ) - greek.delta;
  const size =
    (item.side === "call" ? 1 : -1) * item.openInterest * CONTRACT_MULTIPLIER;
  return {
    gamma: greek.gamma * size * spot * spot * 0.01,
    vanna: greek.vanna * size * spot,
    charm: charm * size * spot,
  };
}

export type ProfilePoint = { price: number; gamma: number };

/** Net dealer gamma if the underlying stood at each price, every volatility unchanged. */
export function gammaProfile(
  contracts: readonly HeldContract[],
  { spot, at, rate, dividendYield }: MarketInputs,
  span = 0.2,
  steps = 60,
): ProfilePoint[] {
  const held = contracts.flatMap((item) => {
    if (!item.openInterest || !item.iv) return [];
    const T = yearsToExpiry(item.expiry, at);
    const width = item.iv * Math.sqrt(T);
    return [
      {
        width,
        drift: (rate - dividendYield + item.iv ** 2 / 2) * T,
        strike: item.strike,
        size:
          ((item.side === "call" ? 1 : -1) *
            item.openInterest *
            CONTRACT_MULTIPLIER *
            0.01 *
            Math.exp(-dividendYield * T)) /
          width,
      },
    ];
  });
  return Array.from({ length: steps + 1 }, (_, index) => {
    const price = spot * (1 - span + (2 * span * index) / steps);
    let gamma = 0;
    for (const item of held)
      gamma +=
        item.size *
        price *
        normalPdf((Math.log(price / item.strike) + item.drift) / item.width);
    return { price, gamma };
  });
}

/** Where the profile changes sign nearest to spot; null when it never does. */
export function gammaFlip(profile: readonly ProfilePoint[], spot: number) {
  let best: number | null = null;
  let last: ProfilePoint | null = null;
  let touched: number | null = null;
  for (const point of profile) {
    if (point.gamma === 0) {
      touched ??= point.price;
      continue;
    }
    const from = last;
    const zero = touched;
    last = point;
    touched = null;
    if (!from || from.gamma > 0 === point.gamma > 0) continue;
    const at =
      zero ??
      from.price +
        ((point.price - from.price) * -from.gamma) / (point.gamma - from.gamma);
    if (best == null || Math.abs(at - spot) < Math.abs(best - spot)) best = at;
  }
  return best;
}

export type ConePoint = {
  expiry: string;
  daysToExpiry: number;
  low1: number;
  high1: number;
  low2: number;
  high2: number;
};

/** One and two standard deviation prices at each expiry, from its at-the-money volatility. */
export function expectedCone(
  terms: readonly {
    expiry: string;
    daysToExpiry: number;
    atmIv: number | null;
  }[],
  spot: number,
  at: number,
): ConePoint[] {
  return terms.flatMap(({ expiry, daysToExpiry, atmIv }) => {
    if (atmIv == null) return [];
    const width = atmIv * Math.sqrt(yearsToExpiry(expiry, at));
    return [
      {
        expiry,
        daysToExpiry,
        low1: spot * Math.exp(-width),
        high1: spot * Math.exp(width),
        low2: spot * Math.exp(-2 * width),
        high2: spot * Math.exp(2 * width),
      },
    ];
  });
}

/** Solves a small symmetric system by elimination; null when it is singular. */
function solve(matrix: number[][], vector: number[]): number[] | null {
  const n = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++)
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column]))
        pivot = row;
    if (Math.abs(rows[pivot][column]) < 1e-12) return null;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = rows[row][column] / rows[column][column];
      for (let k = column; k <= n; k++)
        rows[row][k] -= factor * rows[column][k];
    }
  }
  return rows.map((row, index) => row[n] / row[index]);
}

export type SmilePoint = { strike: number; iv: number };

/**
 * A smooth curve through a smile: volatility quadratic in standardised
 * log-moneyness, weighted to the middle and held flat past the quotes.
 */
export function fitSmile(
  points: readonly SmilePoint[],
  forward: number,
  T: number,
): ((strike: number) => number) | null {
  return smileFit(points, forward, T)?.curve ?? null;
}

function smileFit(points: readonly SmilePoint[], forward: number, T: number) {
  if (points.length < 5) return null;
  const middle = points.reduce((best, point) =>
    Math.abs(point.strike - forward) < Math.abs(best.strike - forward)
      ? point
      : best,
  ).iv;
  const scale = middle * Math.sqrt(T);
  const xOf = (strike: number) => Math.log(strike / forward) / scale;
  // On a quiet or near expiry a listed strike can be more than a deviation
  // wide, so the five closest always count.
  const used = points
    .map((point) => ({ x: xOf(point.strike), iv: point.iv }))
    .sort((a, b) => Math.abs(a.x) - Math.abs(b.x))
    .filter((point, index) => index < 5 || Math.abs(point.x) <= 3.5);
  const power = (n: number, extra: (point: (typeof used)[number]) => number) =>
    used.reduce(
      (sum, point) =>
        sum + (point.x ** n * extra(point)) / (1 + point.x * point.x),
      0,
    );
  const ones = () => 1;
  const s = [0, 1, 2, 3, 4].map((n) => power(n, ones));
  const fit = solve(
    [
      [s[0], s[1], s[2]],
      [s[1], s[2], s[3]],
      [s[2], s[3], s[4]],
    ],
    [0, 1, 2].map((n) => power(n, (point) => point.iv)),
  );
  if (!fit) return null;
  const xs = used.map((point) => point.x);
  const low = Math.min(...xs);
  const high = Math.max(...xs);
  return {
    /** Strikes the fit rests on; the curve is flat past them. */
    from: forward * Math.exp(low * scale),
    to: forward * Math.exp(high * scale),
    curve: (strike: number) => {
      const x = Math.min(high, Math.max(low, xOf(strike)));
      return Math.max(0.01, fit[0] + fit[1] * x + fit[2] * x * x);
    },
  };
}

type DensityPoint = { price: number; density: number };

export type DistributionPoint = {
  price: number;
  /** Probability per currency unit. */
  density: number;
  /** Probability of finishing at or below the price. */
  below: number;
};

/**
 * What an expiry's prices say about where the underlying ends: the second
 * derivative of the call price across strikes (Breeden-Litzenberger), over a
 * fitted smile. Risk-neutral, so it includes what holders pay for insurance.
 */
export function impliedDistribution(
  smile: readonly SmilePoint[],
  expiry: string,
  { spot, at, rate, dividendYield }: MarketInputs,
  steps = 160,
): DistributionPoint[] {
  const T = yearsToExpiry(expiry, at);
  const forward = spot * Math.exp((rate - dividendYield) * T);
  const fitted = smileFit(smile, forward, T);
  if (!fitted) return [];
  const { curve } = fitted;
  const width = curve(forward) * Math.sqrt(T);
  const from = forward * Math.exp(-4 * width);
  const to = forward * Math.exp(3.5 * width);
  const step = (to - from) / steps;
  const call = (strike: number) =>
    blackScholes("call", spot, strike, curve(strike), T, rate, dividendYield);
  const raw = Array.from({ length: steps + 1 }, (_, index) => {
    const price = from + step * index;
    const curvature =
      (call(price - step) - 2 * call(price) + call(price + step)) /
      (step * step);
    return { price, density: Math.max(0, curvature) };
  });
  // The curve bends sharply where it turns flat, which reads as a spike of
  // probability. Past the quotes the tail is lognormal, joined at the edge.
  const tail = (edge: DensityPoint | undefined, past: DensityPoint[]) => {
    if (!edge) return;
    const deviation = curve(edge.price) * Math.sqrt(T);
    const shape = (price: number) =>
      Math.exp(
        -((Math.log(price / forward) / deviation + deviation / 2) ** 2) / 2,
      ) / price;
    for (const point of past)
      point.density = (edge.density * shape(point.price)) / shape(edge.price);
  };
  const low = fitted.from + 1.5 * step;
  const high = fitted.to - 1.5 * step;
  if (low < forward && high > forward) {
    tail(
      raw.find((point) => point.price > low),
      raw.filter((point) => point.price <= low),
    );
    tail(
      raw.findLast((point) => point.price < high),
      raw.filter((point) => point.price >= high),
    );
  }
  const mass = raw.reduce((sum, point) => sum + point.density * step, 0);
  if (!(mass > 0)) return [];
  let below = 0;
  return raw.map(({ price, density }) => {
    const scaled = density / mass;
    below += scaled * step;
    return { price, density: scaled, below: Math.min(1, below) };
  });
}

/** Chance of finishing at or below a price, read off a distribution. */
export function probabilityBelow(
  distribution: readonly DistributionPoint[],
  price: number,
): number | null {
  const last = distribution.at(-1);
  if (!last) return null;
  if (price <= distribution[0].price) return 0;
  if (price >= last.price) return 1;
  const upper = distribution.findIndex((point) => point.price >= price);
  const a = distribution[upper - 1];
  const b = distribution[upper];
  return (
    a.below + ((b.below - a.below) * (price - a.price)) / (b.price - a.price)
  );
}

/** Lognormal chance of finishing above `price`, at one volatility. */
export function probabilityAbove(
  price: number,
  iv: number,
  T: number,
  { spot, rate, dividendYield }: Omit<MarketInputs, "at">,
) {
  if (price <= 0) return 1;
  const width = iv * Math.sqrt(T);
  return normalCdf(
    (Math.log(spot / price) + (rate - dividendYield - (iv * iv) / 2) * T) /
      width,
  );
}
