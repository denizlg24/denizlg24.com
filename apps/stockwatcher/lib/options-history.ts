import "server-only";
import { z } from "zod";
import {
  DEFAULT_RATE,
  greeks,
  impliedVol,
  type OptionSide,
  treasuryRate,
} from "./greeks";
import { history } from "./market";
import { contractPrice } from "./option-strategy";
import { latestCurve, NoOptions, optionsChain } from "./options";
import { yearsToExpiry } from "./options-analytics";
import type { ContractHistory, ExpiryHistory } from "./options-types";
import { mapLimit } from "./pool";
import { remember } from "./redis";

const HOUR_MS = 3_600_000;
const isoDay = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);
/** 16:00 New York on a date, near enough for a daily close. */
const closeOf = (date: string) => Date.parse(`${date}T21:00:00Z`);

/** `AAPL270115C00270000`: root, date, side, strike in thousandths. */
export const contractPattern =
  /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

function parseContract(contract: string) {
  const match = contractPattern.exec(contract);
  if (!match) return null;
  const [, , year, month, day, letter, strike] = match;
  const side: OptionSide = letter === "C" ? "call" : "put";
  return {
    expiry: `20${year}-${month}-${day}`,
    side,
    strike: Number(strike) / 1000,
  };
}

async function inputsFor(symbol: string) {
  const [prices, curve] = await Promise.all([
    history(symbol, 1, "1d", { adjusted: false }),
    latestCurve(),
  ]);
  return {
    spots: new Map(
      prices.points.map((point) => [isoDay(point.time), point.close]),
    ),
    rate: (T: number) =>
      (curve ? treasuryRate(curve.yields, T) : null) ?? DEFAULT_RATE,
  };
}
type Inputs = Awaited<ReturnType<typeof inputsFor>>;

type Daily = ContractHistory["points"][number];

/** Daily bars of one contract, with the volatility each close implies. */
async function contractDays(
  contract: string,
  { spots, rate }: Inputs,
  dividendYield: number,
): Promise<Daily[]> {
  const parsed = parseContract(contract);
  if (!parsed) return [];
  const { side, strike, expiry } = parsed;
  const bars = await history(contract, 1, "1d", { adjusted: false });
  return bars.points.map((bar) => {
    const date = isoDay(bar.time);
    const spot = spots.get(date) ?? null;
    const T = yearsToExpiry(expiry, closeOf(date));
    // A day without a trade repeats an older price against a newer spot.
    const iv =
      spot == null || !bar.volume
        ? null
        : impliedVol(side, bar.close, spot, strike, T, rate(T), dividendYield);
    return {
      date,
      price: bar.close,
      volume: bar.volume,
      spot,
      iv,
      delta:
        spot == null
          ? null
          : (greeks(side, spot, strike, iv, T, rate(T), dividendYield)?.delta ??
            null),
    };
  });
}

/** A listed contract over the past year. */
export const contractHistory = (
  symbol: string,
  contract: string,
): Promise<ContractHistory> =>
  remember({
    key: `options:contract:v1:${contract}`,
    ttlMs: HOUR_MS,
    schema: z.custom<ContractHistory>(),
    load: async () => {
      const [inputs, chain] = await Promise.all([
        inputsFor(symbol),
        optionsChain(symbol, []).catch(() => null),
      ]);
      const points = await contractDays(
        contract,
        inputs,
        chain?.dividendYield ?? 0,
      );
      if (!points.length) throw new NoOptions(`${symbol} contract ${contract}`);
      return { symbol, contract, points };
    },
  });

const STRIKES = 14;

/** Interpolated between the strikes around `price`; null outside them. */
function ivAt(points: { strike: number; iv: number }[], price: number) {
  const upper = points.findIndex((point) => point.strike >= price);
  if (upper < 0) return null;
  if (points[upper].strike === price) return points[upper].iv;
  if (upper === 0) return null;
  const a = points[upper - 1];
  const b = points[upper];
  return a.iv + ((b.iv - a.iv) * (price - a.strike)) / (b.strike - a.strike);
}

/**
 * At-the-money volatility of one expiry over the past year, rebuilt from the
 * daily trades of the strikes the underlying has crossed since. Each day uses
 * the out-of-the-money contract at a strike: the other is mostly intrinsic
 * value and implies nothing reliable.
 */
export const expiryHistory = (
  symbol: string,
  expiry: string,
): Promise<ExpiryHistory> =>
  remember({
    key: `options:expiry-history:v1:${symbol}:${expiry}`,
    ttlMs: 6 * HOUR_MS,
    schema: z.custom<ExpiryHistory>(),
    load: async () => {
      const [inputs, chain] = await Promise.all([
        inputsFor(symbol),
        optionsChain(symbol, [expiry]),
      ]);
      const listed = chain.chains.find((item) => item.stats.expiry === expiry);
      if (!listed) throw new NoOptions(`${symbol} on ${expiry}`);
      const closes = [...inputs.spots.values()];
      const low = Math.min(...closes, chain.spot) * 0.94;
      const high = Math.max(...closes, chain.spot) * 1.06;
      const inRange = listed.contracts.filter(
        (item) =>
          item.strike >= low &&
          item.strike <= high &&
          contractPrice(item) != null,
      );
      // The most held strike in each band trades most days; the rest leave gaps.
      const band = (high - low) / STRIKES;
      const chosen = [
        ...inRange
          .reduce((best, item) => {
            const key = `${Math.floor((item.strike - low) / band)}`;
            const held = best.get(key);
            const open = inRange
              .filter((other) => other.strike === item.strike)
              .reduce((sum, other) => sum + (other.openInterest ?? 0), 0);
            if (!held || open > held.open)
              best.set(key, { strike: item.strike, open });
            return best;
          }, new Map<string, { strike: number; open: number }>())
          .values(),
      ].map((item) => item.strike);
      const contracts = listed.contracts.filter((item) =>
        chosen.includes(item.strike),
      );
      const series = await mapLimit(contracts, 6, async (item) => ({
        side: item.side,
        strike: item.strike,
        days: await contractDays(
          item.contract,
          inputs,
          chain.dividendYield ?? 0,
        ).catch(() => []),
      }));
      const byDate = new Map<string, { strike: number; iv: number }[]>();
      for (const { side, strike, days } of series)
        for (const { date, spot, iv } of days) {
          if (iv == null || spot == null || iv > 3) continue;
          if (side === "call" ? strike < spot : strike >= spot) continue;
          byDate.set(date, [...(byDate.get(date) ?? []), { strike, iv }]);
        }
      const points = [...byDate]
        .flatMap(([date, quotes]) => {
          const spot = inputs.spots.get(date);
          const smile = quotes.toSorted((a, b) => a.strike - b.strike);
          const iv = spot == null ? null : ivAt(smile, spot);
          if (spot == null || iv == null) return [];
          const down = ivAt(smile, spot * 0.95);
          const up = ivAt(smile, spot * 1.05);
          return [
            {
              date,
              spot,
              iv,
              skew: down != null && up != null ? down - up : null,
            },
          ];
        })
        .sort((a, b) => a.date.localeCompare(b.date));
      return { symbol, expiry, points };
    },
  });
