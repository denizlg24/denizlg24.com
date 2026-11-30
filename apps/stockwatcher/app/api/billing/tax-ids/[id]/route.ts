import { json } from "@/lib/auth";
import { invalidatePortal, portalStripe } from "@/lib/billing/portal";
import { removeTaxId } from "@/lib/billing/portal-core";
import { billingFailure, billingGuard, noCustomer } from "@/lib/billing/route";
import { taxIdInput } from "@/lib/billing/stripe-core";

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/billing/tax-ids/[id]">,
) {
  const guard = await billingGuard(request, { write: true });
  if (!guard.ok) return guard.response;
  const id = taxIdInput.safeParse({ id: (await ctx.params).id });
  if (!id.success) return json({ error: "Invalid request." }, 400);
  if (!guard.customerId) return noCustomer();
  try {
    await removeTaxId(portalStripe(), guard.customerId, id.data.id);
    await invalidatePortal(guard.customerId);
    return json({ ok: true });
  } catch (error) {
    return billingFailure(error, "remove tax id");
  }
}
