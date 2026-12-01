import { appOrigin, json } from "@/lib/auth";
import { billingFailure, billingGuard, readJson } from "@/lib/billing/route";
import { createCheckout } from "@/lib/billing/stripe";
import { checkoutInput } from "@/lib/billing/stripe-core";

export async function POST(request: Request) {
  const guard = await billingGuard(request, { write: true, limit: 10 });
  if (!guard.ok) return guard.response;
  const input = await readJson(request, checkoutInput);
  if (!input) return json({ error: "Choose a credit pack." }, 400);
  const { user } = guard;
  try {
    const checkout = await createCheckout({
      user: {
        id: user.id,
        name: user.name,
        email: user.emailVerified ? user.email : null,
      },
      priceId: input.priceId,
      origin: appOrigin(request),
    });
    return checkout
      ? json({
          client_secret: checkout.clientSecret,
          session_id: checkout.sessionId,
        })
      : json({ error: "That credit pack is no longer offered." }, 404);
  } catch (error) {
    return billingFailure(error, "checkout");
  }
}
