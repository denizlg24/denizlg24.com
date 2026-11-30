import "server-only";
import Stripe from "stripe";
import { z } from "zod";
import { remember } from "../redis";
import { forgetCustomer, saveCustomerId, storedCustomerId } from "./customers";
import {
  type CreditPack,
  type PriceLike,
  packSchema,
  packsFromPrices,
  stripeMissing,
} from "./stripe-core";

export type { CreditPack } from "./stripe-core";

/** Purchases need the secret key, the webhook secret and the browser's key. */
export const stripeReady = () =>
  Boolean(
    process.env.STRIPE_SECRET_KEY &&
      process.env.STRIPE_WEBHOOK_SECRET &&
      publishableKey(),
  );

export const publishableKey = () =>
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ||
  process.env.STRIPE_PUBLISHABLE_KEY ||
  null;

let client: Stripe | undefined;
export function stripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Stripe is not configured.");
  client ??= new Stripe(key, {
    maxNetworkRetries: 2,
    timeout: 15_000,
    appInfo: { name: "Stockwatcher" },
  });
  return client;
}

/** Active one-time prices whose product carries `metadata.credits`, cheapest first. */
export const creditPacks = (): Promise<CreditPack[]> =>
  remember({
    key: "stripe-packs:v1",
    ttlMs: 5 * 60_000,
    schema: z.array(packSchema),
    load: loadPacks,
  });

async function loadPacks(): Promise<CreditPack[]> {
  const prices: PriceLike[] = [];
  for await (const price of stripe().prices.list({
    active: true,
    type: "one_time",
    expand: ["data.product"],
    limit: 100,
  }))
    prices.push(price as PriceLike);
  return packsFromPrices(prices);
}

/**
 * The user's Stripe customer, created on first need and stored, so a second
 * purchase, the portal and the webhook all see one customer per user.
 */
export async function ensureCustomer(user: {
  id: string;
  name: string;
  email: string | null;
}): Promise<string> {
  const existing = await storedCustomerId(user.id);
  if (existing) return existing;
  // No fixed idempotency key: one per user would replay a deleted customer,
  // or refuse a retry whose name changed, for a day. The SDK keys its own
  // network retries, and saveCustomerId settles two concurrent creates.
  const customer = await stripe().customers.create({
    name: user.name || undefined,
    email: user.email ?? undefined,
    metadata: { user_id: user.id },
  });
  return saveCustomerId(user.id, customer.id);
}

const automaticTax = () => process.env.STRIPE_AUTOMATIC_TAX === "1";

/** An embedded Checkout Session for one credit pack; null when it is not on sale. */
export async function createCheckout(input: {
  user: { id: string; name: string; email: string | null };
  priceId: string;
  origin: string;
}): Promise<{ clientSecret: string; sessionId: string } | null> {
  const pack = (await creditPacks()).find((item) => item.id === input.priceId);
  if (!pack) return null;
  try {
    return await openCheckout(input, pack, await ensureCustomer(input.user));
  } catch (error) {
    // The stored customer was deleted in Stripe: forget it and start over once.
    if (!stripeMissing(error, "customer")) throw error;
    const stale = await storedCustomerId(input.user.id);
    if (stale) await forgetCustomer(stale);
    return openCheckout(input, pack, await ensureCustomer(input.user));
  }
}

async function openCheckout(
  input: { user: { id: string }; origin: string },
  pack: CreditPack,
  customer: string,
) {
  const metadata = {
    user_id: input.user.id,
    credits: String(pack.credits),
    price_id: pack.id,
    product: pack.name,
  };
  const session = await stripe().checkout.sessions.create({
    ui_mode: "embedded_page",
    mode: "payment",
    customer,
    client_reference_id: input.user.id,
    line_items: [{ price: pack.id, quantity: 1 }],
    // Cards complete in the page (onComplete); only a method that must leave
    // the page comes back through return_url.
    redirect_on_completion: "if_required",
    return_url: `${input.origin}/account?checkout={CHECKOUT_SESSION_ID}`,
    allow_promotion_codes: true,
    // Lists the cards saved in the portal (allow_redisplay "always") and
    // offers to save a new one; removing cards stays in the portal.
    saved_payment_method_options: {
      allow_redisplay_filters: ["always"],
      payment_method_save: "enabled",
    },
    invoice_creation: {
      enabled: true,
      invoice_data: {
        description: pack.name,
        metadata: { user_id: input.user.id, credits: String(pack.credits) },
      },
    },
    payment_intent_data: { metadata },
    metadata,
    ...(automaticTax()
      ? {
          automatic_tax: { enabled: true },
          customer_update: { address: "auto", name: "auto" },
          tax_id_collection: { enabled: true },
        }
      : {}),
  });
  if (!session.client_secret) throw new Error("Checkout has no client secret.");
  return { clientSecret: session.client_secret, sessionId: session.id };
}

export type CheckoutState = {
  status: "open" | "complete" | "expired";
  paymentStatus: "paid" | "unpaid" | "no_payment_required";
  credits: number | null;
};

/** A checkout's state for its own user only; null for anyone else's session. */
export async function checkoutState(
  userId: string,
  sessionId: string,
): Promise<CheckoutState | null> {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  if (
    session.client_reference_id !== userId &&
    session.metadata?.user_id !== userId
  )
    return null;
  const credits = Number(session.metadata?.credits);
  const status = session.status;
  const paid = session.payment_status;
  return {
    status:
      status === "complete"
        ? "complete"
        : status === "expired"
          ? "expired"
          : "open",
    paymentStatus:
      paid === "paid"
        ? "paid"
        : paid === "no_payment_required"
          ? "no_payment_required"
          : "unpaid",
    credits: Number.isFinite(credits) ? credits : null,
  };
}
