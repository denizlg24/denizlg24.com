import { z } from "zod";

import { priceIdSchema } from "@/lib/billing/core";
import { creditsOffered } from "@/lib/billing/meter";
import { openCheckout } from "@/lib/billing/stripe";
import { HttpError, limit, route } from "@/lib/http/route";

export const POST = route(async (request, viewer) => {
  limit(`checkout:${viewer.id}`, 10);
  if (!creditsOffered()) throw new HttpError(503, "Credits are not on sale");
  const { price } = z
    .object({ price: priceIdSchema })
    .parse(await request.json());
  const checkout = await openCheckout(viewer.id, price);
  if (!checkout) throw new HttpError(404, "That pack is no longer sold");
  return Response.json(checkout);
});
