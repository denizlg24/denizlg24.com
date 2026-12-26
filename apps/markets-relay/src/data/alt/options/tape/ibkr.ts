import { z } from "zod";
import { readWorker } from "../../../local";
import { AltUnavailable } from "../../types";
import type { Fill } from "./types";

/**
 * Trades of single contracts from the owner's IBKR login, read by the Python
 * worker (`python/ibkr.py`). Market data there is licensed to that login only.
 */
export const ibkrConfigured = () => Boolean(process.env.IBKR_GATEWAY);

const page = z.object({
  run: z.string(),
  fills: z.array(
    z.object({
      ms: z.number(),
      sequence: z.number(),
      size: z.number(),
      exchange: z.string(),
      price: z.number(),
      bid: z.number(),
      ask: z.number(),
      aggressor: z.enum(["buy", "sell", "mid"]).nullable(),
      averaged: z.boolean(),
      condition: z.string(),
    }),
  ),
  next: z.number(),
  more: z.boolean(),
  coveredFrom: z.number().nullable(),
  coveredTo: z.number().nullable(),
  filled: z.boolean(),
  complete: z.boolean(),
  live: z.boolean(),
  notice: z.string().nullable(),
});
export type IbkrPage = z.infer<typeof page>;

const failure = z.object({ detail: z.string() });

export async function ibkrFills(query: {
  symbol: string;
  contract: string;
  session: string;
  run: string;
  after: number;
}): Promise<IbkrPage> {
  const response = await readWorker("/internal/option-fills", query);
  const body: unknown = await response?.json().catch(() => null);
  if (!response?.ok) {
    const parsed = failure.safeParse(body);
    throw new AltUnavailable(
      parsed.success
        ? `${parsed.data.detail}.`
        : "IBKR trades are unavailable.",
      response?.status === 503 || response?.status === 404
        ? response.status
        : 502,
    );
  }
  const parsed = page.safeParse(body);
  if (!parsed.success)
    throw new AltUnavailable("The markets worker sent unexpected trades.");
  return parsed.data;
}

const venues = new Map<string, number>();
/** Exchanges come as names here; only telling them apart matters. */
function venue(name: string) {
  const known = venues.get(name) ?? venues.size + 1;
  venues.set(name, known);
  return known;
}

/**
 * IBKR passes on OPRA's message types (Binary Data Recipient Specification,
 * category a). They become the ThetaData codes `classify.ts` knows; the first
 * match wins and anything else is an ordinary trade.
 */
const conditions: [letters: string, code: number][] = [
  ["ACEG", 40],
  ["fghijklmnopqrstu", 130],
  ["b", 126],
  ["d", 128],
  ["S", 95],
  ["BDFH", 5],
];
const LATE = 5;
const conditionOf = (text: string) =>
  conditions.find(([letters]) =>
    [...text].some((letter) => letters.includes(letter)),
  )?.[1] ?? 0;

export function toFill(
  fill: IbkrPage["fills"][number],
  contract: Pick<Fill, "contract" | "side" | "strike" | "expiry">,
): Fill {
  const condition = conditionOf(fill.condition);
  return {
    ...fill,
    ...contract,
    exchange: venue(fill.exchange),
    condition,
    /** A trade reported late met some earlier quote. */
    aggressor: condition === LATE ? null : fill.aggressor,
  };
}
