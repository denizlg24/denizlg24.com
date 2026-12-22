import { z } from "zod";

/** Holding-level reference data the portfolio cockpit needs, per symbol. */
export type HoldingProfile = {
  symbol: string;
  name: string | null;
  assetType: string | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  marketCap: number | null;
  beta: number | null;
  forwardPE: number | null;
  /** A fraction: 0.012 is 1.2%. */
  dividendYield: number | null;
  exDividendDate: string | null;
  high52: number | null;
  low52: number | null;
  average50: number | null;
  average200: number | null;
  shortPercentOfFloat: number | null;
  nextEarnings: { date: string; epsEstimate: number | null } | null;
  lastSurprise: number | null;
};

/**
 * A profile's price levels (52-week range, moving averages) scaled into a
 * position's unit, e.g. ×0.01 for a pound position quoted in pence.
 */
export function scaleProfile(
  profile: HoldingProfile,
  factor: number,
): HoldingProfile {
  if (factor === 1) return profile;
  const scale = (value: number | null) =>
    value == null ? null : value * factor;
  return {
    ...profile,
    low52: scale(profile.low52),
    high52: scale(profile.high52),
    average50: scale(profile.average50),
    average200: scale(profile.average200),
  };
}

/** One priced position, in a single currency; quantity and value are negative for a short. */
export type Holding = {
  symbol: string;
  quantity: number;
  price: number;
  marketValue: number;
  dayChange: number | null;
};

export type Bucket = {
  key: string;
  /** Long less short market value. */
  value: number;
  /** Share of gross exposure, percent: longs and shorts add up. */
  weight: number;
  /** Long less short as a percent of gross exposure. */
  net: number;
  symbols: string[];
};

export type ExposureKey = "sector" | "country" | "asset" | "size";

const fund = (profile?: HoldingProfile) =>
  Boolean(profile?.assetType && /etf|fund|mutual/i.test(profile.assetType));

export function assetClass(profile?: HoldingProfile): string {
  const type = profile?.assetType?.toLowerCase() ?? "";
  if (fund(profile)) return "Funds & ETFs";
  if (type.includes("crypto")) return "Crypto";
  if (type.includes("index")) return "Indices";
  if (type.includes("future")) return "Futures";
  if (type.includes("currency")) return "FX";
  return profile?.assetType ? "Equities" : "Unclassified";
}

export function sizeBand(marketCap: number | null | undefined): string {
  if (marketCap == null) return "Unclassified";
  if (marketCap >= 200e9) return "Mega cap · $200B+";
  if (marketCap >= 10e9) return "Large cap · $10–200B";
  if (marketCap >= 2e9) return "Mid cap · $2–10B";
  if (marketCap >= 300e6) return "Small cap · $300M–2B";
  return "Micro cap · <$300M";
}

function bucketOf(key: ExposureKey, profile?: HoldingProfile): string {
  if (key === "asset") return assetClass(profile);
  if (key === "size")
    return fund(profile) ? "Funds & ETFs" : sizeBand(profile?.marketCap);
  if (key === "country")
    return (
      profile?.country ?? (fund(profile) ? "Funds & ETFs" : "Unclassified")
    );
  return profile?.sector ?? (fund(profile) ? "Funds & ETFs" : "Unclassified");
}

const navOf = (holdings: Holding[]) =>
  holdings.reduce((sum, item) => sum + item.marketValue, 0);

/** Longs plus shorts: the denominator of every weight, never near zero by netting. */
const grossOf = (holdings: Holding[]) =>
  holdings.reduce((sum, item) => sum + Math.abs(item.marketValue), 0);

export function exposures(
  holdings: Holding[],
  profiles: Map<string, HoldingProfile>,
  key: ExposureKey,
): Bucket[] {
  const gross = grossOf(holdings);
  const share = (value: number) => (gross ? (value / gross) * 100 : 0);
  const buckets = new Map<string, Bucket>();
  for (const item of holdings) {
    const name = bucketOf(key, profiles.get(item.symbol));
    const bucket = buckets.get(name) ?? {
      key: name,
      value: 0,
      weight: 0,
      net: 0,
      symbols: [],
    };
    bucket.value += item.marketValue;
    bucket.weight += share(Math.abs(item.marketValue));
    bucket.symbols.push(item.symbol);
    buckets.set(name, bucket);
  }
  return [...buckets.values()]
    .map((bucket) => ({
      ...bucket,
      net: share(bucket.value),
    }))
    .sort((a, b) => b.weight - a.weight);
}

