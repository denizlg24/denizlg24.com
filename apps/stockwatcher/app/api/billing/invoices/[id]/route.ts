import { json } from "@/lib/auth";
import { portalStripe } from "@/lib/billing/portal";
import { invoicePdf } from "@/lib/billing/portal-core";
import { billingFailure, billingGuard, noCustomer } from "@/lib/billing/route";
import { invoiceInput, stripeFileUrl } from "@/lib/billing/stripe-core";

/**
 * Streams the PDF of one of the user's own invoices from Stripe, so the
 * browser never needs Stripe's file link. `?download=1` saves it instead of
 * showing it.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/billing/invoices/[id]">,
) {
  const guard = await billingGuard(request, { write: false, limit: 30 });
  if (!guard.ok) return guard.response;
  const id = invoiceInput.safeParse({ id: (await ctx.params).id });
  if (!id.success) return json({ error: "Not found." }, 404);
  if (!guard.customerId) return noCustomer();
  try {
    const pdf = await invoicePdf(portalStripe(), guard.customerId, id.data.id);
    if (!stripeFileUrl(pdf.url)) return json({ error: "Not found." }, 404);
    const upstream = await fetch(pdf.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    if (!upstream.ok || !upstream.body || !stripeFileUrl(upstream.url))
      return json(
        { error: "The invoice could not be loaded. Try again." },
        502,
      );
    const name = `invoice-${(pdf.number ?? id.data.id).replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
    const download = new URL(request.url).searchParams.get("download") === "1";
    return new Response(upstream.body, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return billingFailure(error, "invoice pdf");
  }
}
