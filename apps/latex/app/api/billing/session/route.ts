import type { CheckoutRead } from "@/lib/billing/arrival";
import { sessionIdSchema, sessionRef } from "@/lib/billing/core";
import { isBooked } from "@/lib/billing/credits";
import { checkoutState, stripeReady } from "@/lib/billing/stripe";
import { HttpError, limit, route } from "@/lib/http/route";

export const GET = route(async (request, viewer) => {
  limit(`session:${viewer.id}`, 60);
  if (!stripeReady()) throw new HttpError(503, "Credits are not on sale");
  const id = sessionIdSchema.parse(new URL(request.url).searchParams.get("id"));
  const [checkout, booked] = await Promise.all([
    checkoutState(viewer.id, id).catch((error: unknown) => {
      console.error("billing: a checkout could not be read", error);
      return null;
    }),
    isBooked(viewer.id, sessionRef(id)),
  ]);
  const read: CheckoutRead = { checkout, booked };
  return Response.json(read, { headers: { "cache-control": "no-store" } });
});
