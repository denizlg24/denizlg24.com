/**
 * Purchase history over the Stripe API. Stripe sells each pack as merchant of
 * record through Link, which keeps the buyer's payment methods and billing
 * details, so all this reads is the customer's own invoices and receipts. It
 * takes the signed-in user's stored customer id and drops anything that is
 * not that customer's; ids from the browser are never trusted. The Stripe
 * client is injected so ownership is tested without the network.
 */
import type Stripe from "stripe";
import { customerOf, ownedBy, stripeMissing } from "./stripe-core";

export class PortalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** The stored customer was deleted in Stripe; the mapping should be dropped. */
export class CustomerGone extends PortalError {
  constructor(readonly customerId: string) {
    super(404, "There is no billing profile on this account yet.");
  }
}

type List<T> = Promise<{ data: T[] }>;

/** The slice of the Stripe SDK the purchase history uses. */
export type PortalStripe = {
  invoices: { list(params: Stripe.InvoiceListParams): List<Stripe.Invoice> };
  charges: { list(params: Stripe.ChargeListParams): List<Stripe.Charge> };
};

export type BillingDocument = {
  id: string;
  kind: "invoice" | "receipt";
  number: string | null;
  status: string;
  amount: number;
  amountRefunded: number;
  currency: string;
  created: string;
  /** Stripe-hosted page for the document; the only external links in the portal. */
  url: string | null;
  pdf: string | null;
  paymentIntent: string | null;
  description: string | null;
};

const stamp = (seconds: number) => new Date(seconds * 1000).toISOString();

/** Invoices and charge receipts of the customer, newest first. */
export async function listDocuments(
  s: PortalStripe,
  customerId: string,
): Promise<BillingDocument[]> {
  const [invoices, charges] = await Promise.all([
    s.invoices.list({ customer: customerId, limit: 50 }),
    s.charges.list({ customer: customerId, limit: 50 }),
  ]).catch((error: unknown) => {
    throw stripeMissing(error, "customer")
      ? new CustomerGone(customerId)
      : error;
  });
  const docs: BillingDocument[] = [];
  for (const invoice of invoices.data) {
    if (!invoice.id || !ownedBy(invoice.customer, customerId)) continue;
    if (invoice.status === "draft") continue;
    docs.push({
      id: invoice.id,
      kind: "invoice",
      number: invoice.number ?? null,
      status: invoice.status ?? "open",
      amount: invoice.total,
      amountRefunded: 0,
      currency: invoice.currency,
      created: stamp(invoice.created),
      url: invoice.hosted_invoice_url ?? null,
      pdf: invoice.invoice_pdf ?? null,
      paymentIntent: null,
      description: invoice.description ?? null,
    });
  }
  for (const charge of charges.data) {
    if (!ownedBy(charge.customer, customerId)) continue;
    docs.push({
      id: charge.id,
      kind: "receipt",
      number: charge.receipt_number ?? null,
      status: charge.refunded
        ? "refunded"
        : charge.amount_refunded > 0
          ? "partially refunded"
          : charge.status,
      amount: charge.amount,
      amountRefunded: charge.amount_refunded,
      currency: charge.currency,
      created: stamp(charge.created),
      url: charge.receipt_url ?? null,
      pdf: null,
      paymentIntent: customerOf(charge.payment_intent),
      description: charge.description ?? null,
    });
  }
  return docs.sort((a, b) => b.created.localeCompare(a.created));
}

type LedgerLike = {
  id: string;
  kind: string;
  credits: number;
  createdAt: string;
  meta: Record<string, unknown>;
};

export type Purchase = {
  id: string;
  kind: "purchase" | "refund" | "chargeback" | "chargeback reversed";
  credits: number;
  createdAt: string;
  product: string | null;
  amount: number | null;
  currency: string | null;
  provider: "stripe" | "polar" | "other";
  invoice: BillingDocument | null;
  receipt: BillingDocument | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : null);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * What each refund row returned. `refundedAmount` is the order's cumulative
 * refund at the time, so a row's own share is its growth over the previous
 * row of the same order.
 */
function refundShares(entries: readonly LedgerLike[]) {
  const byOrder = new Map<string, { id: string; total: number }[]>();
  for (const entry of entries) {
    const order = text(entry.meta.orderId);
    const total = num(entry.meta.refundedAmount);
    if (entry.kind !== "refund" || !order || total === null) continue;
    const rows = byOrder.get(order) ?? [];
    rows.push({ id: entry.id, total });
    byOrder.set(order, rows);
  }
  const shares = new Map<string, number>();
  for (const rows of byOrder.values()) {
    let previous = 0;
    for (const row of rows.sort((a, b) => a.total - b.total)) {
      shares.set(row.id, row.total - previous);
      previous = row.total;
    }
  }
  return shares;
}

/**
 * Purchases and refunds from the credits ledger, each joined to its Stripe
 * invoice (by id) and receipt (by payment intent). Older Polar purchases keep
 * their rows and show without documents.
 */
export function purchaseHistory(
  entries: readonly LedgerLike[],
  documents: readonly BillingDocument[],
): Purchase[] {
  const invoices = new Map(
    documents
      .filter((doc) => doc.kind === "invoice")
      .map((doc) => [doc.id, doc]),
  );
  const receipts = new Map(
    documents
      .filter((doc) => doc.kind === "receipt" && doc.paymentIntent)
      .map((doc) => [doc.paymentIntent as string, doc]),
  );
  const refunded = refundShares(entries);
  return entries
    .filter(
      (entry): entry is LedgerLike & { kind: "purchase" | "refund" } =>
        entry.kind === "purchase" || entry.kind === "refund",
    )
    .map((entry) => {
      const ref = text(entry.meta.orderId) ?? "";
      const provider =
        entry.meta.provider === "stripe" || ref.startsWith("cs_")
          ? "stripe"
          : ref && !ref.startsWith("cs_")
            ? "polar"
            : "other";
      const invoiceId = text(entry.meta.invoice);
      const intent = text(entry.meta.paymentIntent);
      const dispute = text(entry.meta.dispute);
      return {
        id: entry.id,
        kind: dispute
          ? entry.meta.disputeOutcome === "reinstated"
            ? ("chargeback reversed" as const)
            : ("chargeback" as const)
          : entry.kind,
        credits: entry.credits,
        createdAt: entry.createdAt,
        product: text(entry.meta.product),
        amount:
          num(entry.meta.amount) ??
          refunded.get(entry.id) ??
          num(entry.meta.disputedAmount),
        currency: text(entry.meta.currency),
        provider,
        invoice: invoiceId ? (invoices.get(invoiceId) ?? null) : null,
        receipt: intent ? (receipts.get(intent) ?? null) : null,
      };
    });
}
