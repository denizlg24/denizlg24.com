import { json } from "@/lib/auth";
import type { CheckoutState, SessionRead } from "@/lib/billing/arrival";
import { hasEntry } from "@/lib/billing/credits";
import { billingFailure, billingGuard } from "@/lib/billing/route";
import { checkoutState } from "@/lib/billing/stripe";
import { sessionInput, sessionRef } from "@/lib/billing/stripe-core";

/**
 * One of the user's own checkouts, for the return from embedded Checkout:
 * Stripe's view of it and whether the webhook has booked its credits. Reads
 * only; the webhook is the one place credits are granted. When Stripe cannot
 * be read the ledger still answers, so the page never guesses.
 */
export async function GET(request: Request) {
  const guard = await billingGuard(request, { write: false });
  if (!guard.ok) return guard.response;
  const input = sessionInput.safeParse({
    id: new URL(request.url).searchParams.get("id"),
  });
  if (!input.success) return json({ error: "Unknown checkout." }, 400);
  const userId = guard.user.id;
  try {
    const [booked, checkout] = await Promise.all([
      hasEntry(userId, sessionRef(input.data.id)),
      checkoutState(userId, input.data.id).then(
        (state): CheckoutState | null | "unknown" => state ?? "unknown",
        (error: unknown) => {
          console.warn("Stripe session read failed", {
            name: error instanceof Error ? error.name : "UnknownError",
          });
          return null;
        },
      ),
    ]);
    // Someone else's session: nothing about it, not even the ledger.
    if (checkout === "unknown")
      return json({ error: "Unknown checkout." }, 404);
    return json({ checkout, booked } satisfies SessionRead);
  } catch (error) {
    return billingFailure(error, "session");
  }
}
