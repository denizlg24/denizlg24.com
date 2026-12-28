/** Billing arithmetic and rules, with no client and no database. */
import { z } from "zod";

import { CREDITS_KEY } from "./packs";
import { type Pack, PER_CREDIT } from "./types";

/** US dollars into thousandths of a credit, in our favour by less than one. */
export function chargeFor(dollars: number, markup: number): number {
  const exact = dollars * markup * 100 * PER_CREDIT;
  if (exact <= 0) return 0;
  // 0.07 dollars comes to 7000.000000000001, which is not a reason for 7001.
  return Math.max(1, Math.ceil(exact - 1e-6));
}

/** A whole number of credits sold, or null when a thing is not ours. */
export function creditsIn(
  metadata: Record<string, string> | null | undefined,
): number | null {
  const value = metadata?.[CREDITS_KEY];
  if (!value || !/^\d{1,9}$/.test(value)) return null;
  return Number(value) || null;
}

export interface PriceLike {
  id: string;
  active: boolean;
  type: string;
  unit_amount: number | null;
  currency: string;
  product:
    | string
    | {
        id: string;
        /** Missing on a deleted one. */
        active?: boolean;
        metadata?: Record<string, string>;
      };
}

/** What can be bought, cheapest first; one price for each product. */
export function packsFrom(prices: readonly PriceLike[]): Pack[] {
  const found = new Map<string, Pack>();
  for (const { id, active, type, unit_amount, currency, product } of prices) {
    if (typeof product === "string" || !product.active) continue;
    if (!active || type !== "one_time" || !unit_amount) continue;
    const credits = creditsIn(product.metadata);
    if (!credits) continue;
    const other = found.get(product.id);
    if (!other || other.amount > unit_amount)
      found.set(product.id, { id, credits, amount: unit_amount, currency });
  }
  return [...found.values()].sort((a, b) => a.amount - b.amount);
}

/** The share of a pack that a refund takes back, in all. */
export function refundShare(
  pack: number,
  refunded: number,
  charged: number,
): number {
  if (charged <= 0 || refunded <= 0) return 0;
  return Math.round((pack * Math.min(refunded, charged)) / charged);
}

// `cs_test_…` and `cs_live_…` have an underscore after the prefix as well.
const stripeId = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_]{6,250}$`));
export const priceIdSchema = stripeId("price");
export const sessionIdSchema = stripeId("cs");

export const sessionRef = (session: string): string => `session:${session}`;

const costSchema = z.object({
  gateway: z.object({
    cost: z.coerce.number().optional().catch(undefined),
    marketCost: z.coerce.number().optional().catch(undefined),
  }),
});

export interface Usage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
}

/**
 * What an answer cost in US dollars: what the gateway says, else its tokens at
 * list price. `cost` is zero when our own provider key paid, so the market
 * price counts too, or those answers would be free.
 */
export function costOf(
  metadata: unknown,
  usage: Usage,
  rates: { input: number; output: number },
): number {
  const parsed = costSchema.safeParse(metadata);
  const { cost = 0, marketCost = 0 } = parsed.success
    ? parsed.data.gateway
    : {};
  const told = Math.max(cost, marketCost);
  return told > 0
    ? told
    : (usage.inputTokens ?? 0) * rates.input +
        (usage.outputTokens ?? 0) * rates.output;
}
