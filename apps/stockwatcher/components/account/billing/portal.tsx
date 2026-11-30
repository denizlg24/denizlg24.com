"use client";

import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { type FormEvent, useState } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  BillingDetails,
  BillingDocument,
  Card,
  Purchase,
} from "@/lib/billing/portal-core";
import { detailsInput, taxIdTypes } from "@/lib/billing/stripe-core";
import {
  appearance,
  dateFormat,
  errorText,
  fetcher,
  money,
  send,
  stripeFor,
} from "./client";

const creditFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

const taxIdLabels: Record<(typeof taxIdTypes)[number], string> = {
  eu_vat: "EU VAT",
  gb_vat: "UK VAT",
  ch_vat: "Swiss VAT",
  no_vat: "Norwegian VAT",
  us_ein: "US EIN",
  ca_bn: "Canadian BN",
  au_abn: "Australian ABN",
  br_cnpj: "Brazilian CNPJ",
  br_cpf: "Brazilian CPF",
  in_gst: "Indian GST",
};

function Problem({ text }: { text: string }) {
  return text ? (
    <p className="billing-error" role="alert">
      {text}
    </p>
  ) : null;
}

// ── Payment methods ────────────────────────────────────────────────

function AddCardForm({
  onDone,
}: {
  onDone: (paymentMethod: string | null) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!stripe || !elements) return;
    setWorking(true);
    setError("");
    const result = await stripe.confirmSetup({
      elements,
      redirect: "if_required",
      confirmParams: {
        return_url: `${window.location.origin}/account#billing`,
        // Checkout only offers saved cards marked "always".
        payment_method_data: { allow_redisplay: "always" },
      },
    });
    setWorking(false);
    if (result.error) {
      setError(result.error.message ?? "The card was not saved.");
      return;
    }
    const method = result.setupIntent.payment_method;
    onDone(typeof method === "string" ? method : (method?.id ?? null));
  }

  return (
    <form className="billing-card-form" onSubmit={submit}>
      <PaymentElement options={{ layout: "tabs" }} />
      <Problem text={error} />
      <div className="row-actions">
        <Button type="submit" size="sm" disabled={!stripe || working}>
          {working ? "Saving…" : "Save card"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={working}
          onClick={() => onDone(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PaymentMethods({ publishableKey }: { publishableKey: string }) {
  const { data, error, isLoading, mutate } = useSWR<{ cards: Card[] }>(
    "/api/billing/cards",
    fetcher,
  );
  const [setupSecret, setSetupSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const cards = data?.cards ?? [];

  async function act(id: string, run: () => Promise<unknown>) {
    setBusy(id);
    setProblem("");
    try {
      await run();
      await mutate();
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      setBusy(null);
    }
  }

  const makeDefault = (id: string) =>
    act(id, () =>
      send(`/api/billing/cards/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ default: true }),
      }),
    );

  const remove = (card: Card) => {
    if (card.isDefault && confirming !== card.id) {
      setConfirming(card.id);
      return;
    }
    setConfirming(null);
    return act(card.id, () =>
      send(`/api/billing/cards/${card.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmDefault: card.isDefault }),
      }),
    );
  };

  async function startAdd() {
    setBusy("new");
    setProblem("");
    try {
      const started = await send<{ client_secret: string }>(
        "/api/billing/cards",
        { method: "POST" },
      );
      setSetupSecret(started.client_secret);
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      setBusy(null);
    }
  }

  async function added(paymentMethod: string | null) {
    setSetupSecret(null);
    if (!paymentMethod) return;
    // The server checks the card, makes it the default if there is none and
    // drops the cached list before it is fetched again.
    await act(paymentMethod, () =>
      send(`/api/billing/cards/${paymentMethod}`, { method: "POST" }),
    );
  }

  return (
    <div className="billing-block">
      <header className="section-head">
        <div>
          <h3>Payment methods</h3>
          <p>
            Cards saved here or at checkout are offered when you buy credits.
          </p>
        </div>
        {setupSecret ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={startAdd}
          >
            {busy === "new" ? "Opening…" : "Add card"}
          </Button>
        )}
      </header>
      <Problem text={problem || (error ? errorText(error) : "")} />
      {isLoading ? (
        <p className="meta">Loading cards…</p>
      ) : cards.length ? (
        <ul className="billing-cards">
          {cards.map((card) => (
            <li key={card.id}>
              <span className="billing-card-name">
                <strong>{card.brand.toUpperCase()}</strong> ···· {card.last4}
              </span>
              <span className="meta">
                Expires {String(card.expMonth).padStart(2, "0")}/
                {String(card.expYear).slice(-2)}
              </span>
              {card.isDefault ? (
                <span className="billing-badge">Default</span>
              ) : null}
              <span className="row-actions row-actions-end">
                {card.isDefault ? null : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => makeDefault(card.id)}
                  >
                    Make default
                  </Button>
                )}
                {confirming === card.id ? (
                  <>
                    <span className="billing-error">
                      Remove your default card?
                    </span>
                    <Button
                      size="xs"
                      variant="destructive"
                      disabled={busy !== null}
                      onClick={() => remove(card)}
                    >
                      Remove
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setConfirming(null)}
                    >
                      Keep
                    </Button>
                  </>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => remove(card)}
                  >
                    {busy === card.id ? "Working…" : "Remove"}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">
          <strong>No saved cards.</strong> Cards you add here, or save at
          checkout, appear here.
        </p>
      )}
      {setupSecret ? (
        <Elements
          stripe={stripeFor(publishableKey)}
          options={{ clientSecret: setupSecret, appearance }}
        >
          <AddCardForm onDone={added} />
        </Elements>
      ) : null}
    </div>
  );
}

// ── Billing details and tax IDs ────────────────────────────────────

type DetailsForm = {
  name: string;
  email: string;
  line1: string;
  line2: string;
  city: string;
  postal_code: string;
  state: string;
  country: string;
};

const formFrom = (details: BillingDetails | null): DetailsForm => ({
  name: details?.name ?? "",
  email: details?.email ?? "",
  line1: details?.address?.line1 ?? "",
  line2: details?.address?.line2 ?? "",
  city: details?.address?.city ?? "",
  postal_code: details?.address?.postal_code ?? "",
  state: details?.address?.state ?? "",
  country: details?.address?.country ?? "",
});

const fields: { key: keyof DetailsForm; label: string; auto: string }[] = [
  { key: "name", label: "Name or company", auto: "name" },
  { key: "email", label: "Billing email", auto: "email" },
  { key: "line1", label: "Address", auto: "address-line1" },
  { key: "line2", label: "Address line 2", auto: "address-line2" },
  { key: "city", label: "City", auto: "address-level2" },
  { key: "postal_code", label: "Postal code", auto: "postal-code" },
  { key: "state", label: "State or region", auto: "address-level1" },
  { key: "country", label: "Country (2-letter code)", auto: "country" },
];

function DetailsEditor({
  details,
  onSaved,
  onCancel,
}: {
  details: BillingDetails | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => formFrom(details));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = detailsInput.safeParse({
      name: form.name,
      email: form.email,
      address: {
        line1: form.line1,
        line2: form.line2,
        city: form.city,
        postal_code: form.postal_code,
        state: form.state,
        country: form.country,
      },
    });
    if (!parsed.success) {
      setError(
        "Fill in a name, a valid email, the first address line, the city and a two-letter country code.",
      );
      return;
    }
    setWorking(true);
    setError("");
    try {
      await send("/api/billing/details", {
        method: "PUT",
        body: JSON.stringify(parsed.data),
      });
      onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWorking(false);
    }
  }

  return (
    <form className="billing-form" onSubmit={save}>
      {fields.map((field) => (
        <label key={field.key}>
          {field.label}
          <Input
            value={form[field.key]}
            autoComplete={field.auto}
            maxLength={field.key === "country" ? 2 : 200}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                [field.key]: event.target.value,
              }))
            }
          />
        </label>
      ))}
      <Problem text={error} />
      <div className="row-actions">
        <Button type="submit" size="sm" disabled={working}>
          {working ? "Saving…" : "Save details"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TaxIds({
  taxIds,
  onChange,
}: {
  taxIds: BillingDetails["taxIds"];
  onChange: () => Promise<unknown>;
}) {
  const [type, setType] = useState<(typeof taxIdTypes)[number]>("eu_vat");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function run(id: string, request: () => Promise<unknown>) {
    setBusy(id);
    setError("");
    try {
      await request();
      await onChange();
      return true;
    } catch (reason) {
      setError(errorText(reason));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await run("new", () =>
      send("/api/billing/tax-ids", {
        method: "POST",
        body: JSON.stringify({ type, value }),
      }),
    );
    if (ok) setValue("");
  }

  return (
    <div className="billing-tax-ids">
      {taxIds.length ? (
        <ul className="billing-cards">
          {taxIds.map((taxId) => (
            <li key={taxId.id}>
              <span className="billing-card-name">
                <strong>
                  {taxIdLabels[taxId.type as keyof typeof taxIdLabels] ??
                    taxId.type}
                </strong>{" "}
                {taxId.value}
              </span>
              {taxId.status ? (
                <span className="meta">{taxId.status}</span>
              ) : null}
              <span className="row-actions row-actions-end">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() =>
                    run(taxId.id, () =>
                      send(`/api/billing/tax-ids/${taxId.id}`, {
                        method: "DELETE",
                      }),
                    )
                  }
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="access-token-form" onSubmit={add}>
        <label>
          Tax ID type
          <select
            value={type}
            onChange={(event) =>
              setType(event.target.value as (typeof taxIdTypes)[number])
            }
          >
            {taxIdTypes.map((item) => (
              <option key={item} value={item}>
                {taxIdLabels[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Number
          <Input
            value={value}
            maxLength={40}
            placeholder="PT123456789"
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={busy !== null || value.trim().length < 2}
        >
          {busy === "new" ? "Adding…" : "Add tax ID"}
        </Button>
      </form>
      <Problem text={error} />
    </div>
  );
}

function BillingDetailsBlock() {
  const { data, error, isLoading, mutate } = useSWR<{
    details: BillingDetails | null;
  }>("/api/billing/details", fetcher);
  const [editing, setEditing] = useState(false);
  const details = data?.details ?? null;
  const address = details?.address;
  const addressText = address
    ? [
        address.line1,
        address.line2,
        [address.postal_code, address.city].filter(Boolean).join(" "),
        address.state,
        address.country,
      ]
        .filter(Boolean)
        .join(", ")
    : "";

  return (
    <div className="billing-block">
      <header className="section-head">
        <div>
          <h3>Billing details</h3>
          <p>Shown on your invoices and receipts.</p>
        </div>
        {editing ? null : (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
      </header>
      <Problem text={error ? errorText(error) : ""} />
      {editing ? (
        <DetailsEditor
          details={details}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void mutate();
          }}
        />
      ) : isLoading ? (
        <p className="meta">Loading details…</p>
      ) : (
        <dl className="account-rows">
          <div>
            <dt>Name</dt>
            <dd>
              <span className="account-value">
                {details?.name || "Not set"}
              </span>
            </dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>
              <span className="account-value">
                {details?.email || "Not set"}
              </span>
            </dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>
              <span className="account-value">{addressText || "Not set"}</span>
            </dd>
          </div>
        </dl>
      )}
      <TaxIds taxIds={details?.taxIds ?? []} onChange={() => mutate()} />
    </div>
  );
}

// ── Purchases, invoices and receipts ───────────────────────────────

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
                    {purchase.amount !== null && purchase.currency
                      ? money(purchase.amount, purchase.currency)
                      : "—"}
                  </td>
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
              us with the date of the purchase.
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

/** Cards, billing details, tax IDs, invoices and receipts, all in this page. */
export function BillingPortal({
  publishableKey,
  available,
  contact,
}: {
  publishableKey: string;
  available: number;
  contact: string;
}) {
  return (
    <div className="billing-portal">
      <Purchases available={available} contact={contact} />
      <PaymentMethods publishableKey={publishableKey} />
      <BillingDetailsBlock />
    </div>
  );
}
