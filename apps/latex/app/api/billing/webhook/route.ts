import { forgetCustomer, grant, takeBack } from "@/lib/billing/credits";
import { stripe, stripeReady } from "@/lib/billing/stripe";
import { applyEvent } from "@/lib/billing/webhook";
import { fail } from "@/lib/http/route";

/** Called by Stripe, not by a page: the signature stands in for a session. */
export async function POST(request: Request): Promise<Response> {
  const signature = request.headers.get("stripe-signature");
  if (!stripeReady() || !signature) return fail(403, "Request refused");
  // Signed over the exact bytes that were sent.
  const body = await request.text();
  let event: Awaited<
    ReturnType<ReturnType<typeof stripe>["webhooks"]["constructEventAsync"]>
  >;
  try {
    event = await stripe().webhooks.constructEventAsync(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET ?? "",
    );
  } catch {
    return fail(403, "Request refused");
  }
  try {
    const outcome = await applyEvent(event, {
      grant,
      takeBack,
      forgetCustomer,
      charge: (id) => stripe().charges.retrieve(id),
      sessionFor: async (intent) => {
        const { data } = await stripe().checkout.sessions.list({
          payment_intent: intent,
          limit: 1,
        });
        return data[0] ?? null;
      },
    });
    return Response.json({ outcome });
  } catch (error) {
    console.error(`billing: ${event.type} ${event.id} failed`, error);
    // Anything but a success makes Stripe send it again.
    return fail(500, "Not applied");
  }
}
