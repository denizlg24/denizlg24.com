/**
 * Puts the credit packs on sale in the Stripe account behind STRIPE_SECRET_KEY.
 * Safe to run again: what is there already is kept. Archive a price in Stripe
 * to stop selling it.
 *
 *   STRIPE_SECRET_KEY=sk_test_… bun scripts/stripe-setup.ts
 */
import Stripe from "stripe";

import {
  CREDITS_KEY,
  PACKS,
  TAX_CODE,
  WEBHOOK_EVENTS,
} from "../lib/billing/packs";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("Set STRIPE_SECRET_KEY");
const stripe = new Stripe(key);

const products = new Map<string, Stripe.Product>();
for await (const product of stripe.products.list({
  active: true,
  limit: 100,
})) {
  const credits = product.metadata[CREDITS_KEY];
  if (credits) products.set(credits, product);
}

for (const { credits, amount, currency } of PACKS) {
  const tag = String(credits);
  const product =
    products.get(tag) ??
    (await stripe.products.create({
      name: `LaTeX ${credits.toLocaleString("en")} credits`,
      description:
        "Credits for the assistant and completions at latex.denizlg24.com. They do not expire.",
      metadata: { [CREDITS_KEY]: tag },
      tax_code: TAX_CODE,
    }));
  const { data } = await stripe.prices.list({
    product: product.id,
    active: true,
    type: "one_time",
    limit: 100,
  });
  const known = data.find(
    (price) => price.unit_amount === amount && price.currency === currency,
  );
  const price =
    known ??
    (await stripe.prices.create({
      product: product.id,
      currency,
      unit_amount: amount,
    }));
  console.log(`${known ? "kept   " : "created"} ${product.name}  ${price.id}`);
}

console.log(`
${key.includes("_live_") ? "Live" : "Test"} mode. Still to do in Stripe:

1. Turn on Managed Payments (Settings, Managed Payments).
2. Add a webhook endpoint and set its secret as STRIPE_WEBHOOK_SECRET:
   https://latex.denizlg24.com/api/billing/webhook
   ${WEBHOOK_EVENTS.join("\n   ")}`);
