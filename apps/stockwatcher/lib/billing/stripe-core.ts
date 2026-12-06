/**
 * Pure Stripe billing helpers: no client, no database, so they are unit
 * tested directly. `stripe.ts`, the webhook and the portal build on them.
 */
import { z } from "zod";

export type CreditPack = {
  /** The Stripe Price id; checkout sells exactly this price. */
  id: string;
  productId: string;
  name: string;
  description: string | null;
  credits: number;
  priceAmount: number;
  currency: string;
};

export const packSchema = z.object({
  id: z.string(),
  productId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  credits: z.number(),
  priceAmount: z.number(),
  currency: z.string(),
});

/** A positive whole number of credits from `metadata.credits`, or null. */
export const packCredits = (
  metadata: Record<string, unknown> | null | undefined,
) => {
  const raw = metadata?.credits;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  if (typeof raw === "string" && !/^\s*\d+\s*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** The parts of a Stripe Price (with its product expanded) packs are read from. */
export type PriceLike = {
  id: string;
  active: boolean;
  type: string;
  unit_amount: number | null;
  currency: string;
  metadata?: Record<string, string> | null;
  product:
    | string
    | {
        id: string;
        active?: boolean;
        deleted?: boolean;
        name?: string;
        description?: string | null;
        metadata?: Record<string, string> | null;
      };
};

/**
 * One-time, active, fixed-amount prices on an active product carrying
 * `metadata.credits` (the price's own metadata wins), cheapest first. A
 * product with several qualifying prices offers only its cheapest.
 */
export function packsFromPrices(prices: readonly PriceLike[]): CreditPack[] {
  const byProduct = new Map<string, CreditPack>();
  for (const price of prices) {
    const product = price.product;
    if (typeof product === "string" || product.deleted || !product.active)
      continue;
    if (!price.active || price.type !== "one_time") continue;
    if (price.unit_amount === null || price.unit_amount < 0) continue;
    const credits =
      packCredits(price.metadata) ?? packCredits(product.metadata);
    if (!credits) continue;
    const pack: CreditPack = {
      id: price.id,
      productId: product.id,
      name: product.name ?? `${credits} credits`,
      description: product.description ?? null,
      credits,
      priceAmount: price.unit_amount,
      currency: price.currency,
    };
    const existing = byProduct.get(product.id);
    if (!existing || existing.priceAmount > pack.priceAmount)
      byProduct.set(product.id, pack);
  }
  return [...byProduct.values()].sort(
    (a, b) => a.priceAmount - b.priceAmount || a.credits - b.credits,
  );
}

/**
 * Credits (in millicredits) a refund takes back in total: the pack's share
 * that the refunded amount is of the charged amount, capped at the pack.
 * A charge for nothing (a full promotion code) has nothing to refund.
 */
export function refundTargetMc(
  packMc: number,
  amountRefunded: number,
  amount: number,
) {
  if (amount <= 0 || amountRefunded <= 0) return 0;
  return Math.round((packMc * Math.min(amountRefunded, amount)) / amount);
}

/** Customer id on a Stripe object, whether it was expanded or not. */
export const customerOf = (
  value: string | { id: string } | null | undefined,
) => (typeof value === "string" ? value : (value?.id ?? null));

/** True only when the object belongs to the signed-in user's customer. */
export const ownedBy = (
  value: string | { id: string } | null | undefined,
  customerId: string,
) => customerOf(value) === customerId;

// Inputs. Every id is shape-checked before it reaches Stripe. Ids may carry
// underscores after the prefix: Checkout Sessions are `cs_test_…`/`cs_live_…`,
// and a session id refused here made every post-checkout poll fail (a 100%
// promotion code read as "did not complete" while the webhook had granted).
export const stripeId = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_]{6,250}$`));

export const checkoutInput = z.object({ priceId: stripeId("price") });
export const sessionInput = z.object({ id: stripeId("cs") });
export const paymentMethodInput = z.object({ id: stripeId("pm") });
export const invoiceInput = z.object({ id: stripeId("in") });
export const makeDefaultInput = z.object({ default: z.literal(true) });
export const removeCardInput = z.object({
  confirmDefault: z.boolean().default(false),
});

const optionalLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null)
    .nullable()
    .optional();

/** Name, email, phone and address on the Stripe customer, edited in place. */
export const detailsInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().max(254),
  phone: z
    .string()
    .trim()
    .max(32)
    .regex(/^[+0-9 ()\-.]*$/)
    .transform((value) => value || null)
    .nullable()
    .optional(),
  address: z.object({
    line1: z.string().trim().min(1).max(200),
    line2: optionalLine(200),
    city: z.string().trim().min(1).max(100),
    postal_code: optionalLine(20),
    state: optionalLine(100),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/)
      .transform((value) => value.toUpperCase()),
  }),
});
export type DetailsInput = z.infer<typeof detailsInput>;

export const cardSchema = z.object({
  id: z.string(),
  brand: z.string(),
  last4: z.string(),
  expMonth: z.number(),
  expYear: z.number(),
  isDefault: z.boolean(),
});
export type Card = z.infer<typeof cardSchema>;

export const billingDetailsSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z
    .object({
      line1: z.string().nullable(),
      line2: z.string().nullable(),
      city: z.string().nullable(),
      postal_code: z.string().nullable(),
      state: z.string().nullable(),
      country: z.string().nullable(),
    })
    .nullable(),
});
export type BillingDetails = z.infer<typeof billingDetailsSchema>;

/** Cards and billing details of one customer, as cached and served. */
export const portalSummarySchema = z.object({
  cards: z.array(cardSchema),
  details: billingDetailsSchema,
});
export type PortalSummary = z.infer<typeof portalSummarySchema>;

/** Ledger ref for a paid Checkout Session; one grant per session. */
export const sessionRef = (sessionId: string) => `stripe:session:${sessionId}`;
/** Ledger ref per cumulative refunded amount, so each growth is applied once. */
export const refundRef = (sessionId: string, amountRefunded: number) =>
  `stripe:refund:${sessionId}:${amountRefunded}`;
/** Ledger ref for a chargeback's withdrawal or reinstatement; once each. */
export const disputeRef = (disputeId: string, reinstated: boolean) =>
  `stripe:dispute:${disputeId}:${reinstated ? "reinstated" : "withdrawn"}`;

/**
 * True for an https URL on a Stripe host (`pay.stripe.com`, `files.stripe.com`,
 * …). The invoice route fetches only these, so a tampered `invoice_pdf` can
 * never point the server at anything else.
 */
export function stripeFileUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com"))
    );
  } catch {
    return false;
  }
}

/**
 * Fetches a Stripe file, following at most `maxRedirects` redirects by hand
 * and checking every hop with `stripeFileUrl` before requesting it, so a
 * redirect can never make the server contact another host. Null when a hop
 * leaves Stripe, a redirect has no usable `Location`, or there are too many.
 */
export async function fetchStripeFile(
  url: string,
  init: { signal?: AbortSignal } = {},
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
  maxRedirects = 3,
): Promise<Response | null> {
  let next = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!stripeFileUrl(next)) return null;
    const response = await fetcher(next, {
      ...init,
      redirect: "manual",
      cache: "no-store",
    });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) return null;
    try {
      next = new URL(location, next).toString();
    } catch {
      return null;
    }
  }
  return null;
}

/** A Stripe error for an object that does not exist, optionally for one parameter. */
export function stripeMissing(error: unknown, param?: string) {
  if (!error || typeof error !== "object") return false;
  const { code, param: field } = error as { code?: unknown; param?: unknown };
  return code === "resource_missing" && (!param || field === param);
}
