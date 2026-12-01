import "server-only";
import { syncUserKey } from "./ai-keys";
import { adjustPaid, reverseOrder } from "./credits";
import { forgetCustomer } from "./customers";
import { invalidatePortal } from "./portal";
import { stripe } from "./stripe";
import { handleStripeWebhook, type WebhookDeps } from "./webhook-core";

const deps: WebhookDeps = {
  adjustPaid,
  reverseOrder,
  syncUserKey,
  async sessionForPaymentIntent(paymentIntent) {
    const { data } = await stripe().checkout.sessions.list({
      payment_intent: paymentIntent,
      limit: 1,
    });
    return data[0] ?? null;
  },
  forgetCustomer,
  invalidateCustomer: invalidatePortal,
  chargeAmounts: (chargeId) => stripe().charges.retrieve(chargeId),
};

export function handleWebhook(body: string, signature: string | null) {
  return handleStripeWebhook(
    body,
    signature,
    {
      secret: process.env.STRIPE_WEBHOOK_SECRET,
      verifier: stripe().webhooks,
    },
    deps,
  );
}
