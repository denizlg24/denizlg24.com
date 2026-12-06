import { json } from "@/lib/auth";
import { invalidatePortal, portalStripe } from "@/lib/billing/portal";
import {
  cardAdded,
  removeCard,
  setDefaultCard,
} from "@/lib/billing/portal-core";
import {
  billingFailure,
  billingGuard,
  noCustomer,
  readJson,
} from "@/lib/billing/route";
import {
  makeDefaultInput,
  paymentMethodInput,
  removeCardInput,
} from "@/lib/billing/stripe-core";

type Context = RouteContext<"/api/billing/cards/[id]">;

/**
 * Finishes adding a card the Payment Element confirmed: ownership, redisplay
 * at checkout, default when there is none, and a fresh card list.
 */
export async function POST(request: Request, ctx: Context) {
  const guard = await billingGuard(request, { write: true });
  if (!guard.ok) return guard.response;
  const id = paymentMethodInput.safeParse({ id: (await ctx.params).id });
  if (!id.success) return json({ error: "Invalid request." }, 400);
  if (!guard.customerId) return noCustomer();
  try {
    await cardAdded(portalStripe(), guard.customerId, id.data.id);
    await invalidatePortal(guard.customerId);
    return json({ ok: true });
  } catch (error) {
    return billingFailure(error, "card added");
  }
}

/** Makes one of the user's own cards the default. */
export async function PATCH(request: Request, ctx: Context) {
  const guard = await billingGuard(request, { write: true });
  if (!guard.ok) return guard.response;
  const id = paymentMethodInput.safeParse({ id: (await ctx.params).id });
  const body = await readJson(request, makeDefaultInput);
  if (!id.success || !body) return json({ error: "Invalid request." }, 400);
  if (!guard.customerId) return noCustomer();
  try {
    await setDefaultCard(portalStripe(), guard.customerId, id.data.id);
    await invalidatePortal(guard.customerId);
    return json({ ok: true });
  } catch (error) {
    return billingFailure(error, "default card");
  }
}

/** Removes one of the user's own cards; the default needs `confirmDefault`. */
export async function DELETE(request: Request, ctx: Context) {
  const guard = await billingGuard(request, { write: true });
  if (!guard.ok) return guard.response;
  const id = paymentMethodInput.safeParse({ id: (await ctx.params).id });
  const body = removeCardInput.safeParse(
    (await request.json().catch(() => null)) ?? {},
  );
  if (!id.success || !body.success)
    return json({ error: "Invalid request." }, 400);
  if (!guard.customerId) return noCustomer();
  try {
    await removeCard(
      portalStripe(),
      guard.customerId,
      id.data.id,
      body.data.confirmDefault,
    );
    await invalidatePortal(guard.customerId);
    return json({ ok: true });
  } catch (error) {
    return billingFailure(error, "remove card");
  }
}
