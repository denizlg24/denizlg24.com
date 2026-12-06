import { json } from "@/lib/auth";
import { cachedSummary, portalStripe } from "@/lib/billing/portal";
import { startCardSetup } from "@/lib/billing/portal-core";
import { billingFailure, billingGuard } from "@/lib/billing/route";

/** The user's saved cards; none until they have a billing profile. */
export async function GET(request: Request) {
  const guard = await billingGuard(request, { write: false });
  if (!guard.ok) return guard.response;
  if (!guard.customerId) return json({ cards: [] });
  try {
    return json({ cards: (await cachedSummary(guard.customerId)).cards });
  } catch (error) {
    return billingFailure(error, "cards");
  }
}

/** Starts adding a card: a SetupIntent the Payment Element confirms in the browser. */
export async function POST(request: Request) {
  const guard = await billingGuard(request, {
    write: true,
    createCustomer: true,
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  if (!guard.customerId) return json({ error: "Billing is unavailable." }, 502);
  try {
    return json({
      client_secret: await startCardSetup(portalStripe(), guard.customerId),
    });
  } catch (error) {
    return billingFailure(error, "setup intent");
  }
}
