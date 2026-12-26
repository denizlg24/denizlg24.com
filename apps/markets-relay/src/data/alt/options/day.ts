import { z } from "zod";
import { dataSql } from "../../store";
import { yahooJson } from "../../yahoo/http";
import { newYorkDate } from "../market-time";
import { type Chain, type Expiry, fetchChain, type RawContract } from "./chain";
import {
  atmIv,
  contractIv,
  deltaGamma,
  ivAtDelta,
  ivAtTenor,
  type Side,
  yearsTo,
} from "./math";

/** Horizons the archive keeps, calendar days. */
export const tenors = [7, 14, 30, 60, 90, 120, 180, 365] as const;
const skewTenors = [30, 90] as const;
const MAX_YEARS = 2.2;

const nullable = z.number().nullable();
export const optionDaySchema = z.object({
  date: z.string(),
  spot: z.number(),
  /** Fractions by calendar days: `iv["30"]`. */
  iv: z.record(z.string(), nullable),
  /** 25-delta call IV less 25-delta put IV, by calendar days. */
  skew: z.record(z.string(), nullable),
  callVolume: z.number(),
  putVolume: z.number(),
  callOpenInterest: z.number(),
  putOpenInterest: z.number(),
  callPremium: z.number(),
  putPremium: z.number(),
  /** Currency of shares per 1% move if dealers are long calls and short puts. */
  gamma: z.number(),
  /** Annualised close-to-close, fractions. */
  rv20: nullable,
  rv30: nullable,
});
export type OptionDay = z.infer<typeof optionDaySchema>;

/** `[strike, open interest, volume, iv, price]` */
export const contractRowSchema = z.tuple([
  z.number(),
  nullable,
  nullable,
  nullable,
  nullable,
]);
export type ContractRow = z.infer<typeof contractRowSchema>;
export const contractsSchema = z.record(
  z.string(),
  z.object({ c: z.array(contractRowSchema), p: z.array(contractRowSchema) }),
);
export type DayContracts = z.infer<typeof contractsSchema>;

const expiryOf = (expiration: number) =>
  new Date(expiration * 1000).toISOString().slice(0, 10);
const tidy = (value: number, digits: number) => Number(value.toFixed(digits));

function priceOf(raw: RawContract) {
  const { bid, ask, lastPrice } = raw;
  const price = bid && ask && ask >= bid ? (bid + ask) / 2 : lastPrice;
  return price ? tidy(price, 3) : null;
}

