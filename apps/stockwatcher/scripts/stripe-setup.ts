/**
 * Creates the credit-pack catalog in the Stripe account behind
 * STRIPE_SECRET_KEY (a test key for test mode). Idempotent: a product is
 * found by `metadata.stockwatcher_pack`, and a price is added only when no
 * active one-time price with the same amount and currency exists. Existing
 * prices are never changed; archive one in Stripe to stop selling it. Every
 * pack carries the Managed Payments tax code, set on existing ones too.
 *
 *   STRIPE_SECRET_KEY=sk_test_… APP_URL=https://… bun scripts/stripe-setup.ts
 */
import Stripe from "stripe";
import {
  packName,
  packTaxCode,
  proposedPacks,
  webhookEvents,
} from "../lib/billing/packs";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("Set STRIPE_SECRET_KEY.");
const stripe = new Stripe(key);
const mode = key.startsWith("sk_live_") ? "live" : "test";

const products = new Map<string, Stripe.Product>();
for await (const product of stripe.products.list({ active: true, limit: 100 }))
  if (product.metadata.stockwatcher_pack)
    products.set(product.metadata.stockwatcher_pack, product);

for (const pack of proposedPacks) {
  const tag = String(pack.credits);
  const description = `${pack.credits.toLocaleString("en-US")} credits for the Stockwatcher assistant. Credits do not expire.`;
  const existing = products.get(tag);
  if (!existing) {
    const product = await stripe.products.create(
      {
        name: packName(pack.credits),
        description,
        metadata: { credits: tag, stockwatcher_pack: tag },
        tax_code: packTaxCode,
        default_price_data: {
          currency: pack.currency,
          unit_amount: pack.amount,
        },
      },
      {
        idempotencyKey: `stockwatcher-pack:${tag}:${pack.amount}:${pack.currency}:${packTaxCode}`,
      },
    );
    console.log(`created ${product.name} (${product.id})`);
    continue;
  }
  const taxCode =
    typeof existing.tax_code === "string"
      ? existing.tax_code
      : existing.tax_code?.id;
  if (taxCode !== packTaxCode) {
    await stripe.products.update(existing.id, { tax_code: packTaxCode });
    console.log(`taxed   ${existing.name} (${existing.id}, ${packTaxCode})`);
  }
  const prices = await stripe.prices.list({
    product: existing.id,
    active: true,
    type: "one_time",
    limit: 100,
  });
  const match = prices.data.find(
    (price) =>
      price.unit_amount === pack.amount && price.currency === pack.currency,
  );
  if (match) {
    console.log(`kept    ${existing.name} (${existing.id}, ${match.id})`);
    continue;
  }
  const price = await stripe.prices.create({
    product: existing.id,
    currency: pack.currency,
    unit_amount: pack.amount,
  });
  await stripe.products.update(existing.id, { default_price: price.id });
  console.log(`priced  ${existing.name} (${existing.id}, ${price.id})`);
}

const origin = process.env.APP_URL?.replace(/\/$/, "") ?? "<APP_URL>";
console.log(`\nStripe ${mode} mode: ${proposedPacks.length} packs in place.`);
console.log(
  "Turn on Managed Payments under Settings → Managed Payments before selling.",
);
console.log(`\nAdd a webhook endpoint in Stripe (Developers → Webhooks):`);
console.log(`  URL:    ${origin}/api/billing/webhook`);
console.log(`  Events: ${webhookEvents.join(", ")}`);
console.log("Set its signing secret as STRIPE_WEBHOOK_SECRET.");
console.log(
  "An endpoint made before the in-app card manager also needs customer.updated, payment_method.attached and payment_method.detached.",
);
