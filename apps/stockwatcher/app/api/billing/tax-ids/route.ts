import { json } from "@/lib/auth";
import { invalidatePortal, portalStripe } from "@/lib/billing/portal";
import { addTaxId } from "@/lib/billing/portal-core";
import { billingFailure, billingGuard, readJson } from "@/lib/billing/route";
import { newTaxIdInput } from "@/lib/billing/stripe-core";

export async function POST(request: Request) {
  const guard = await billingGuard(request, {
    write: true,
    createCustomer: true,
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  const input = await readJson(request, newTaxIdInput);
  if (!input) return json({ error: "Check the tax ID." }, 400);
  if (!guard.customerId) return json({ error: "Billing is unavailable." }, 502);
  try {
    const taxId = await addTaxId(portalStripe(), guard.customerId, input);
    await invalidatePortal(guard.customerId);
    return json({ taxId });
  } catch (error) {
    return billingFailure(error, "add tax id");
  }
}