export type Concentration = {
  positions: number;
  /** Percent of the book. */
  largest: { symbol: string; weight: number } | null;
  top5: number;
  top10: number;
  /** 1 / Σw²: how many equal positions the book behaves like. */
  effective: number;
  hhi: number;
};

export function concentration(holdings: Holding[]): Concentration {
  const gross = grossOf(holdings);
  const weights = holdings
    .map((item) => ({
      symbol: item.symbol,
      weight: gross ? Math.abs(item.marketValue) / gross : 0,
    }))
    .sort((a, b) => b.weight - a.weight);
  const hhi = weights.reduce((sum, item) => sum + item.weight ** 2, 0);
  const top = (n: number) =>
    weights.slice(0, n).reduce((sum, item) => sum + item.weight, 0) * 100;
  return {
    positions: holdings.length,
    largest: weights[0]
      ? { symbol: weights[0].symbol, weight: weights[0].weight * 100 }
      : null,
    top5: top(5),
    top10: top(10),
    effective: hhi ? 1 / hhi : 0,
    hhi: hhi * 10_000,
  };
}

/**
 * A value-weighted average over the holdings that report the metric, per unit
 * of gross exposure: a short subtracts its metric.
 */
export function weighted(
  holdings: Holding[],
  read: (symbol: string) => number | null | undefined,
): { value: number | null; coverage: number } {
  const gross = grossOf(holdings);
  let covered = 0;
  let sum = 0;
  for (const item of holdings) {
    const metric = read(item.symbol);
    if (metric == null || !Number.isFinite(metric)) continue;
    covered += Math.abs(item.marketValue);
    sum += item.marketValue * metric;
  }
  return {
    value: covered ? sum / covered : null,
    coverage: gross ? (covered / gross) * 100 : 0,
  };
}

/**
 * Forward P/E of the book as a holder sees it: the harmonic mean, so a single
 * 300× name cannot swamp it. Shorts and negative or missing multiples are left
 * out.
 */
export function harmonicPE(
  holdings: Holding[],
  profiles: Map<string, HoldingProfile>,
): number | null {
  let weight = 0;
  let yieldSum = 0;
  for (const item of holdings) {
    const pe = profiles.get(item.symbol)?.forwardPE;
    if (item.marketValue < 0 || pe == null || !(pe > 0)) continue;
    weight += item.marketValue;
    yieldSum += item.marketValue / pe;
  }
  return yieldSum ? weight / yieldSum : null;
}

export type Contribution = {
  symbol: string;
  dayChange: number;
  /** Basis points of the book's prior value. */
  bps: number;
};

export function attribution(holdings: Holding[]): {
  rows: Contribution[];
  totalBps: number;
} {
  const day = holdings.reduce((sum, item) => sum + (item.dayChange ?? 0), 0);
  const prior = holdings.some((item) => item.marketValue < 0)
    ? holdings.reduce(
        (sum, item) => sum + Math.abs(item.marketValue - (item.dayChange ?? 0)),
        0,
      )
    : navOf(holdings) - day;
  const rows = holdings
    .filter((item) => item.dayChange != null)
    .map((item) => ({
      symbol: item.symbol,
      dayChange: item.dayChange ?? 0,
      bps: prior ? ((item.dayChange ?? 0) / prior) * 10_000 : 0,
    }))
    .sort((a, b) => b.bps - a.bps);
  return { rows, totalBps: prior ? (day / prior) * 10_000 : 0 };
}

export type Catalyst = {
  date: string;
  symbol: string;
  kind: "earnings" | "ex-dividend";
  weight: number;
  detail: string | null;
};

