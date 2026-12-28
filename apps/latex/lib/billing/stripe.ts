import "server-only";

import Stripe from "stripe";

import { publicUrl } from "@/lib/config";
import type { CheckoutState } from "./arrival";
import { creditsIn, type PriceLike, packsFrom } from "./core";
import { customerOf, forgetCustomer, keepCustomer } from "./credits";
import { CREDITS_KEY } from "./packs";
import type { Pack } from "./types";

export const publishableKey = (): string =>
  process.env.STRIPE_PUBLISHABLE_KEY ?? "";

export const stripeReady = (): boolean =>
  Boolean(
    process.env.STRIPE_SECRET_KEY &&
      process.env.STRIPE_WEBHOOK_SECRET &&
      publishableKey(),
  );

let client: Stripe | undefined;
export function stripe(): Stripe {
  client ??= new Stripe(process.env.STRIPE_SECRET_KEY ?? "", {
    maxNetworkRetries: 2,
    timeout: 15_000,
    appInfo: { name: "latex.denizlg24.com" },
  });
  return client;
}

const FRESH_MS = 5 * 60_000;
let held: { at: number; packs: Pack[] } | null = null;

export async function listPacks(): Promise<Pack[]> {
  if (held && Date.now() - held.at < FRESH_MS) return held.packs;
  const prices: PriceLike[] = [];
  for await (const price of stripe().prices.list({
    active: true,
    type: "one_time",
    expand: ["data.product"],
    limit: 100,
  }))
    prices.push(price);
  held = { at: Date.now(), packs: packsFrom(prices) };
  return held.packs;
}

async function customerFor(person: string): Promise<string> {
  const known = await customerOf(person);
  if (known) return known;
  // Nothing about them is sent: Stripe asks for what it needs itself.
  const made = await stripe().customers.create({
    metadata: { latex_person: person },
  });
  return keepCustomer(person, made.id);
}

const isMissingCustomer = (error: unknown): boolean =>
  error instanceof Stripe.errors.StripeError &&
  error.code === "resource_missing" &&
  error.param === "customer";

/** An embedded checkout for a pack, or null when it is no longer sold. */
export async function openCheckout(
  person: string,
  priceId: string,
): Promise<{ id: string; secret: string } | null> {
  const pack = (await listPacks()).find((entry) => entry.id === priceId);
  if (!pack) return null;
  const open = async (customer: string) => {
    const metadata = { [CREDITS_KEY]: String(pack.credits) };
    const session = await stripe().checkout.sessions.create({
      ui_mode: "embedded_page",
      mode: "payment",
      customer,
      client_reference_id: person,
      line_items: [{ price: pack.id, quantity: 1 }],
      redirect_on_completion: "if_required",
      return_url: `${publicUrl()}/credits?checkout={CHECKOUT_SESSION_ID}`,
      allow_promotion_codes: true,
      // Stripe is the seller: it works out tax, and sends the receipt. It
      // refuses tax, invoice and payment method parameters beside this.
      managed_payments: { enabled: true },
      payment_intent_data: { metadata },
      metadata,
    });
    if (!session.client_secret) throw new Error("Checkout has no secret");
    return { id: session.id, secret: session.client_secret };
  };
  const customer = await customerFor(person);
  try {
    return await open(customer);
  } catch (error) {
    if (!isMissingCustomer(error)) throw error;
    await forgetCustomer(customer);
    return open(await customerFor(person));
  }
}

/** Null for a session that is somebody else's, or another app's. */
export async function checkoutState(
  person: string,
  id: string,
): Promise<CheckoutState | null> {
  const session = await stripe().checkout.sessions.retrieve(id);
  const credits = creditsIn(session.metadata);
  if (session.client_reference_id !== person || !credits) return null;
  return {
    credits,
    expired: session.status === "expired",
    settling:
      session.status === "complete" && session.payment_status === "unpaid",
  };
}
