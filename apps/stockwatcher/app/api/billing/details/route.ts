import { json } from "@/lib/auth";
import {
  cachedSummary,
  invalidatePortal,
  portalStripe,
} from "@/lib/billing/portal";
import { updateDetails } from "@/lib/billing/portal-core";
import { billingFailure, billingGuard, readJson } from "@/lib/billing/route";
import { detailsInput } from "@/lib/billing/stripe-core";

export async function GET(request: Request) {
  const guard = await billingGuard(request, { write: false });
  if (!guard.ok) return guard.response;
  if (!guard.customerId) return json({ details: null });
  try {
    return json({ details: (await cachedSummary(guard.customerId)).details });
  } catch (error) {
    return billingFailure(error, "details");
  }
}

/** Name, email, phone and billing address. Creates the billing profile if needed. */
export async function PUT(request: Request) {
  const guard = await billingGuard(request, {
    write: true,
    createCustomer: true,
  });
  if (!guard.ok) return guard.response;
  const input = await readJson(request, detailsInput);
  if (!input)
    return json({ error: "Check the name, email, phone and address." }, 400);
  if (!guard.customerId) return json({ error: "Billing is unavailable." }, 502);
  try {
    const details = await updateDetails(
      portalStripe(),
      guard.customerId,
      input,
    );
    await invalidatePortal(guard.customerId);
    return json({ details });
  } catch (error) {
    return billingFailure(error, "update details");
  }
}
