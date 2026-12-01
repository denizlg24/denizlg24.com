"use client";

import useSWR from "swr";
import type { BillingDocument, Purchase } from "@/lib/billing/portal-core";
import { dateFormat, errorText, fetcher, money } from "./client";

const creditFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

function Problem({ text }: { text: string }) {
  return text ? (
    <p className="billing-error" role="alert">
      {text}
    </p>
  ) : null;
}

// ── Purchases, invoices and receipts ───────────────────────────────

/** Free packs have nothing to refund; paid ones show how far they were refunded. */
function refundText(purchase: Purchase) {
  const refund = purchase.refund;
  if (!refund) return "—";
  switch (refund.status) {
    case "free":
      return "Free · nothing to refund";
    case "refunded":
      return "Refunded";
    case "partial":
      return "Partly refunded";
    case "none":
      return refund.eligible && refund.until
        ? `Refundable until ${dateFormat.format(new Date(refund.until))}`
        : "—";
  }
}

/** Stripe-hosted invoice and receipt pages; the portal's only external links. */
function DocumentLinks({
  invoice,
  receipt,
}: {
  invoice: BillingDocument | null;
  receipt: BillingDocument | null;
}) {
  const links = [
    invoice?.url ? { href: invoice.url, label: "Invoice" } : null,
    invoice?.pdf ? { href: invoice.pdf, label: "PDF" } : null,
    receipt?.url ? { href: receipt.url, label: "Receipt" } : null,
  ].filter((link) => link !== null);
  if (!links.length) return <span className="meta">—</span>;
  return (
    <span className="row-actions row-actions-end">
      {links.map((link) => (
        <a
          key={link.label}
          className="account-auth-link"
          href={link.href}
          rel="noreferrer"
        >
          {link.label}
        </a>
      ))}
    </span>
  );
}

function Purchases({
  available,
  contact,
}: {
  available: number;
  contact: string;
}) {
  const { data, error, isLoading } = useSWR<{
    documents: BillingDocument[];
    purchases: Purchase[];
  }>("/api/billing/documents", fetcher);
  const purchases = data?.purchases ?? [];
  const linked = new Set(
    purchases.flatMap((purchase) =>
      [purchase.invoice?.id, purchase.receipt?.id].filter(Boolean),
    ),
  );
  const other = (data?.documents ?? []).filter((doc) => !linked.has(doc.id));

  return (
    <div className="billing-block">
      <header className="section-head">
        <div>
          <h3>Purchases</h3>
          <p>
            {`Every credit pack bought and refunded, with its invoice and receipt. Balance now: ${creditFormat.format(available)} credits.`}
          </p>
        </div>
      </header>
      <Problem text={error ? errorText(error) : ""} />
      {isLoading ? (
        <p className="meta">Loading purchases…</p>
      ) : purchases.length ? (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>What</th>
                <th className="num">Credits</th>
                <th className="num">Amount</th>
                <th>Refund</th>
                <th className="num">Documents</th>
              </tr>
            </thead>
            <tbody>
              {purchases.map((purchase) => (
                <tr key={purchase.id}>
                  <td>{dateFormat.format(new Date(purchase.createdAt))}</td>
                  <td>
                    {purchase.kind === "purchase"
                      ? (purchase.product ?? "Credit pack")
                      : purchase.kind === "refund"
                        ? "Refund"
                        : purchase.kind === "chargeback"
                          ? "Chargeback"
                          : "Chargeback reversed"}
                  </td>
                  <td
                    className={`num ${purchase.credits >= 0 ? "positive" : "negative"}`}
                  >
                    {`${purchase.credits >= 0 ? "+" : "−"}${creditFormat.format(Math.abs(purchase.credits))}`}
                  </td>
                  <td className="num">
                    {purchase.free
                      ? "No charge"
                      : purchase.amount !== null && purchase.currency
                        ? money(purchase.amount, purchase.currency)
                        : "—"}
                  </td>
                  <td>{refundText(purchase)}</td>
                  <td className="num">
                    <DocumentLinks
                      invoice={purchase.invoice}
                      receipt={purchase.receipt}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          <strong>No purchases yet.</strong> Packs you buy appear here with
          their receipts.
        </p>
      )}
      {other.length ? (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Document</th>
                <th>Status</th>
                <th className="num">Amount</th>
                <th className="num">View</th>
              </tr>
            </thead>
            <tbody>
              {other.map((doc) => (
                <tr key={doc.id}>
                  <td>{dateFormat.format(new Date(doc.created))}</td>
                  <td>
                    {doc.kind === "invoice" ? "Invoice" : "Receipt"}
                    {doc.number ? ` ${doc.number}` : ""}
                  </td>
                  <td>{doc.status}</td>
                  <td className="num">{money(doc.amount, doc.currency)}</td>
                  <td className="num">
                    <DocumentLinks
                      invoice={doc.kind === "invoice" ? doc : null}
                      receipt={doc.kind === "receipt" ? doc : null}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <dl className="account-rows">
        <div>
          <dt>Refunds</dt>
          <dd>
            <span className="account-value account-note">
              Unused packs can be refunded within 14 days of purchase. Write to
              us with the date of the purchase, or ask Link support, who can
              refund on our behalf.
            </span>
            <span className="account-hint">
              <a
                className="account-auth-link"
                href={`mailto:${contact}?subject=${encodeURIComponent("Stockwatcher refund request")}`}
              >
                Request a refund
              </a>
            </span>
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * Purchases with their receipts and invoices. Payment methods, billing
 * address and tax IDs belong to the buyer's Link account: Stripe sells each
 * pack as merchant of record, so they are managed at link.com, not here.
 */
export function BillingPortal({
  available,
  contact,
}: {
  available: number;
  contact: string;
}) {
  return (
    <div className="billing-portal">
      <Purchases available={available} contact={contact} />
      <dl className="account-rows">
        <div>
          <dt>Payment methods and billing address</dt>
          <dd>
            <span className="account-value account-note">
              Packs are sold through Link, Stripe's checkout. Link keeps the
              cards and billing address you use at checkout, emails every
              receipt, and lists your orders.
            </span>
            <span className="account-hint">
              <a
                className="account-auth-link"
                href="https://app.link.com"
                rel="noreferrer"
                target="_blank"
              >
                Manage them at link.com
              </a>
            </span>
          </dd>
        </div>
      </dl>
    </div>
  );
}