export function summarise(
  chain: Chain,
  sets: Expiry[],
  realised: { rv20: number | null; rv30: number | null },
): { day: OptionDay; contracts: DayContracts } {
  const session = newYorkDate(new Date(chain.asOf * 1000));
  const contracts: DayContracts = {};
  const atm: { T: number; iv: number }[] = [];
  const risk: { T: number; iv: number }[] = [];
  const puts: { T: number; iv: number }[] = [];
  const total = {
    callVolume: 0,
    putVolume: 0,
    callOpenInterest: 0,
    putOpenInterest: 0,
    callPremium: 0,
    putPremium: 0,
    gamma: 0,
  };
  for (const set of sets) {
    const T = yearsTo(set.expiration, chain.asOf);
    const wings: Record<Side, { strike: number; iv: number; delta: number }[]> =
      { call: [], put: [] };
    const read = (side: Side, raws: RawContract[]) =>
      raws.flatMap((raw): ContractRow[] => {
        if (!raw.strike) return [];
        const iv = contractIv(side, raw, chain, T);
        const greek = iv
          ? deltaGamma(side, chain.spot, raw.strike, iv, T)
          : null;
        const traded =
          raw.lastTradeDate != null &&
          newYorkDate(new Date(raw.lastTradeDate * 1000)) === session;
        // Yahoo keeps an untraded contract's volume from its last active day.
        const volume = traded ? (raw.volume ?? 0) : 0;
        const open = raw.openInterest ?? null;
        total[side === "call" ? "callVolume" : "putVolume"] += volume;
        total[side === "call" ? "callOpenInterest" : "putOpenInterest"] +=
          open ?? 0;
        total[side === "call" ? "callPremium" : "putPremium"] +=
          volume * (raw.lastPrice ?? 0) * 100;
        const outside =
          side === "call" ? raw.strike >= chain.spot : raw.strike < chain.spot;
        if (iv && greek && outside)
          wings[side].push({ strike: raw.strike, iv, delta: greek.delta });
        if (greek && open)
          total.gamma +=
            (side === "call" ? 1 : -1) *
            greek.gamma *
            open *
            100 *
            chain.spot ** 2 *
            0.01;
        return [
          [
            raw.strike,
            open,
            volume,
            iv == null ? null : tidy(iv, 4),
            priceOf(raw),
          ],
        ];
      });
    contracts[expiryOf(set.expiration)] = {
      c: read("call", set.calls),
      p: read("put", set.puts),
    };
    const middle = atmIv(chain, set);
    if (middle != null && T >= 1 / 365) atm.push({ T, iv: middle });
    const call = ivAtDelta(wings.call, 0.25);
    const put = ivAtDelta(wings.put, -0.25);
    if (call != null && put != null && T >= 5 / 365) {
      risk.push({ T, iv: call });
      puts.push({ T, iv: put });
    }
  }
  const skewAt = (days: number) => {
    const call = ivAtTenor(risk, days);
    const put = ivAtTenor(puts, days);
    return call != null && put != null ? tidy(call - put, 4) : null;
  };
  return {
    contracts,
    day: {
      date: session,
      spot: chain.spot,
      iv: Object.fromEntries(
        tenors.map((days) => {
          // A contract about to settle prices gamma, not a month of volatility.
          const usable =
            days >= 30 ? atm.filter((point) => point.T >= 5 / 365) : atm;
          const iv = ivAtTenor(usable, days);
          return [String(days), iv == null ? null : tidy(iv, 4)];
        }),
      ),
      skew: Object.fromEntries(
        skewTenors.map((days) => [String(days), skewAt(days)]),
      ),
      ...total,
      callPremium: Math.round(total.callPremium),
      putPremium: Math.round(total.putPremium),
      gamma: Math.round(total.gamma),
      ...realised,
    },
  };
}

const chartSchema = z.object({
  chart: z.object({
    result: z.array(
      z.object({
        indicators: z.object({
          adjclose: z
            .array(z.object({ adjclose: z.array(nullable) }))
            .optional(),
          quote: z.array(z.object({ close: z.array(nullable).optional() })),
        }),
      }),
    ),
  }),
});

/** Annualised standard deviation of the last `window` daily log returns. */
export function realisedVolatility(closes: number[], window: number) {
  const used = closes.slice(-(window + 1));
  if (used.length < window + 1) return null;
  const returns = used
    .slice(1)
    .map((close, index) => Math.log(close / (used[index] ?? close)));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return tidy(Math.sqrt(variance * 252), 4);
}

async function realised(symbol: string) {
  try {
    const body = chartSchema.parse(
      await yahooJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        range: "3mo",
        interval: "1d",
      }),
    );
    const indicators = body.chart.result[0]?.indicators;
    const closes = (
      indicators?.adjclose?.[0]?.adjclose ??
      indicators?.quote[0]?.close ??
      []
    ).filter((close): close is number => close != null && close > 0);
    return {
      rv20: realisedVolatility(closes, 20),
      rv30: realisedVolatility(closes, 30),
    };
  } catch {
    return { rv20: null, rv30: null };
  }
}

/** Reads every listed expiry of one underlying. */
export async function readDay(symbol: string) {
  const first = await fetchChain(symbol);
  const sets: Expiry[] = [];
  for (const expiration of first.expirations) {
    if (yearsTo(expiration, first.asOf) > MAX_YEARS) break;
    const set =
      first.set?.expiration === expiration
        ? first.set
        : (await fetchChain(symbol, expiration)).set;
    if (set) sets.push(set);
  }
  return summarise(first, sets, await realised(symbol));
}