export function catalysts(
  holdings: Holding[],
  profiles: Map<string, HoldingProfile>,
  from: string,
  days: number,
): Catalyst[] {
  const gross = grossOf(holdings);
  const end = new Date(`${from}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);
  const until = end.toISOString().slice(0, 10);
  const within = (date: string | null | undefined): date is string =>
    Boolean(date && date >= from && date <= until);
  const events: Catalyst[] = [];
  for (const item of holdings) {
    const profile = profiles.get(item.symbol);
    const weight = gross ? (Math.abs(item.marketValue) / gross) * 100 : 0;
    const earnings = profile?.nextEarnings;
    if (earnings && within(earnings.date))
      events.push({
        date: earnings.date,
        symbol: item.symbol,
        kind: "earnings",
        weight,
        detail:
          earnings.epsEstimate != null
            ? `EPS est. ${earnings.epsEstimate.toFixed(2)}`
            : null,
      });
    if (within(profile?.exDividendDate))
      events.push({
        date: profile.exDividendDate,
        symbol: item.symbol,
        kind: "ex-dividend",
        weight,
        detail:
          profile.dividendYield != null
            ? `Yield ${(profile.dividendYield * 100).toFixed(2)}%`
            : null,
      });
  }
  return events.sort(
    (a, b) => a.date.localeCompare(b.date) || b.weight - a.weight,
  );
}

export type Posture = {
  above200: number | null;
  above50: number | null;
  nearHigh: string[];
  nearLow: string[];
  extended: { symbol: string; gap: number }[];
};

/** Trend posture: share of the long book above its moving averages, and names at extremes. */
export function posture(
  holdings: Holding[],
  profiles: Map<string, HoldingProfile>,
): Posture {
  const share = (read: (profile: HoldingProfile) => number | null) => {
    let covered = 0;
    let above = 0;
    for (const item of holdings) {
      const profile = profiles.get(item.symbol);
      const level = profile ? read(profile) : null;
      if (level == null || item.marketValue < 0) continue;
      covered += item.marketValue;
      if (item.price > level) above += item.marketValue;
    }
    return covered ? (above / covered) * 100 : null;
  };
  const nearHigh: string[] = [];
  const nearLow: string[] = [];
  const extended: { symbol: string; gap: number }[] = [];
  for (const item of holdings) {
    const profile = profiles.get(item.symbol);
    if (!profile) continue;
    if (profile.high52 && item.price >= profile.high52 * 0.97)
      nearHigh.push(item.symbol);
    if (profile.low52 && item.price <= profile.low52 * 1.05)
      nearLow.push(item.symbol);
    if (profile.average200) {
      const gap = (item.price / profile.average200 - 1) * 100;
      if (Math.abs(gap) >= 25) extended.push({ symbol: item.symbol, gap });
    }
  }
  return {
    above200: share((profile) => profile.average200),
    above50: share((profile) => profile.average50),
    nearHigh,
    nearLow,
    extended: extended.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)),
  };
}

export type Order = {
  symbol: string;
  price: number;
  shares: number;
  targetShares: number;
  delta: number;
  value: number;
  currentWeight: number;
  targetWeight: number | null;
  postWeight: number;
};

export type RebalancePlan = {
  orders: Order[];
  nav: number;
  postNav: number;
  buys: number;
  sells: number;
  /** Half of traded value, as a percent of the book. */
  turnover: number;
  cashLeft: number;
  targetSum: number;
  /** The withdrawal exceeds the book; the plan has no orders. */
  unfunded: boolean;
  /** Held short, so left out of the plan: no order ever buys across a short. */
  shorts: string[];
};

/**
 * Orders that move the book to target weights. `targets` are percents of the
 * book after `cash` is added (negative to withdraw); a symbol without a target
 * is held as is, and a priced symbol not yet held is listed with no order.
 * Whole shares round toward doing less; when the rounded sells then fund less
 * than the buys need, buys furthest over target are trimmed a share at a time
 * so the plan never spends cash it does not have. Targets apply to the long
 * book: short positions are left out entirely.
 */
export function rebalance(
  positions: Holding[],
  targets: Record<string, number>,
  prices: Map<string, number>,
  cash: number,
  wholeShares: boolean,
  /** Skip orders smaller than this percent of the book; full exits always trade. */
  minTradePercent = 0,
): RebalancePlan {
  const holdings = positions.filter((item) => item.quantity >= 0);
  const long = new Set(holdings.map((item) => item.symbol));
  const shorts = positions
    .filter((item) => item.quantity < 0 && !long.has(item.symbol))
    .map((item) => item.symbol);
  const nav = navOf(holdings);
  const postNav = nav + cash;
  const held = new Map(holdings.map((item) => [item.symbol, item]));
  const symbols = [
    ...new Set([...held.keys(), ...Object.keys(targets), ...prices.keys()]),
  ];
  const orders: Order[] = [];
  for (const symbol of symbols) {
    if (shorts.includes(symbol)) continue;
    const holding = held.get(symbol);
    const price = holding?.price ?? prices.get(symbol);
    if (!price) continue;
    const shares = holding?.quantity ?? 0;
    const target = targets[symbol];
    const raw = target == null ? 0 : (postNav * target) / 100 / price - shares;
    const rounded = !wholeShares
      ? raw
      : target === 0
        ? -shares
        : raw >= 0
          ? Math.floor(raw)
          : Math.ceil(raw);
    const small =
      target !== 0 &&
      Math.abs(rounded * price) < (postNav * minTradePercent) / 100;
    const delta = small ? 0 : rounded;
    orders.push({
      symbol,
      price,
      shares,
      targetShares: shares + delta,
      delta,
      value: delta * price,
      currentWeight: nav ? ((holding?.marketValue ?? 0) / nav) * 100 : 0,
      targetWeight: target ?? null,
      postWeight: 0,
    });
  }
  const invested = () =>
    orders.reduce((sum, order) => sum + order.targetShares * order.price, 0);
  const apply = (order: Order, shares: number) => {
    order.delta -= shares;
    order.targetShares -= shares;
    order.value = order.delta * order.price;
  };
  // A withdrawal larger than the book cannot be planned at all.
  const unfunded = postNav < 0;
  if (unfunded) for (const order of orders) apply(order, order.delta);
  else if (wholeShares) {
    let shortfall = invested() - postNav;
    // Rounded sells can fund less than the buys need: trim buys in bulk,
    // furthest over target first, then sell further if a withdrawal still
    // leaves the plan short.
    const overshoot = (order: Order) =>
      postNav
        ? (order.targetShares * order.price) / postNav -
          (order.targetWeight ?? 0) / 100
        : 0;
    const byOvershoot = (list: Order[]) =>
      list.sort((a, b) => overshoot(b) - overshoot(a));
    for (const order of byOvershoot(orders.filter((item) => item.delta >= 1))) {
      if (shortfall <= 1e-9) break;
      const cut = Math.min(order.delta, Math.ceil(shortfall / order.price));
      apply(order, cut);
      shortfall -= cut * order.price;
    }
    for (const order of byOvershoot(
      orders.filter((item) => item.targetShares >= 1),
    )) {
      if (shortfall <= 1e-9) break;
      const cut = Math.min(
        Math.floor(order.targetShares),
        Math.ceil(shortfall / order.price),
      );
      apply(order, cut);
      shortfall -= cut * order.price;
    }
  }
  const after = invested();
  const buys = orders.reduce((sum, order) => sum + Math.max(0, order.value), 0);
  const sells = orders.reduce(
    (sum, order) => sum + Math.max(0, -order.value),
    0,
  );
  const cashLeft = postNav - after;
  for (const order of orders)
    order.postWeight = postNav
      ? ((order.targetShares * order.price) / postNav) * 100
      : 0;
  return {
    orders: orders.sort(
      (a, b) =>
        Math.abs(b.value) - Math.abs(a.value) ||
        a.symbol.localeCompare(b.symbol),
    ),
    nav,
    postNav,
    buys,
    sells,
    turnover: nav ? ((buys + sells) / 2 / nav) * 100 : 0,
    cashLeft,
    targetSum: Object.entries(targets).reduce(
      (sum, [symbol, value]) => (shorts.includes(symbol) ? sum : sum + value),
      0,
    ),
    unfunded,
    shorts,
  };
}

/** The holdings a plan leaves behind, for before/after comparisons. */
export function holdingsAfter(plan: RebalancePlan): Holding[] {
  return plan.orders
    .filter((order) => order.targetShares > 1e-9)
    .map((order) => ({
      symbol: order.symbol,
      quantity: order.targetShares,
      price: order.price,
      marketValue: order.targetShares * order.price,
      dayChange: null,
    }));
}

export type PerformancePoint = {
  date: string;
  book: number;
  bench: number | null;
};

export type Performance = {
  series: PerformancePoint[];
  bookReturn: number | null;
  benchReturn: number | null;
  excess: number | null;
  /** Annualised, percent. */
  volatility: number | null;
  benchVolatility: number | null;
  trackingError: number | null;
  maxDrawdown: number | null;
  beta: number | null;
  /** Percent of days the book beat the benchmark. */
  hitRate: number | null;
  days: number;
};

const stdev = (values: number[]) => {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      (values.length - 1),
  );
};

/**
 * Chains the book's daily time-weighted returns and the benchmark's closes on
 * the book's trading days into cumulative percent series, with the usual
 * risk-adjusted statistics.
 */
export function performance(
  days: { date: string; changePercent: number | null }[],
  bench: { date: string; close: number }[],
): Performance {
  const ordered = [...bench].sort((a, b) => a.date.localeCompare(b.date));
  const closes = new Map(ordered.map((point) => [point.date, point.close]));
  const series: PerformancePoint[] = [];
  const bookDaily: number[] = [];
  const paired: [number, number][] = [];
  let growth = 1;
  let peak = 1;
  let drawdown = 0;
  let base: number | null = null;
  let lastClose: number | null = null;
  // The first day already carries a return measured from the session
  // before the window: start both series from that baseline.
  const first = days[0];
  if (first?.changePercent != null) {
    const prior = ordered.filter((point) => point.date < first.date).at(-1);
    base = prior?.close ?? null;
    lastClose = base;
    series.push({
      date: prior?.date ?? first.date,
      book: 0,
      bench: base == null ? null : 0,
    });
  }
  for (const day of days) {
    const measured = series.length > 0;
    const daily = (day.changePercent ?? 0) / 100;
    if (measured) {
      growth *= 1 + daily;
      bookDaily.push(daily);
    }
    peak = Math.max(peak, growth);
    drawdown = Math.min(drawdown, growth / peak - 1);
    const close = closes.get(day.date) ?? null;
    if (close != null && base == null) base = close;
    if (measured && close != null && lastClose != null)
      paired.push([daily, close / lastClose - 1]);
    // A day without a benchmark close breaks the pair: never compare a
    // one-day book return with a multi-day benchmark return.
    lastClose = close;
    series.push({
      date: day.date,
      book: (growth - 1) * 100,
      bench: close != null && base ? (close / base - 1) * 100 : null,
    });
  }
  const annual = Math.sqrt(252);
  const vol = stdev(bookDaily);
  const benchVol = stdev(paired.map(([, b]) => b));
  const active = stdev(paired.map(([a, b]) => a - b));
  let beta: number | null = null;
  if (paired.length > 10) {
    const meanA = paired.reduce((sum, [a]) => sum + a, 0) / paired.length;
    const meanB = paired.reduce((sum, [, b]) => sum + b, 0) / paired.length;
    let cov = 0;
    let varB = 0;
    for (const [a, b] of paired) {
      cov += (a - meanA) * (b - meanB);
      varB += (b - meanB) ** 2;
    }
    beta = varB ? cov / varB : null;
  }
  const last = series.at(-1);
  const benchLast = [...series].reverse().find((point) => point.bench != null);
  const bookReturn = last ? last.book : null;
  const benchReturn = benchLast?.bench ?? null;
  return {
    series,
    bookReturn,
    benchReturn,
    excess:
      bookReturn != null && benchReturn != null
        ? bookReturn - benchReturn
        : null,
    volatility: vol == null ? null : vol * annual * 100,
    benchVolatility: benchVol == null ? null : benchVol * annual * 100,
    trackingError: active == null ? null : active * annual * 100,
    maxDrawdown: series.length ? drawdown * 100 : null,
    beta,
    hitRate: paired.length
      ? (paired.filter(([a, b]) => a > b).length / paired.length) * 100
      : null,
    days: Math.max(0, series.length - 1),
  };
}

export const benchmarkSectorsSchema = z.object({
  benchmark: z.string(),
  asOf: z.string(),
  constituents: z.number(),
  /** Percent of the benchmark, by Yahoo sector name. */
  weights: z.record(z.string(), z.number()),
});
export type BenchmarkSectors = z.infer<typeof benchmarkSectorsSchema>;

export type ActiveWeight = {
  sector: string;
  book: number;
  benchmark: number;
  active: number;
};

/**
 * Book sector weights against a benchmark's, over the union of both, largest
 * absolute bet first. Funds and unclassified holdings are not sectors, so
 * they are compared as their own rows with a zero benchmark weight.
 */
export function activeWeights(
  book: (Omit<Bucket, "net"> & { net?: number })[],
  benchmark: Record<string, number>,
): ActiveWeight[] {
  const names = new Set([
    ...book.map((item) => item.key),
    ...Object.keys(benchmark),
  ]);
  return [...names]
    .map((sector) => {
      const bucket = book.find((item) => item.key === sector);
      const held = bucket?.net ?? bucket?.weight ?? 0;
      const index = benchmark[sector] ?? 0;
      return { sector, book: held, benchmark: index, active: held - index };
    })
    .sort((a, b) => Math.abs(b.active) - Math.abs(a.active));
}
