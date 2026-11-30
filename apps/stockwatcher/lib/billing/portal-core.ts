/**
 * The in-app billing portal over the Stripe API. Every function takes the
 * signed-in user's stored customer id and checks that each object it is
 * handed belongs to it; ids from the browser are never trusted. The Stripe
 * client is injected so ownership is tested without the network.
 */
import type Stripe from "stripe";
import type { DetailsInput } from "./stripe-core";
import { customerOf, ownedBy, stripeMissing } from "./stripe-core";

export class PortalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const notFound = () => new PortalError(404, "Not found.");

/** The stored customer was deleted in Stripe; the mapping should be dropped. */
export class CustomerGone extends PortalError {
  constructor(readonly customerId: string) {
    super(404, "There is no billing profile on this account yet.");
  }
}

type List<T> = Promise<{ data: T[] }>;

/** The slice of the Stripe SDK the portal uses. */
export type PortalStripe = {
  customers: {
    retrieve(
      id: string,
      params?: { expand?: string[] },
    ): Promise<Stripe.Customer | Stripe.DeletedCustomer>;
    update(
      id: string,
      params: Stripe.CustomerUpdateParams,
    ): Promise<Stripe.Customer>;
    createTaxId(
      id: string,
      params: Stripe.TaxIdCreateParams,
    ): Promise<Stripe.TaxId>;
    retrieveTaxId(id: string, taxId: string): Promise<Stripe.TaxId>;
    deleteTaxId(id: string, taxId: string): Promise<unknown>;
  };
  paymentMethods: {
    list(params: Stripe.PaymentMethodListParams): List<Stripe.PaymentMethod>;
    retrieve(id: string): Promise<Stripe.PaymentMethod>;
    update(
      id: string,
      params: Stripe.PaymentMethodUpdateParams,
    ): Promise<Stripe.PaymentMethod>;
    detach(id: string): Promise<Stripe.PaymentMethod>;
  };
  setupIntents: {
    create(params: Stripe.SetupIntentCreateParams): Promise<Stripe.SetupIntent>;
  };
  invoices: { list(params: Stripe.InvoiceListParams): List<Stripe.Invoice> };
  charges: { list(params: Stripe.ChargeListParams): List<Stripe.Charge> };
};

export type Card = {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
};

export type BillingDetails = {
  name: string | null;
  email: string | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    postal_code: string | null;
    state: string | null;
    country: string | null;
  } | null;
  taxIds: { id: string; type: string; value: string; status: string | null }[];
};

export type PortalSummary = { cards: Card[]; details: BillingDetails };

async function liveCustomer(s: PortalStripe, customerId: string) {
  const customer = await s.customers
    .retrieve(customerId, { expand: ["tax_ids"] })
    .catch((error: unknown) => {
      throw stripeMissing(error) ? new CustomerGone(customerId) : error;
    });
  if ("deleted" in customer && customer.deleted)
    throw new CustomerGone(customerId);
  return customer as Stripe.Customer;
}

const defaultMethod = (customer: Stripe.Customer) =>
  customerOf(customer.invoice_settings?.default_payment_method ?? null);

export async function listCards(
  s: PortalStripe,
  customerId: string,
  customer?: Stripe.Customer,
): Promise<Card[]> {
  const [owner, methods] = await Promise.all([
    customer ?? liveCustomer(s, customerId),
    s.paymentMethods.list({ customer: customerId, type: "card", limit: 20 }),
  ]);
  const preferred = defaultMethod(owner);
  return methods.data
    .filter((method) => ownedBy(method.customer, customerId) && method.card)
    .map((method) => ({
      id: method.id,
      brand: method.card?.brand ?? "card",
      last4: method.card?.last4 ?? "····",
      expMonth: method.card?.exp_month ?? 0,
      expYear: method.card?.exp_year ?? 0,
      isDefault: method.id === preferred,
    }));
}

export function detailsOf(customer: Stripe.Customer): BillingDetails {
  const address = customer.address;
  return {
    name: customer.name ?? null,
    email: customer.email ?? null,
    address: address
      ? {
          line1: address.line1 ?? null,
          line2: address.line2 ?? null,
          city: address.city ?? null,
          postal_code: address.postal_code ?? null,
          state: address.state ?? null,
          country: address.country ?? null,
        }
      : null,
    taxIds: (customer.tax_ids?.data ?? []).map((taxId) => ({
      id: taxId.id,
      type: taxId.type,
      value: taxId.value,
      status: taxId.verification?.status ?? null,
    })),
  };
}

