/** What `scripts/stripe-setup.ts` puts on sale. */
export const PACKS = [
  { credits: 500, amount: 900, currency: "eur" },
  { credits: 2_000, amount: 2_900, currency: "eur" },
  { credits: 6_000, amount: 6_900, currency: "eur" },
] as const;

/**
 * The metadata key that marks a product and a payment as ours. Stockwatcher
 * reads `credits` in the same Stripe account: with that name each app would
 * give its own credits for the other's sales.
 */
export const CREDITS_KEY = "latex_credits";

/** AI as a service, for personal use: Managed Payments wants a tax code. */
export const TAX_CODE = "txcd_10105001";

export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
  "customer.deleted",
] as const;
