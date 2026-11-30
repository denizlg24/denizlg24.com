/**
 * The credit packs on offer. `scripts/stripe-setup.ts` creates them as Stripe
 * products; `/pricing` shows them while Stripe is not configured.
 */
export const proposedPacks = [
  { credits: 500, amount: 900, currency: "eur" },
  { credits: 2000, amount: 2900, currency: "eur" },
  { credits: 6000, amount: 6900, currency: "eur" },
] as const;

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
  "payment_method.attached",
  "payment_method.detached",
  "customer.updated",
  "customer.deleted",
  "customer.tax_id.created",
  "customer.tax_id.updated",
  "customer.tax_id.deleted",
] as const;