export async function portalSummary(
  s: PortalStripe,
  customerId: string,
): Promise<PortalSummary> {
  const customer = await liveCustomer(s, customerId);
  return {
    cards: await listCards(s, customerId, customer),
    details: detailsOf(customer),
  };
}

/** A SetupIntent for adding a card in-page; the card never reaches our server. */
export async function startCardSetup(s: PortalStripe, customerId: string) {
  const intent = await s.setupIntents.create({
    customer: customerId,
    usage: "off_session",
    allowed_payment_method_types: ["card"],
  });
  if (!intent.client_secret) throw new Error("Setup has no client secret.");
  return intent.client_secret;
}

async function ownMethod(
  s: PortalStripe,
  customerId: string,
  paymentMethodId: string,
) {
  const method = await s.paymentMethods
    .retrieve(paymentMethodId)
    .catch(() => null);
  if (!method || !ownedBy(method.customer, customerId)) throw notFound();
  return method;
}

/**
 * Finishes adding a card the browser confirmed: checks it is the user's own,
 * lets Checkout offer it (`allow_redisplay: "always"`), and makes it the
 * default when there is none yet.
 */
export async function cardAdded(
  s: PortalStripe,
  customerId: string,
  paymentMethodId: string,
) {
  const method = await ownMethod(s, customerId, paymentMethodId);
  if (method.allow_redisplay !== "always")
    await s.paymentMethods.update(paymentMethodId, {
      allow_redisplay: "always",
    });
  const customer = await liveCustomer(s, customerId);
  if (!defaultMethod(customer))
    await s.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
}

export async function setDefaultCard(
  s: PortalStripe,
  customerId: string,
  paymentMethodId: string,
) {
  await ownMethod(s, customerId, paymentMethodId);
  await s.customers.update(customerId, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });
}

/**
 * Removes a card. The default card is only removed when the caller confirms
 * it, and another saved card, if any, becomes the default.
 */
export async function removeCard(
  s: PortalStripe,
  customerId: string,
  paymentMethodId: string,
  confirmDefault: boolean,
) {
  await ownMethod(s, customerId, paymentMethodId);
  const customer = await liveCustomer(s, customerId);
  const wasDefault = defaultMethod(customer) === paymentMethodId;
  if (wasDefault && !confirmDefault)
    throw new PortalError(
      409,
      "This is your default card. Confirm to remove it.",
    );
  await s.paymentMethods.detach(paymentMethodId);
  if (!wasDefault) return;
  const next = (await listCards(s, customerId, customer)).find(
    (card) => card.id !== paymentMethodId,
  );
  await s.customers.update(customerId, {
    invoice_settings: { default_payment_method: next?.id ?? "" },
  });
}

export async function updateDetails(
  s: PortalStripe,
  customerId: string,
  input: DetailsInput,
) {
  await liveCustomer(s, customerId);
  const customer = await s.customers.update(customerId, {
    name: input.name,
    email: input.email,
    address: {
      line1: input.address.line1,
      line2: input.address.line2 ?? "",
      city: input.address.city,
      postal_code: input.address.postal_code ?? "",
      state: input.address.state ?? "",
      country: input.address.country,
    },
    expand: ["tax_ids"],
  });
  return detailsOf(customer);
}

export async function addTaxId(
  s: PortalStripe,
  customerId: string,
  input: { type: Stripe.TaxIdCreateParams.Type; value: string },
) {
  await liveCustomer(s, customerId);
  const taxId = await s.customers
    .createTaxId(customerId, { type: input.type, value: input.value })
    .catch(() => {
      throw new PortalError(400, "That tax ID was not accepted.");
    });
  return {
    id: taxId.id,
    type: taxId.type,
    value: taxId.value,
    status: taxId.verification?.status ?? null,
  };
}

export async function removeTaxId(
  s: PortalStripe,
  customerId: string,
  taxId: string,
) {
  const found = await s.customers
    .retrieveTaxId(customerId, taxId)
    .catch(() => null);
  if (!found || !ownedBy(found.customer as string | null, customerId))
    throw notFound();
  await s.customers.deleteTaxId(customerId, taxId);
}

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
  ]);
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
