import { json } from "@/lib/auth";
import { ledger } from "@/lib/billing/credits";
import { forgetCustomer } from "@/lib/billing/customers";
import { portalStripe } from "@/lib/billing/portal";
import {
  type BillingDocument,
  CustomerGone,
  listDocuments,
  purchaseHistory,
} from "@/lib/billing/portal-core";
import { billingFailure, billingGuard } from "@/lib/billing/route";

/** Invoices, receipts and the purchase history joined to them. */
export async function GET(request: Request) {
  const guard = await billingGuard(request, { write: false });
  if (!guard.ok) return guard.response;
  try {
    const [documents, entries] = await Promise.all([
      guard.customerId
        ? listDocuments(portalStripe(), guard.customerId).catch(
            async (error: unknown) => {
              // Deleted in Stripe: forget it and show the ledger alone.
              if (!(error instanceof CustomerGone)) throw error;
              await forgetCustomer(error.customerId);
              return [];
            },
          )
        : Promise.resolve<BillingDocument[]>([]),
      // Orders only, so a busy assistant's usage rows never push them out.
      ledger(guard.user.id, 500, ["purchase", "refund"]),
    ]);
    return json({ documents, purchases: purchaseHistory(entries, documents) });
  } catch (error) {
    return billingFailure(error, "documents");
  }
}
