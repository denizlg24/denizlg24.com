import "server-only";
import { z } from "zod";
import {
  blackScholes,
  CONTRACT_MULTIPLIER,
  constantMaturityIv,
  DEFAULT_RATE,
  gammaExposure,
  greeks,
  impliedVol,
  maxPain,
  type OptionSide,
  treasuryRate,
} from "./greeks";
import { yahooData } from "./market";
import {
  contractExposure,
  defaultExpiry,
  gammaFlip,
  gammaProfile,
} from "./options-analytics";
import type {
  ExpiryChain,
  ExpiryRef,
  ExpiryStats,
  IvSource,
  OptionContract,
  OptionsChainResponse,
  OptionsHeader,
  OptionsSurface,
  Positioning,
  StrikeTotals,
} from "./options-types";
import { mapLimit } from "./pool";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";
import { curveHistory } from "./treasury";

export { blackScholes, bsDelta, impliedVol, type OptionSide } from "./greeks";
export type { ExpiryStats, OptionContract } from "./options-types";

const YEAR_SECONDS = 365 * 86400;
const SETTLEMENT_OFFSET = 21 * 3600;
const NEW_YORK_OFFSET = -5 * 3600;
const CHAIN_TTL = 60;
const SURFACE_TTL = 300;

const num = z.number().optional().catch(undefined);
const sourceContract = z.object({
  contractSymbol: z.string().optional().catch(undefined),
  strike: num,
  lastPrice: num,
  change: num,
  percentChange: num,
  bid: num,
  ask: num,
  volume: num,
  openInterest: num,
  impliedVolatility: num,
  lastTradeDate: num,
});
type SourceContract = z.infer<typeof sourceContract>;
const sourceChain = z.object({
  optionChain: z
    .object({
      result: z
        .array(
          z.object({
            expirationDates: z.array(z.number()).optional(),
            quote: z
              .object({
                regularMarketPrice: num,
                regularMarketTime: num,
                gmtOffSetMilliseconds: num,
                dividendRate: num,
                dividendYield: num,
                trailingAnnualDividendYield: num,
                currency: z.string().optional().catch(undefined),
                earningsTimestamp: num,
                earningsTimestampStart: num,
              })
              .optional(),
            options: z
              .array(
                z.object({
                  expirationDate: num,
                  calls: z.array(sourceContract).optional(),
                  puts: z.array(sourceContract).optional(),
                }),
              )
              .optional(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});
type SourceChain = z.infer<typeof sourceChain>;
type Chain = NonNullable<
  NonNullable<SourceChain["optionChain"]>["result"]
>[number];

type Analysis = ExpiryStats & { T: number; strikes: StrikeRow[] };
export type StrikeRow = {
  strike: number;
  call?: OptionContract;
  put?: OptionContract;
};

/** The symbol has no listed options, as opposed to a source that failed. */
export class NoOptions extends Error {
  constructor(symbol: string) {
    super(`No listed options were found for ${symbol}.`);
  }
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number =>
  finite(value) && value > 0;
const dateOf = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

type Pricing = {
  spot: number;
  /** Valuation time, seconds: when the spot last traded. */
  at: number;
  offset: number;
  session: string;
  dividendYield: number | null;
  rate: (T: number) => number;
};

type Draft = OptionContract & { settled: number | null };

function draftFrom(
  side: OptionSide,
  raw: SourceContract,
  expiry: string,
  T: number,
  pricing: Pricing,
): Draft | null {
  if (!positive(raw.strike)) return null;
  const { spot } = pricing;
  const rate = pricing.rate(T);
  const yieldRate = pricing.dividendYield ?? 0;
  const bid = positive(raw.bid) ? raw.bid : null;
  const ask =
    positive(raw.ask) && (bid == null || raw.ask >= bid) ? raw.ask : null;
  const last = positive(raw.lastPrice) ? raw.lastPrice : null;
  const mid = bid != null && ask != null ? (bid + ask) / 2 : null;
  // Yahoo keeps a contract's last volume and change until it trades again,
  // so both only count when that trade happened in the latest session.
  const traded = positive(raw.lastTradeDate)
    ? dateOf(raw.lastTradeDate + pricing.offset) >= pricing.session
    : null;
  const volume = traded === false ? 0 : finite(raw.volume) ? raw.volume : null;
  const openInterest = finite(raw.openInterest) ? raw.openInterest : null;
  // An older last trade priced a different spot, so it implies nothing now.
  const settled = mid ?? (traded ? last : null);
  const solved =
    settled == null
      ? null
      : impliedVol(side, settled, spot, raw.strike, T, rate, yieldRate);
  const reported =
    positive(raw.impliedVolatility) &&
    raw.impliedVolatility > 0.03 &&
    raw.impliedVolatility < 4
      ? raw.impliedVolatility
      : null;
  // Yahoo's IV is stale or nonsense on quiet strikes, so it only counts when
  // it reproduces the price.
  const trusted =
    reported != null &&
    settled != null &&
    Math.abs(
      blackScholes(side, spot, raw.strike, reported, T, rate, yieldRate) -
        settled,
    ) <= Math.max(0.05 * settled, ask != null && bid != null ? ask - bid : 0);
  const iv = trusted ? reported : solved;
  const ivSource: IvSource | null =
    iv == null ? null : trusted ? "yahoo" : mid != null ? "mid" : "last";
  // Before the open Yahoo resets every change to zero with the quotes.
  const moved = traded && (mid != null || raw.change !== 0);
  return {
    contract: raw.contractSymbol ?? "",
    side,
    strike: raw.strike,
    expiry,
    bid,
    ask,
    mid,
    last,
    change: moved && finite(raw.change) ? raw.change : null,
    changePercent:
      moved && finite(raw.percentChange) ? raw.percentChange : null,
    volume,
    openInterest,
    ratio: volume != null && openInterest ? volume / openInterest : null,
    premium:
      volume != null && last != null
        ? volume * last * CONTRACT_MULTIPLIER
        : volume === 0
          ? 0
          : null,
    iv,
    ivSource,
    greeks: null,
    lastTrade: positive(raw.lastTradeDate)
      ? new Date(raw.lastTradeDate * 1000).toISOString()
      : null,
    ivChange: null,
    openInterestChange: null,
    settled,
  };
}

/**
 * An in-the-money contract without a two-sided quote is nearly all intrinsic
 * value, so a trade minutes from the close implies any volatility. It takes
 * its strike's out-of-the-money volatility instead, by put-call parity, as
 * does one whose quote disagrees with it because it moved after the spot.
 */
function finish(
  draft: Draft,
  other: Draft | undefined,
  T: number,
  pricing: Pricing,
): Draft {
  const { spot } = pricing;
  const inTheMoney =
    draft.side === "call" ? draft.strike < spot : draft.strike > spot;
  const disagrees =
    draft.iv != null &&
    other?.iv != null &&
    Math.abs(draft.iv - other.iv) > 0.25 * other.iv;
  const borrow =
    inTheMoney && (draft.mid == null || draft.iv == null || disagrees);
  const iv = borrow ? (other?.iv ?? null) : draft.iv;
  return {
    ...draft,
    iv,
    ivSource: borrow ? (iv == null ? null : "parity") : draft.ivSource,
    greeks: greeks(
      draft.side,
      spot,
      draft.strike,
      iv,
      T,
      pricing.rate(T),
      pricing.dividendYield ?? 0,
    ),
  };
}

type SmilePoint = { strike: number; iv: number };

/** Linear interpolation of IV across strikes; null outside the quoted range. */
function interpolate(points: SmilePoint[], strike: number) {
  const last = points.at(-1);
  if (points.length < 2 || !last) return null;
  if (strike < points[0].strike || strike > last.strike) return null;
  const upper = points.findIndex((point) => point.strike >= strike);
  if (upper <= 0) return points[Math.max(upper, 0)].iv;
  const a = points[upper - 1];
  const b = points[upper];
  return a.iv + ((b.iv - a.iv) * (strike - a.strike)) / (b.strike - a.strike);
}

function ivAtDelta(contracts: OptionContract[], target: number) {
  const usable = contracts
    .flatMap((item) =>
      item.iv != null && item.greeks
        ? [{ strike: item.strike, iv: item.iv, delta: item.greeks.delta }]
        : [],
    )
    .sort((a, b) => a.strike - b.strike);
  for (let i = 1; i < usable.length; i++) {
    const a = usable[i - 1];
    const b = usable[i];
    const lo = Math.min(a.delta, b.delta);
    const hi = Math.max(a.delta, b.delta);
    if (target >= lo && target <= hi && a.delta !== b.delta)
      return a.iv + ((b.iv - a.iv) * (target - a.delta)) / (b.delta - a.delta);
  }
  return null;
}

const ratio = (num: number, den: number) => (den > 0 ? num / den : null);
const total = <T>(items: T[], pick: (item: T) => number | null) =>
  items.reduce((sum, item) => sum + (pick(item) ?? 0), 0);

type Analyzed = {
  T: number;
  stats: ExpiryStats;
  contracts: OptionContract[];
  smile: SmilePoint[];
};

function analyze(
  chain: Chain,
  expiration: number,
  pricing: Pricing,
): Analyzed | null {
  const set = chain.options?.[0];
  if (!set) return null;
  const { spot } = pricing;
  const T = Math.max(
    (expiration + SETTLEMENT_OFFSET - pricing.at) / YEAR_SECONDS,
    1 / 365 / 24,
  );
  const expiry = dateOf(expiration);
  const draftCalls = (set.calls ?? []).flatMap(
    (raw) => draftFrom("call", raw, expiry, T, pricing) ?? [],
  );
  const draftPuts = (set.puts ?? []).flatMap(
    (raw) => draftFrom("put", raw, expiry, T, pricing) ?? [],
  );
  if (!draftCalls.length && !draftPuts.length) return null;
  const callAtStrike = new Map(draftCalls.map((item) => [item.strike, item]));
  const putAtStrike = new Map(draftPuts.map((item) => [item.strike, item]));
  const calls = draftCalls.map((item) =>
    finish(item, putAtStrike.get(item.strike), T, pricing),
  );
  const puts = draftPuts.map((item) =>
    finish(item, callAtStrike.get(item.strike), T, pricing),
  );

  const otmPuts = puts.filter((item) => item.strike < spot);
  const otmCalls = calls.filter((item) => item.strike >= spot);
  const smile: SmilePoint[] = [...otmPuts, ...otmCalls]
    .flatMap((item) =>
      item.iv == null ? [] : [{ strike: item.strike, iv: item.iv }],
    )
    .sort((a, b) => a.strike - b.strike);
  const put25 = ivAtDelta(otmPuts, -0.25);
  const call25 = ivAtDelta(otmCalls, 0.25);

  const nearest = calls
    .filter((item) => putAtStrike.has(item.strike))
    .reduce<Draft | null>(
      (best, item) =>
        !best || Math.abs(item.strike - spot) < Math.abs(best.strike - spot)
          ? item
          : best,
      null,
    );
  const callPrice = nearest?.settled ?? null;
  const putPrice = nearest
    ? (putAtStrike.get(nearest.strike)?.settled ?? null)
    : null;
  const straddle =
    nearest && callPrice != null && putPrice != null
      ? { strike: nearest.strike, mid: callPrice + putPrice }
      : null;

  const contracts = [...calls, ...puts].map(
    ({ settled: _settled, ...item }): OptionContract => item,
  );
  const callVolume = total(calls, (item) => item.volume);
  const putVolume = total(puts, (item) => item.volume);
  const callOpenInterest = total(calls, (item) => item.openInterest);
  const putOpenInterest = total(puts, (item) => item.openInterest);
  return {
    T,
    contracts,
    smile,
    stats: {
      expiry,
      daysToExpiry: daysTo(expiry, pricing.offset),
      atmIv: interpolate(smile, spot),
      put10Iv: interpolate(smile, spot * 0.9),
      call10Iv: interpolate(smile, spot * 1.1),
      put25DeltaIv: put25,
      call25DeltaIv: call25,
      riskReversal25: put25 != null && call25 != null ? call25 - put25 : null,
      putCallVolume: ratio(putVolume, callVolume),
      putCallOpenInterest: ratio(putOpenInterest, callOpenInterest),
      callVolume,
      putVolume,
      callOpenInterest,
      putOpenInterest,
      callPremium: total(calls, (item) => item.premium),
      putPremium: total(puts, (item) => item.premium),
      maxPain: maxPain(contracts),
      straddle,
      impliedMovePercent: straddle ? (straddle.mid / spot) * 100 : null,
      rate: pricing.rate(T),
    },
  };
}

/** Calendar days from today on the exchange's clock. */
function daysTo(expiry: string, offset: number) {
  const today = dateOf(Date.now() / 1000 + offset);
  return Math.max(
    0,
    Math.round((Date.parse(expiry) - Date.parse(today)) / 86_400_000),
  );
}

function strikeRows(
  contracts: OptionContract[],
  spot: number,
  window: number,
  rows: number,
): StrikeRow[] {
  return [...new Set(contracts.map((item) => item.strike))]
    .filter((strike) => Math.abs(strike / spot - 1) <= window)
    .sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))
    .slice(0, rows)
    .sort((a, b) => a - b)
    .map((strike) => ({
      strike,
      call: contracts.find(
        (item) => item.strike === strike && item.side === "call",
      ),
      put: contracts.find(
        (item) => item.strike === strike && item.side === "put",
      ),
    }));
}

const fetchChain = (
  symbol: string,
  expiration?: number,
  ttl = CHAIN_TTL,
): Promise<Chain> =>
  yahooData(
    "yahoo.options",
    { symbol, date: expiration, ttl },
    sourceChain,
  ).then((data) => {
    const result = data.optionChain?.result?.[0];
    if (!result) throw new NoOptions(symbol);
    return result;
  });

const curveSchema = z
  .object({
    date: z.string(),
    yields: z.record(z.string(), z.number()),
  })
  .nullable();

export const latestCurve = () =>
  remember({
    key: "options:curve:v1",
    ttlMs: 6 * 3_600_000,
    ttlFor: (value) => (value ? 6 * 3_600_000 : 300_000),
    schema: curveSchema,
    load: async () => {
      const row = await curveHistory(1)
        .then((rows) => rows.at(-1))
        .catch(() => undefined);
      return row ? { date: row.date, yields: { ...row.yields } } : null;
    },
  });

type Underlying = {
  first: Chain;
  pricing: Pricing;
  header: Omit<OptionsHeader, "quoted" | "comparedWith">;
  upcoming: number[];
};

async function openChain(symbol: string, ttl = CHAIN_TTL): Promise<Underlying> {
  const [first, curve] = await Promise.all([
    fetchChain(symbol, undefined, ttl),
    latestCurve(),
  ]);
  const quote = first.quote;
  const spot = quote?.regularMarketPrice;
  const available = (first.expirationDates ?? [])
    .filter(finite)
    .sort((a, b) => a - b);
  if (!positive(spot) || !available.length) throw new NoOptions(symbol);
  const now = Date.now() / 1000;
  const at = Math.min(
    now,
    positive(quote?.regularMarketTime) ? quote.regularMarketTime : now,
  );
  const offset = finite(quote?.gmtOffSetMilliseconds)
    ? quote.gmtOffSetMilliseconds / 1000
    : NEW_YORK_OFFSET;
  const dividendYield = positive(quote?.dividendRate)
    ? quote.dividendRate / spot
    : finite(quote?.dividendYield)
      ? quote.dividendYield / 100
      : (quote?.trailingAnnualDividendYield ?? null);
  const session = dateOf(at + offset);
  const curveRate = (T: number) =>
    curve ? treasuryRate(curve.yields, T) : null;
  return {
    first,
    upcoming: available.filter((item) => item + SETTLEMENT_OFFSET > now),
    pricing: {
      spot,
      at,
      offset,
      session,
      dividendYield,
      rate: (T) => curveRate(T) ?? DEFAULT_RATE,
    },
    header: {
      symbol,
      spot,
      currency: quote?.currency ?? null,
      spotTime: new Date(at * 1000).toISOString(),
      session,
      dividendYield,
      rateSource:
        curveRate(0.25) == null
          ? "assumed 4%"
          : "Treasury par curve, matched to expiry",
      rateDate: curveRate(0.25) == null ? null : (curve?.date ?? null),
      fetchedAt: new Date().toISOString(),
    },
  };
}

async function loadExpiries(
  symbol: string,
  underlying: Underlying,
  expirations: number[],
  ttl = CHAIN_TTL,
) {
  const { first, pricing } = underlying;
  const loaded = await mapLimit(expirations, 6, async (expiration) => {
    const chain =
      expiration === first.options?.[0]?.expirationDate
        ? first
        : await fetchChain(symbol, expiration, ttl).catch(() => null);
    return chain ? analyze(chain, expiration, pricing) : null;
  });
  return new Map(
    expirations.flatMap((expiration, index) => {
      const result = loaded[index];
      return result ? [[expiration, result] as const] : [];
    }),
  );
}

const isQuoted = (contracts: OptionContract[]) =>
  contracts.filter((item) => item.mid != null).length * 2 >= contracts.length;

export const MAX_CHAINS = 6;

/** `[strike, open interest, volume, iv, price]`, as the relay archives them. */
const archivedRow = z.tuple([
  z.number(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().nullable(),
]);
const archivedSchema = z.object({
  date: z.string(),
  contracts: z.record(
    z.string(),
    z.object({ c: z.array(archivedRow), p: z.array(archivedRow) }),
  ),
});
const earlierSchema = z.object({ found: archivedSchema.nullable() });

/** The whole chain as it stood after an earlier session, when the relay has it. */
const earlierChain = (symbol: string, session: string) =>
  remember({
    key: `options:earlier:v1:${symbol}:${session}`,
    ttlMs: 6 * 3_600_000,
    ttlFor: (value) => (value.found ? 6 * 3_600_000 : 15 * 60_000),
    schema: earlierSchema,
    load: async () => ({
      found: await relayDataset(
        "options.contracts",
        { symbol, before: session },
        archivedSchema,
      )
        .then((result) => result.data)
        .catch(() => null),
    }),
  }).then((value) => value.found);

/** Fills each contract's change in volatility and open interest since `earlier`. */
function compare(
  contracts: OptionContract[],
  earlier: z.infer<typeof archivedSchema> | null,
): OptionContract[] {
  if (!earlier) return contracts;
  const before = new Map(
    Object.entries(earlier.contracts).flatMap(([expiry, sides]) => [
      ...sides.c.map((row) => [`${expiry}|call|${row[0]}`, row] as const),
      ...sides.p.map((row) => [`${expiry}|put|${row[0]}`, row] as const),
    ]),
  );
  return contracts.map((item) => {
    const row = before.get(`${item.expiry}|${item.side}|${item.strike}`);
    if (!row) return item;
    const [, openInterest, , iv] = row;
    return {
      ...item,
      ivChange: item.iv != null && iv != null ? item.iv - iv : null,
      openInterestChange:
        item.openInterest != null && openInterest != null
          ? item.openInterest - openInterest
          : null,
    };
  });
}

/** Full chains with greeks for the wanted expiries, or the one nearest a month out. */
export async function optionsChain(
  symbol: string,
  wanted: string[],
): Promise<OptionsChainResponse> {
  const underlying = await openChain(symbol);
  const { pricing, upcoming, header } = underlying;
  const matching = upcoming.filter((item) => wanted.includes(dateOf(item)));
  const listed = upcoming.map((item) => ({
    at: item,
    expiry: dateOf(item),
    daysToExpiry: daysTo(dateOf(item), pricing.offset),
  }));
  const opening = defaultExpiry(listed)?.at;
  const chosen = (
    matching.length ? matching : opening === undefined ? [] : [opening]
  ).slice(0, MAX_CHAINS);
  const [analyses, earlier] = await Promise.all([
    loadExpiries(symbol, underlying, chosen),
    earlierChain(symbol, pricing.session),
  ]);
  const chains: ExpiryChain[] = [...analyses.values()].map(
    ({ stats, contracts }) => ({
      stats,
      contracts: compare(contracts, earlier),
    }),
  );
  if (!chains.length)
    throw new Error(`Option quotes for ${symbol} are unavailable.`);
  return {
    ...header,
    quoted: isQuoted(chains.flatMap((chain) => chain.contracts)),
    comparedWith: earlier?.date ?? null,
    expiries: listed.map(
      ({ expiry, daysToExpiry }): ExpiryRef => ({ expiry, daysToExpiry }),
    ),
    chains,
  };
}

const SMILE_POINTS = 60;
function thin(points: SmilePoint[], spot: number) {
  const near = points.filter(
    (point) => point.strike >= spot * 0.6 && point.strike <= spot * 1.4,
  );
  const step = Math.max(1, near.length / SMILE_POINTS);
  return near.filter(
    (_, index) => Math.floor(index / step) !== Math.floor((index - 1) / step),
  );
}

function topFlows(contracts: OptionContract[]) {
  const traded = contracts.filter((item) => (item.volume ?? 0) > 0);
  const byPremium = [...traded]
    .sort((a, b) => (b.premium ?? 0) - (a.premium ?? 0))
    .slice(0, 200);
  const byRatio = traded
    .filter((item) => (item.volume ?? 0) >= 100)
    .sort((a, b) => (b.ratio ?? Infinity) - (a.ratio ?? Infinity))
    .slice(0, 100);
  return {
    traded: traded.length,
    flows: [...new Set([...byPremium, ...byRatio])],
  };
}

function positioningOf(
  contracts: OptionContract[],
  analyses: Analyzed[],
  strikes: StrikeTotals[],
  pricing: Pricing,
): Positioning {
  const { spot } = pricing;
  const at = pricing.at * 1000;
  const inputs = (T: number) => ({
    spot,
    at,
    rate: pricing.rate(T),
    dividendYield: pricing.dividendYield ?? 0,
  });
  const byExpiry = analyses.map(({ T, stats, contracts: held }) => {
    const sum = { gamma: 0, vanna: 0, charm: 0 };
    for (const item of held) {
      const exposure = contractExposure(item, inputs(T));
      if (!exposure) continue;
      sum.gamma += exposure.gamma;
      sum.vanna += exposure.vanna;
      sum.charm += exposure.charm;
    }
    return { expiry: stats.expiry, daysToExpiry: stats.daysToExpiry, ...sum };
  });
  const profile = gammaProfile(contracts, inputs(0.25));
  const wall = (side: "callGamma" | "putGamma", above: boolean) =>
    strikes.reduce<StrikeTotals | null>(
      (best, row) =>
        row.strike >= spot === above &&
        Math.abs(row[side]) > Math.abs(best?.[side] ?? 0)
          ? row
          : best,
      null,
    )?.strike ?? null;
  return {
    gamma: total(byExpiry, (item) => item.gamma),
    vanna: total(byExpiry, (item) => item.vanna),
    charm: total(byExpiry, (item) => item.charm),
    flip: gammaFlip(profile, spot),
    callWall: wall("callGamma", true),
    putWall: wall("putGamma", false),
    profile,
    byExpiry,
  };
}

async function loadSurface(symbol: string): Promise<OptionsSurface> {
  const underlying = await openChain(symbol, SURFACE_TTL);
  const { header, upcoming, pricing } = underlying;
  const [loaded, earlier] = await Promise.all([
    loadExpiries(symbol, underlying, upcoming, SURFACE_TTL),
    earlierChain(symbol, pricing.session),
  ]);
  const analyses = [...loaded.values()];
  if (!analyses.length)
    throw new Error(`Option quotes for ${symbol} are unavailable.`);
  const { spot } = pricing;
  const contracts = compare(
    analyses.flatMap((item) => item.contracts),
    earlier,
  );
  const strikes = new Map<number, StrikeTotals>();
  const at = (strike: number) => {
    const existing = strikes.get(strike);
    if (existing) return existing;
    const row: StrikeTotals = {
      strike,
      callOpenInterest: 0,
      putOpenInterest: 0,
      callVolume: 0,
      putVolume: 0,
      callGamma: 0,
      putGamma: 0,
      callOpenInterestChange: 0,
      putOpenInterestChange: 0,
    };
    strikes.set(strike, row);
    return row;
  };
  for (const item of contracts) {
    const row = at(item.strike);
    if (item.side === "call") {
      row.callOpenInterest += item.openInterest ?? 0;
      row.callVolume += item.volume ?? 0;
      row.callOpenInterestChange += item.openInterestChange ?? 0;
    } else {
      row.putOpenInterest += item.openInterest ?? 0;
      row.putVolume += item.volume ?? 0;
      row.putOpenInterestChange += item.openInterestChange ?? 0;
    }
  }
  const exposures = gammaExposure(
    contracts.map((item) => ({
      side: item.side,
      strike: item.strike,
      openInterest: item.openInterest,
      gamma: item.greeks?.gamma ?? null,
    })),
    spot,
  );
  for (const item of exposures) {
    const row = at(item.strike);
    row.callGamma = item.call;
    row.putGamma = item.put;
  }
  const { flows, traded } = topFlows(contracts);
  const rows = [...strikes.values()].sort((a, b) => a.strike - b.strike);
  return {
    ...header,
    quoted: isQuoted(contracts),
    comparedWith: earlier?.date ?? null,
    terms: analyses.map((item) => item.stats),
    listed: upcoming.length,
    smiles: analyses.map((item) => ({
      expiry: item.stats.expiry,
      points: thin(item.smile, spot),
    })),
    strikes: rows,
    flows,
    openInterestChanges: contracts
      .filter((item) => item.openInterestChange)
      .sort(
        (a, b) =>
          Math.abs(b.openInterestChange ?? 0) -
          Math.abs(a.openInterestChange ?? 0),
      )
      .slice(0, 60),
    positioning: positioningOf(contracts, analyses, rows, pricing),
    tradedContracts: traded,
    iv30: constantMaturityIv(
      analyses.map((item) => ({
        days: item.stats.daysToExpiry,
        iv: item.stats.atmIv,
      })),
    ),
    maxPain: maxPain(contracts),
  };
}

/** Every expiry at once: term structure, smiles, strike totals and flows. */
export const optionsSurface = (symbol: string): Promise<OptionsSurface> =>
  remember({
    key: `options:surface:v2:${symbol}`,
    ttlMs: 180_000,
    schema: z.custom<OptionsSurface>(),
    load: () => loadSurface(symbol),
  });

export type EarningsMove = {
  date: string;
  expiry: string;
  straddleMovePercent: number | null;
  eventMovePercent: number | null;
  basis: string;
};

export type OptionsReport = OptionsHeader & {
  expiries: string[];
  analyses: Analysis[];
  earnings: EarningsMove | null;
  nextEarningsDate: string | null;
  asOf: string;
};

export type OptionsRequest = {
  symbol: string;
  expiry?: string;
  count: number;
  windowPercent: number;
  tableRows: number;
  earningsDate?: string | null;
};

export async function optionsReport(
  request: OptionsRequest,
): Promise<OptionsReport> {
  const underlying = await openChain(request.symbol);
  const { first, upcoming, header, pricing } = underlying;
  const { spot } = pricing;
  const now = Date.now() / 1000;
  const startAt = request.expiry
    ? Math.max(
        0,
        upcoming.findIndex((item) => dateOf(item) >= request.expiry!),
      )
    : 0;
  if (
    request.expiry &&
    !upcoming.some((item) => dateOf(item) >= request.expiry!)
  )
    throw new Error(`No expiry on or after ${request.expiry} is listed.`);
  const chosen = upcoming.slice(startAt, startAt + request.count);

  const quoteEarnings =
    first.quote?.earningsTimestampStart ?? first.quote?.earningsTimestamp;
  const earningsDate =
    request.earningsDate ??
    (positive(quoteEarnings) && quoteEarnings > now - 86400
      ? dateOf(quoteEarnings)
      : null);
  // First expiry strictly after the report date always contains the event,
  // whether the company reports before the open or after the close.
  const postIndex = earningsDate
    ? upcoming.findIndex((item) => dateOf(item) > earningsDate)
    : -1;
  const post = postIndex >= 0 ? upcoming[postIndex] : null;
  // An expiry on the report date itself may already contain a before-open move.
  const pre = earningsDate
    ? (upcoming.findLast((item) => dateOf(item) < earningsDate) ?? null)
    : null;

  const wanted = [
    ...new Set([...chosen, ...(post ? [post] : []), ...(pre ? [pre] : [])]),
  ];
  const loaded = await loadExpiries(request.symbol, underlying, wanted);

  const window = request.windowPercent / 100;
  const analysisFor = (expiration: number, rows: number): Analysis | null => {
    const result = loaded.get(expiration);
    return result
      ? {
          ...result.stats,
          T: result.T,
          strikes: strikeRows(result.contracts, spot, window, rows),
        }
      : null;
  };
  const analyses = chosen.flatMap((expiration, index) => {
    const result = analysisFor(expiration, index === 0 ? request.tableRows : 0);
    return result ? [result] : [];
  });
  if (!analyses.length)
    throw new Error(`Option quotes for ${request.symbol} are unavailable.`);

  let earnings: EarningsMove | null = null;
  if (earningsDate && post) {
    const after = analysisFor(post, 0);
    const before = pre ? analysisFor(pre, 0) : null;
    if (after) {
      let eventMovePercent: number | null = null;
      if (before?.atmIv != null && after.atmIv != null && before.T > 0) {
        const variance =
          after.atmIv ** 2 * after.T - before.atmIv ** 2 * before.T;
        // E|move| = sigma * sqrt(2/pi) for a normal move.
        if (variance > 0)
          eventMovePercent = Math.sqrt(variance) * Math.sqrt(2 / Math.PI) * 100;
      }
      earnings = {
        date: earningsDate,
        expiry: after.expiry,
        straddleMovePercent: after.impliedMovePercent,
        eventMovePercent,
        basis: before
          ? `eventMovePercent isolates the report from forward variance between the ${before.expiry} and ${after.expiry} ATM IVs; straddleMovePercent is the raw ${after.expiry} ATM straddle and includes ordinary days before expiry`
          : `no earlier expiry is listed, so only the raw ${after.expiry} straddle (which includes ordinary days before expiry) is available`,
      };
    }
  }

  return {
    ...header,
    quoted: isQuoted(
      [...loaded.values()].flatMap((result) => result.contracts),
    ),
    comparedWith: null,
    expiries: upcoming.map(dateOf),
    analyses,
    earnings,
    nextEarningsDate: earningsDate,
    asOf: new Date().toISOString(),
  };
}
