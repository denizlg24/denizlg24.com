import { z } from "zod";
import { sleep } from "../../../archive/util";
import { yahooAuthedJson } from "../../yahoo/http";
import { AltUnavailable } from "../types";

const num = z.number().optional().catch(undefined);
const contractSchema = z.object({
  contractSymbol: z.string().optional().catch(undefined),
  strike: num,
  lastPrice: num,
  bid: num,
  ask: num,
  volume: num,
  openInterest: num,
  lastTradeDate: num,
});
export type RawContract = z.infer<typeof contractSchema>;

const chainSchema = z.object({
  optionChain: z.object({
    result: z.array(
      z.object({
        expirationDates: z.array(z.number()).optional(),
        quote: z
          .object({ regularMarketPrice: num, regularMarketTime: num })
          .optional(),
        options: z
          .array(
            z.object({
              expirationDate: z.number(),
              calls: z.array(contractSchema).optional(),
              puts: z.array(contractSchema).optional(),
            }),
          )
          .optional(),
      }),
    ),
  }),
});

export type Expiry = {
  expiration: number;
  calls: RawContract[];
  puts: RawContract[];
};
export type Chain = {
  spot: number;
  /** Unix seconds of the price the chain is quoted against. */
  asOf: number;
  /** Upcoming expiries, unix seconds at midnight UTC. */
  expirations: number[];
  set: Expiry | null;
};

/** Yahoo stamps an expiry at midnight UTC; the contracts die at the New York close. */
export const SETTLEMENT_OFFSET = 21 * 3600;

const GAP_MS = 120;
let nextSlot = 0;

export async function fetchChain(
  symbol: string,
  expiration?: number,
): Promise<Chain> {
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + GAP_MS;
  if (slot > now) await sleep(slot - now);
  const listed = symbol === "^GSPC" ? "^SPX" : symbol;
  const body = chainSchema.parse(
    await yahooAuthedJson(
      `/v7/finance/options/${encodeURIComponent(listed)}`,
      expiration === undefined ? {} : { date: String(expiration) },
    ),
  );
  const result = body.optionChain.result[0];
  const spot = result?.quote?.regularMarketPrice;
  const asOf = result?.quote?.regularMarketTime;
  if (!result || !spot || !asOf || !result.expirationDates?.length)
    throw new AltUnavailable(`No listed options for ${symbol}.`, 404, false);
  const set = result.options?.[0];
  return {
    spot,
    asOf,
    expirations: result.expirationDates
      .filter((date) => date + SETTLEMENT_OFFSET > asOf)
      .sort((a, b) => a - b),
    set: set
      ? {
          expiration: set.expirationDate,
          calls: set.calls ?? [],
          puts: set.puts ?? [],
        }
      : null,
  };
}
