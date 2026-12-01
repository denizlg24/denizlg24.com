"use client";

import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { ArrowUpRight, Download, FileText } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type {
  BillingDocument,
  Purchase,
  RefundState,
} from "@/lib/billing/portal-core";
import {
  type BillingDetails,
  type Card,
  detailsInput,
} from "@/lib/billing/stripe-core";
import {
  appearanceFor,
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

function Problem({ text }: { text: string }) {
  return text ? (
    <p className="billing-error" role="alert">
      {text}
    </p>
  ) : null;
}

const DOCUMENTS = "/api/billing/documents";

// ── Purchase history ───────────────────────────────────────────────

const kindLabel: Record<Purchase["kind"], string> = {
  purchase: "Credit pack",
  refund: "Refund",
  chargeback: "Chargeback",
  "chargeback reversed": "Chargeback reversed",
};

const what = (purchase: Purchase) =>
  purchase.kind === "purchase"
    ? (purchase.product ?? kindLabel.purchase)
    : kindLabel[purchase.kind];

const amountText = (purchase: Purchase) =>
  purchase.free
    ? "No charge"
    : purchase.amount !== null && purchase.currency
      ? money(purchase.amount, purchase.currency)
      : "—";

/** A short refund state for the table; the dialog explains it in full. */
function RefundBadge({ refund }: { refund: RefundState | null }) {
  if (!refund) return <span className="meta">—</span>;
  switch (refund.status) {
    case "free":
      return <Badge variant="secondary">Free</Badge>;
    case "refunded":
      return <Badge variant="outline">Refunded</Badge>;
    case "partial":
      return <Badge variant="outline">Partly refunded</Badge>;
    case "none":
      return refund.eligible && refund.until ? (
        <span className="meta">
          Refundable until {dateFormat.format(new Date(refund.until))}
        </span>
      ) : (
        <span className="meta">—</span>
      );
  }
}

function refundRequestHref(contact: string, purchase: Purchase) {
  const lines = [
    "Please refund this Stockwatcher credit pack.",
    "",
    `Pack: ${what(purchase)}`,
    `Bought: ${dateFormat.format(new Date(purchase.createdAt))}`,
    `Amount: ${amountText(purchase)}`,
    `Order: ${purchase.orderId ?? purchase.id}`,
    purchase.invoice?.number ? `Invoice: ${purchase.invoice.number}` : "",
  ].filter((line, index) => index < 2 || line);
  return `mailto:${contact}?subject=${encodeURIComponent("Stockwatcher refund request")}&body=${encodeURIComponent(lines.join("\n"))}`;
}

/** What can happen about a refund for one purchase, in plain words. */
function RefundPanel({
  purchase,
  contact,
}: {
  purchase: Purchase;
  contact: string;
}) {
  const refund = purchase.refund;
  if (!refund) return null;
  const refunded =
    refund.refundedAmount && purchase.currency
      ? money(refund.refundedAmount, purchase.currency)
      : null;
  let text: string;
  switch (refund.status) {
    case "free":
      text =
        "A promotion code covered this pack, so nothing was charged and there is nothing to refund.";
      break;
    case "refunded":
      text = `Refunded${refunded ? ` (${refunded})` : ""}. ${creditFormat.format(refund.reversedCredits)} credits were taken back.`;
      break;
    case "partial":
      text = `Partly refunded${refunded ? ` (${refunded} so far)` : ""}. ${creditFormat.format(refund.reversedCredits)} credits were taken back.`;
      break;
    case "none":
      text =
        !refund.eligible && purchase.provider === "stripe"
          ? "Not refunded. Packs can be refunded within 14 days of purchase."
          : "Not refunded.";
  }
  return (
    <div className="billing-refund">
      <p>{text}</p>
      {refund.eligible && refund.until ? (
        <p className="account-hint">
          <span>
            {`You can ask for a refund until ${dateFormat.format(new Date(refund.until))}. We refund unused credits to the card you paid with; the credits are taken back from your balance.`}
          </span>
          <a
            className="account-auth-link"
            href={refundRequestHref(contact, purchase)}
          >
            Request a refund
          </a>
        </p>
      ) : null}
    </div>
  );
}

function DocumentRows({ doc }: { doc: BillingDocument }) {
  return (
    <div>
      <dt>{doc.kind === "invoice" ? "Invoice" : "Receipt"}</dt>
      <dd>
        <span className="account-value">
          {doc.number ?? "—"}
          <span className="meta">{` · ${doc.status}`}</span>
        </span>
        <span className="account-hint">
          {money(doc.amount, doc.currency)}
          {doc.amountRefunded > 0
            ? ` · ${money(doc.amountRefunded, doc.currency)} refunded`
            : ""}
        </span>
      </dd>
    </div>
  );
}

/** Opens one of the user's invoice PDFs through the app, never Stripe's link. */
function InvoiceActions({ invoice }: { invoice: BillingDocument }) {
  if (!invoice.pdf) return null;
  const href = `/api/billing/invoices/${encodeURIComponent(invoice.id)}`;
  return (
    <>
      <Button asChild size="sm" variant="outline">
        <a href={href} target="_blank" rel="noopener">
          <FileText aria-hidden /> View invoice PDF
        </a>
      </Button>
      <Button asChild size="sm" variant="ghost">
        <a href={`${href}?download=1`} download>
          <Download aria-hidden /> Download
        </a>
      </Button>
    </>
  );
}

function ReceiptAction({ receipt }: { receipt: BillingDocument }) {
  if (!receipt.url) return null;
  return (
    <Button asChild size="sm" variant="ghost">
      <a href={receipt.url} target="_blank" rel="noreferrer">
        Stripe receipt <ArrowUpRight aria-hidden />
      </a>
    </Button>
  );
}

/** One purchase in full: amounts, documents and its refund state. */
function PurchaseDialog({
  purchase,
  contact,
  onClose,
}: {
  purchase: Purchase | null;
  contact: string;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={purchase !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className="billing-dialog">
        {purchase ? (
          <>
            <DialogHeader>
              <DialogTitle>{what(purchase)}</DialogTitle>
              <DialogDescription>
                {dateFormat.format(new Date(purchase.createdAt))}
                {purchase.provider === "polar"
                  ? " · bought before Stockwatcher moved to Stripe"
                  : ""}
              </DialogDescription>
            </DialogHeader>
            <dl className="account-rows">
              <div>
                <dt>Credits</dt>
                <dd>
                  <span className="account-value">
                    {`${purchase.credits >= 0 ? "+" : "−"}${creditFormat.format(Math.abs(purchase.credits))}`}
                  </span>
                </dd>
              </div>
              <div>
                <dt>{purchase.kind === "purchase" ? "Paid" : "Amount"}</dt>
                <dd>
                  <span className="account-value">{amountText(purchase)}</span>
                  {purchase.free ? (
                    <span className="account-hint">Promotion code</span>
                  ) : null}
                </dd>
              </div>
              {purchase.invoice ? (
                <DocumentRows doc={purchase.invoice} />
              ) : null}
              {purchase.receipt ? (
                <DocumentRows doc={purchase.receipt} />
              ) : null}
            </dl>
            <RefundPanel purchase={purchase} contact={contact} />
            {purchase.invoice || purchase.receipt ? (
              <div className="row-actions">
                {purchase.invoice ? (
                  <InvoiceActions invoice={purchase.invoice} />
                ) : null}
                {purchase.receipt ? (
                  <ReceiptAction receipt={purchase.receipt} />
                ) : null}
              </div>
            ) : purchase.kind === "purchase" && !purchase.free ? (
              <p className="meta">
                Stripe emailed the receipt for this purchase. Its invoice shows
                here once Stripe lists it.
              </p>
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** An invoice or receipt with no ledger row, e.g. one Stripe issued separately. */
function DocumentDialog({
  doc,
  onClose,
}: {
  doc: BillingDocument | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="billing-dialog">
        {doc ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {doc.kind === "invoice" ? "Invoice" : "Receipt"}
                {doc.number ? ` ${doc.number}` : ""}
              </DialogTitle>
              <DialogDescription>
                {dateFormat.format(new Date(doc.created))}
                {doc.description ? ` · ${doc.description}` : ""}
              </DialogDescription>
            </DialogHeader>
            <dl className="account-rows">
              <DocumentRows doc={doc} />
            </dl>
            <div className="row-actions">
              {doc.kind === "invoice" ? (
                <InvoiceActions invoice={doc} />
              ) : (
                <ReceiptAction receipt={doc} />
              )}
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Every pack bought, refunded or charged back, joined to its invoice and
 * receipt, with refund status and requests. Documents open in a dialog.
 */
export function PurchaseHistory({ contact }: { contact: string }) {
  const { data, error, isLoading } = useSWR<{
    documents: BillingDocument[];
    purchases: Purchase[];
  }>(DOCUMENTS, fetcher);
  const [open, setOpen] = useState<Purchase | null>(null);
  const [openDoc, setOpenDoc] = useState<BillingDocument | null>(null);
  const purchases = data?.purchases ?? [];
  const linked = new Set(
    purchases.flatMap((purchase) =>
      [purchase.invoice?.id, purchase.receipt?.id].filter(Boolean),
    ),
  );
  const other = (data?.documents ?? []).filter((doc) => !linked.has(doc.id));

  return (
    <div className="billing-block">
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
                <th aria-label="Details" />
              </tr>
            </thead>
            <tbody>
              {purchases.map((purchase) => (
                <tr key={purchase.id}>
                  <td>{dateFormat.format(new Date(purchase.createdAt))}</td>
                  <td>{what(purchase)}</td>
                  <td
                    className={`num ${purchase.credits >= 0 ? "positive" : "negative"}`}
                  >
                    {`${purchase.credits >= 0 ? "+" : "−"}${creditFormat.format(Math.abs(purchase.credits))}`}
                  </td>
                  <td className="num">{amountText(purchase)}</td>
                  <td>
                    <RefundBadge refund={purchase.refund} />
                  </td>
                  <td className="num">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setOpen(purchase)}
                    >
                      Details
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          <strong>No purchases yet.</strong> Packs you buy appear here with
          their invoices and receipts.
        </p>
      )}
      {other.length ? (
        <>
          <h3 className="billing-subhead">Other documents</h3>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Document</th>
                  <th>Status</th>
                  <th className="num">Amount</th>
                  <th aria-label="Details" />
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
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setOpenDoc(doc)}
                      >
                        View
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      <PurchaseDialog
        purchase={open}
        contact={contact}
        onClose={() => setOpen(null)}
      />
      <DocumentDialog doc={openDoc} onClose={() => setOpenDoc(null)} />
    </div>
  );
}

// ── Payment methods ────────────────────────────────────────────────

const CARDS = "/api/billing/cards";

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
        return_url: `${window.location.origin}/purchases#cards`,
        // Stripe shows a saved card to its customer again only when "always".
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

const expiry = (card: Card) =>
  `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}`;

/** Saved cards with the Stripe Payment Element for adding one. */
export function PaymentMethods({ publishableKey }: { publishableKey: string }) {
  const { data, error, isLoading, mutate } = useSWR<{ cards: Card[] }>(
    CARDS,
    fetcher,
  );
  const [setupSecret, setSetupSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Card | null>(null);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const cards = data?.cards ?? [];

  async function act(id: string, run: () => Promise<unknown>, done: string) {
    setBusy(id);
    setProblem("");
    setNotice("");
    try {
      await run();
      await mutate();
      setNotice(done);
      return true;
    } catch (reason) {
      setProblem(errorText(reason));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const makeDefault = (card: Card) =>
    act(
      card.id,
      () =>
        send(`${CARDS}/${card.id}`, {
          method: "PATCH",
          body: JSON.stringify({ default: true }),
        }),
      `${card.brand.toUpperCase()} ending ${card.last4} is now your default card.`,
    );

  const remove = (card: Card, confirmDefault: boolean) =>
    act(
      card.id,
      () =>
        send(`${CARDS}/${card.id}`, {
          method: "DELETE",
          body: JSON.stringify({ confirmDefault }),
        }),
      `${card.brand.toUpperCase()} ending ${card.last4} was removed.`,
    );

  async function startAdd() {
    setBusy("new");
    setProblem("");
    setNotice("");
    try {
      const started = await send<{ client_secret: string }>(CARDS, {
        method: "POST",
      });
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
    // The server checks the card is this account's, makes it the default if
    // there is none and drops the cached list before it is fetched again.
    await act(
      paymentMethod,
      () => send(`${CARDS}/${paymentMethod}`, { method: "POST" }),
      "Card saved.",
    );
  }

  // A confirmation that had to leave the page (a bank's 3-D Secure check)
  // comes back to /purchases with the SetupIntent in the query. Finish it as
  // the in-page path does, once, and drop the parameters from the address.
  const returned = useRef(false);
  useEffect(() => {
    if (returned.current || !publishableKey) return;
    const params = new URLSearchParams(window.location.search);
    const secret = params.get("setup_intent_client_secret");
    if (!secret) return;
    returned.current = true;
    for (const key of [
      "setup_intent",
      "setup_intent_client_secret",
      "redirect_status",
    ])
      params.delete(key);
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
    (async () => {
      const stripe = await stripeFor(publishableKey);
      const result = await stripe?.retrieveSetupIntent(secret);
      const intent = result?.setupIntent;
      if (intent?.status === "succeeded") {
        const method = intent.payment_method;
        await added(typeof method === "string" ? method : (method?.id ?? null));
      } else if (intent?.status === "processing") {
        setNotice("Your bank is still confirming the card.");
      } else {
        setProblem(
          result?.error?.message ??
            intent?.last_setup_error?.message ??
            "The card was not saved.",
        );
      }
    })().catch((reason) => setProblem(errorText(reason)));
  }, [publishableKey]);

  return (
    <div className="billing-block">
      <div className="row-actions">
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
      </div>
      {notice ? (
        <p className="account-notice" role="status">
          {notice}
        </p>
      ) : null}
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
              <span className="meta">Expires {expiry(card)}</span>
              {card.isDefault ? (
                <Badge variant="secondary">Default</Badge>
              ) : null}
              <span className="row-actions row-actions-end">
                {card.isDefault ? null : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => makeDefault(card)}
                  >
                    Make default
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() =>
                    card.isDefault ? setConfirming(card) : remove(card, false)
                  }
                >
                  {busy === card.id ? "Working…" : "Remove"}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">
          <strong>No saved cards.</strong> Cards you add here are kept on your
          Stripe customer record.
        </p>
      )}
      {setupSecret ? (
        <Elements
          stripe={stripeFor(publishableKey)}
          options={{ clientSecret: setupSecret, appearance: appearanceFor() }}
        >
          <AddCardForm onDone={added} />
        </Elements>
      ) : null}
      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove your default card?</DialogTitle>
            <DialogDescription>
              {confirming
                ? `${confirming.brand.toUpperCase()} ending ${confirming.last4} is your default card. ${cards.length > 1 ? "Your next saved card becomes the default." : "You will have no saved card left here."}`
                : null}
            </DialogDescription>
          </DialogHeader>
          <div className="row-actions">
            <Button
              size="sm"
              variant="destructive"
              disabled={busy !== null}
              onClick={async () => {
                const card = confirming;
                setConfirming(null);
                if (card) await remove(card, true);
              }}
            >
              Remove card
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(null)}
            >
              Keep it
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Billing details ────────────────────────────────────────────────

const DETAILS = "/api/billing/details";

type DetailsForm = {
  name: string;
  email: string;
  phone: string;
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
  phone: details?.phone ?? "",
  line1: details?.address?.line1 ?? "",
  line2: details?.address?.line2 ?? "",
  city: details?.address?.city ?? "",
  postal_code: details?.address?.postal_code ?? "",
  state: details?.address?.state ?? "",
  country: details?.address?.country ?? "",
});

const fields: {
  key: keyof DetailsForm;
  label: string;
  auto: string;
  type?: string;
  max: number;
}[] = [
  { key: "name", label: "Name or company", auto: "name", max: 200 },
  {
    key: "email",
    label: "Billing email",
    auto: "email",
    type: "email",
    max: 254,
  },
  {
    key: "phone",
    label: "Phone (optional)",
    auto: "tel",
    type: "tel",
    max: 32,
  },
  { key: "line1", label: "Address", auto: "address-line1", max: 200 },
  {
    key: "line2",
    label: "Address line 2 (optional)",
    auto: "address-line2",
    max: 200,
  },
  { key: "city", label: "City", auto: "address-level2", max: 100 },
  { key: "postal_code", label: "Postal code", auto: "postal-code", max: 20 },
  { key: "state", label: "State or region", auto: "address-level1", max: 100 },
  {
    key: "country",
    label: "Country (2-letter code, e.g. PT)",
    auto: "country",
    max: 2,
  },
];

function addressLines(details: BillingDetails) {
  const address = details.address;
  if (!address) return [];
  return [
    address.line1,
    address.line2,
    [address.postal_code, address.city].filter(Boolean).join(" "),
    [address.state, address.country].filter(Boolean).join(", "),
  ].filter((line): line is string => Boolean(line));
}

/** Name, email, phone and address on the billing profile, edited in place. */
export function BillingDetailsPanel() {
  const { data, error, isLoading, mutate } = useSWR<{
    details: BillingDetails | null;
  }>(DETAILS, fetcher);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<DetailsForm>(() => formFrom(null));
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);
  const details = data?.details ?? null;

  function edit() {
    setForm(formFrom(details));
    setProblem("");
    setSaved(false);
    setEditing(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = detailsInput.safeParse({
      name: form.name,
      email: form.email,
      phone: form.phone,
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
      setProblem(
        "Fill in a name, a valid email, the first address line, the city and a two-letter country code. A phone number may use digits, spaces, +, - and brackets.",
      );
      return;
    }
    setWorking(true);
    setProblem("");
    try {
      const result = await send<{ details: BillingDetails }>(DETAILS, {
        method: "PUT",
        body: JSON.stringify(parsed.data),
      });
      await mutate(result, { revalidate: false });
      setEditing(false);
      setSaved(true);
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      setWorking(false);
    }
  }

  if (editing)
    return (
      <form className="billing-form" onSubmit={save}>
        {fields.map((field) => (
          <label key={field.key}>
            {field.label}
            <Input
              value={form[field.key]}
              type={field.type ?? "text"}
              autoComplete={field.auto}
              maxLength={field.max}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  [field.key]: event.target.value,
                }))
              }
            />
          </label>
        ))}
        <Problem text={problem} />
        <div className="row-actions">
          <Button type="submit" size="sm" disabled={working}>
            {working ? "Saving…" : "Save details"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={working}
            onClick={() => setEditing(false)}
          >
            Cancel
          </Button>
        </div>
      </form>
    );

  return (
    <div className="billing-block">
      {saved ? (
        <p className="account-notice" role="status">
          Billing details saved.
        </p>
      ) : null}
      <Problem text={error ? errorText(error) : ""} />
      {isLoading ? (
        <p className="meta">Loading billing details…</p>
      ) : (
        <dl className="account-rows">
          <div>
            <dt>Name</dt>
            <dd>
              <span className="account-value">{details?.name ?? "—"}</span>
            </dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>
              <span className="account-value">{details?.email ?? "—"}</span>
            </dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>
              <span className="account-value">{details?.phone ?? "—"}</span>
            </dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>
              <span className="account-value">
                {details && addressLines(details).length
                  ? addressLines(details).map((line) => (
                      <span key={line} className="billing-address-line">
                        {line}
                      </span>
                    ))
                  : "—"}
              </span>
            </dd>
          </div>
        </dl>
      )}
      <div className="row-actions">
        <Button size="sm" variant="outline" disabled={isLoading} onClick={edit}>
          {details ? "Edit details" : "Add details"}
        </Button>
      </div>
    </div>
  );
}
