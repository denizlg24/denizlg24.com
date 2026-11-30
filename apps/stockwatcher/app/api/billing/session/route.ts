import { json } from "@/lib/auth";
import { billingFailure, billingGuard } from "@/lib/billing/route";
import { checkoutState } from "@/lib/billing/stripe";
import { sessionInput } from "@/lib/billing/stripe-core";

/** The state of one of the user's own checkouts, for the return from embedded Checkout. */
export async function GET(request: Request) {
  const guard = await billingGuard(request, { write: false });
  if (!guard.ok) return guard.response;
  const input = sessionInput.safeParse({
    id: new URL(request.url).searchParams.get("id"),
  });
  if (!input.success) return json({ error: "Unknown checkout." }, 400);
  try {
    const state = await checkoutState(guard.user.id, input.data.id);
    return state ? json(state) : json({ error: "Unknown checkout." }, 404);
  } catch (error) {
    return billingFailure(error, "session");
  }
}