const memory = new Map<
  string,
  Map<string, { day: OptionDay; contracts: DayContracts }>
>();

export async function saveDay(
  symbol: string,
  value: { day: OptionDay; contracts: DayContracts },
) {
  const sql = dataSql();
  if (!sql) {
    const days = memory.get(symbol) ?? new Map();
    days.set(value.day.date, value);
    memory.set(symbol, days);
    return;
  }
  const summary = JSON.stringify(value.day);
  const contracts = JSON.stringify(value.contracts);
  await sql`
    INSERT INTO option_days (symbol, day, summary, contracts)
    VALUES (${symbol}, ${value.day.date}::text::date,
      ${summary}::text::jsonb, ${contracts}::text::jsonb)
    ON CONFLICT (symbol, day) DO NOTHING`;
}

const parseDays = (rows: { summary: unknown }[]) =>
  rows.flatMap(({ summary }) => {
    const parsed = optionDaySchema.safeParse(summary);
    return parsed.success ? [parsed.data] : [];
  });

/** Archived sessions of one underlying, oldest first. */
export async function optionDays(
  symbol: string,
  since: string,
): Promise<OptionDay[]> {
  const sql = dataSql();
  if (!sql)
    return [...(memory.get(symbol)?.values() ?? [])]
      .map((entry) => entry.day)
      .filter((day) => day.date >= since)
      .sort((a, b) => a.date.localeCompare(b.date));
  return parseDays(
    await sql<{ summary: unknown }[]>`
      SELECT summary FROM option_days
      WHERE symbol = ${symbol} AND day >= ${since}::text::date ORDER BY day`,
  );
}

/** Every underlying's archived sessions since a date, for the market-wide board. */
export async function allOptionDays(
  since: string,
): Promise<Map<string, OptionDay[]>> {
  const sql = dataSql();
  const out = new Map<string, OptionDay[]>();
  if (!sql) {
    for (const symbol of memory.keys())
      out.set(symbol, await optionDays(symbol, since));
    return out;
  }
  const rows = await sql<{ symbol: string; summary: unknown }[]>`
    SELECT symbol, summary FROM option_days
    WHERE day >= ${since}::text::date ORDER BY day`;
  for (const row of rows) {
    const [day] = parseDays([row]);
    if (day) out.set(row.symbol, [...(out.get(row.symbol) ?? []), day]);
  }
  return out;
}

/** Contracts as archived on the last session before `before`. */
export async function contractsBefore(
  symbol: string,
  before: string,
): Promise<{ date: string; contracts: DayContracts } | null> {
  const sql = dataSql();
  if (!sql) {
    const found = [...(memory.get(symbol)?.values() ?? [])]
      .filter((entry) => entry.day.date < before)
      .sort((a, b) => a.day.date.localeCompare(b.day.date))
      .at(-1);
    return found ? { date: found.day.date, contracts: found.contracts } : null;
  }
  const [row] = await sql<{ day: string; contracts: unknown }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, contracts FROM option_days
    WHERE symbol = ${symbol} AND day < ${before}::text::date
      AND contracts IS NOT NULL
    ORDER BY day DESC LIMIT 1`;
  const parsed = contractsSchema.safeParse(row?.contracts);
  return row && parsed.success
    ? { date: row.day, contracts: parsed.data }
    : null;
}

const CONTRACT_DAYS = 400;

/** Whole chains are kept a little over a year; the daily summaries stay. */
export async function trimContracts() {
  const sql = dataSql();
  if (!sql) return;
  await sql`
    UPDATE option_days SET contracts = NULL
    WHERE contracts IS NOT NULL
      AND day < current_date - ${CONTRACT_DAYS}::integer`;
}
