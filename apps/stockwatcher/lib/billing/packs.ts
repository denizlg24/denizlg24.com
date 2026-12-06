/**
 * The credit packs on offer. `scripts/stripe-setup.ts` creates them as Stripe
 * products; `/pricing` shows them while Stripe is not configured.
 */
export const proposedPacks = [
  { credits: 500, amount: 900, currency: "eur" },
  { credits: 2000, amount: 2900, currency: "eur" },
  { credits: 6000, amount: 6900, currency: "eur" },
] as const;

/** Artificial Intelligence as a Service, cloud based, personal use: eligible
 *  for Managed Payments, and what a pack buys (assistant usage). */
export const packTaxCode = "txcd_10105001";

export const packName = (credits: number) =>
  `Stockwatcher ${credits.toLocaleString("en-US")} credits`;

/** Webhook events `lib/billing/webhook-core.ts` acts on. */
export const webhookEvents = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "charge.refunded",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
  "customer.updated",
  "customer.deleted",
  "payment_method.attached",
  "payment_method.detached",
] as const;
