import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import {
  BillingDetailsPanel,
  PaymentMethods,
  PurchaseHistory,
} from "@/components/account/billing/portal";
import { BuyCredits } from "@/components/account/billing-actions";
import { currentUser } from "@/lib/auth";
import {
  balance,
  billingEnabled,
  type LedgerEntry,
  ledger,
  usageByDay,
} from "@/lib/billing/credits";
import { creditPacks, publishableKey, stripeReady } from "@/lib/billing/stripe";
import { sessionInput } from "@/lib/billing/stripe-core";
import { legal } from "@/lib/legal";
import { listThreads } from "@/lib/memory";

const creditFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const stampFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

const signed = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${creditFormat.format(Math.abs(value))}`;

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount / 100);

const kindLabel: Record<string, string> = {
  free_reset: "Monthly free credits",
  purchase: "Purchase",
  refund: "Refund",
  usage: "Assistant",
  adjust: "Adjustment",
};

const sourceLabel: Record<string, string> = {
  chat: "Assistant",
  brief: "Daily brief",
  routine: "Routine",
  "supply-chain": "Supply chain",
};

function describe(entry: LedgerEntry, titles: Map<string, string>) {
  if (entry.kind === "usage") {
    const source = sourceLabel[entry.source ?? ""] ?? "Assistant";
    const thread = entry.threadId ? titles.get(entry.threadId) : undefined;
    return thread ? `${source} · ${thread}` : source;
  }
  if (entry.kind === "purchase" && typeof entry.meta.product === "string")
    return entry.meta.amount === 0
      ? `${entry.meta.product} · no charge`
      : entry.meta.product;
  return kindLabel[entry.kind] ?? entry.kind;
}

function SectionHead({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="section-head">
      <div>
        <h2 id={id}>{title}</h2>
        {children ? <p>{children}</p> : null}
      </div>
    </header>
  );
}

export default async function PurchasesPage({
  searchParams,
}: PageProps<"/purchases">) {
  const user = await currentUser();
  if (!user) redirect("/");
  if (user.demo) redirect("/account");
  const { checkout } = await searchParams;

  if (!billingEnabled())
    return (
      <>
        <header className="view-header">
          <h1>Purchases</h1>
        </header>
        <p className="empty">
          <strong>Credits are off.</strong> The assistant is not metered on this
          installation, so there is nothing to buy.
        </p>
      </>
    );

  const purchasable = stripeReady();
  const [current, entries, days, threads, packs] = await Promise.all([
    balance(user.id),
    ledger(user.id, 100),
    usageByDay(user.id, 30),
    listThreads(user.id).catch(() => []),
    purchasable ? creditPacks().catch(() => []) : Promise.resolve([]),
  ]);
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const spent30 = days.reduce((sum, day) => sum + day.credits, 0);
  const returned = sessionInput.safeParse({ id: checkout });

  const sections = [
    { id: "balance", label: "Balance" },
    { id: "buy", label: "Buy credits" },
    ...(purchasable
      ? [
          { id: "history", label: "Purchase history" },
          { id: "cards", label: "Payment methods" },
          { id: "details", label: "Billing details" },
        ]
      : []),
    { id: "usage", label: "Usage" },
    { id: "ledger", label: "Credit history" },
  ];

  return (
    <>
      <header className="view-header">
        <h1>Purchases</h1>
      </header>
      <nav className="account-index" aria-label="Purchases sections">
        {sections.map((section) => (
          <a key={section.id} href={`#${section.id}`}>
            {section.label}
          </a>
        ))}
      </nav>

      <section className="section" aria-labelledby="balance">
        <SectionHead id="balance" title="Balance">
          {`1 credit is 1 cent of assistant work; market data is free. Free credits reset to ${creditFormat.format(current.freeMonthly)} on ${dayFormat.format(new Date(current.resetsAt))}. Purchased credits do not expire.`}
        </SectionHead>
        <div className="stat-row">
          <div className="figure figure-lg">
            <span className="figure-label">Available</span>
            <strong
              className={`figure-value${current.available <= 0 ? " negative" : ""}`}
            >
              {creditFormat.format(current.available)}
            </strong>
            <span className="figure-sub">credits</span>
          </div>
          <div className="figure">
            <span className="figure-label">Free this month</span>
            <strong className="figure-value">
              {creditFormat.format(Math.max(current.free, 0))}
            </strong>
            <span className="figure-sub">
              of {creditFormat.format(current.freeMonthly)}
            </span>
          </div>
          <div className="figure">
            <span className="figure-label">Purchased</span>
            <strong className="figure-value">
              {creditFormat.format(current.paid)}
            </strong>
            <span className="figure-sub">no expiry</span>
          </div>
          <div className="figure">
            <span className="figure-label">Used</span>
            <strong className="figure-value">
              {creditFormat.format(spent30)}
            </strong>
            <span className="figure-sub">last 30 days</span>
          </div>
          {current.held > 0 ? (
            <div className="figure">
              <span className="figure-label">Reserved</span>
              <strong className="figure-value">
                {creditFormat.format(current.held)}
              </strong>
              <span className="figure-sub">requests running</span>
            </div>
          ) : null}
        </div>
      </section>

      <section className="section" aria-labelledby="buy">
        <SectionHead id="buy" title="Buy credits">
          One-time packs, paid through Stripe without leaving this page. A
          promotion code is entered at checkout.
        </SectionHead>
        {!purchasable ? (
          <p className="empty">
            <strong>Purchases are not open yet.</strong> Your free monthly
            credits still work.
          </p>
        ) : packs.length ? (
          <BuyCredits
            publishableKey={publishableKey() ?? ""}
            returnedSession={returned.success ? returned.data.id : null}
            packs={packs.map((pack) => ({
              id: pack.id,
              name: pack.name,
              credits: creditFormat.format(pack.credits),
              price: money(pack.priceAmount, pack.currency),
              per100: money(
                Math.round((pack.priceAmount * 100) / pack.credits),
                pack.currency,
              ),
            }))}
          />
        ) : (
          <p className="empty">
            <strong>No packs are on sale right now.</strong> Try again later.
          </p>
        )}
      </section>

      {purchasable ? (
        <>
          <section className="section" aria-labelledby="history">
            <SectionHead id="history" title="Purchase history">
              Every pack bought, refunded or charged back. Open one for its
              invoice, receipt and refund status. Unused packs can be refunded
              within 14 days of purchase.
            </SectionHead>
            <PurchaseHistory contact={legal.contact} />
          </section>

          <section className="section" aria-labelledby="cards">
            <SectionHead id="cards" title="Payment methods">
              Cards are entered into Stripe's own fields and never reach
              Stockwatcher; Stripe keeps them on your customer record. Checkout
              runs through Link, which keeps its own saved cards.{" "}
              <a
                className="account-auth-link"
                href="https://app.link.com"
                rel="noreferrer"
                target="_blank"
              >
                Manage those at link.com
              </a>
              .
            </SectionHead>
            <PaymentMethods publishableKey={publishableKey() ?? ""} />
          </section>

          <section className="section" aria-labelledby="details">
            <SectionHead id="details" title="Billing details">
              The name, email, phone and address Stripe keeps on your customer
              record. Checkout asks for the billing address it uses for tax, and
              Link may use the one saved with it.
            </SectionHead>
            <BillingDetailsPanel />
          </section>
        </>
      ) : null}

      <section className="section" aria-labelledby="usage">
        <SectionHead id="usage" title="Usage by day">
          Last 30 days · UTC
        </SectionHead>
        {days.length ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="num">Requests</th>
                  <th className="num">Credits</th>
                </tr>
              </thead>
              <tbody>
                {[...days].reverse().map((day) => (
                  <tr key={day.day}>
                    <td>
                      {dayFormat.format(new Date(`${day.day}T00:00:00Z`))}
                    </td>
                    <td className="num">{day.runs}</td>
                    <td className="num">{creditFormat.format(day.credits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">
            <strong>No usage yet.</strong> Ask the assistant something to see it
            here.
          </p>
        )}
      </section>

      <section className="section" aria-labelledby="ledger">
        <SectionHead id="ledger" title="Credit history">
          Latest 100 entries · UTC
        </SectionHead>
        {entries.length ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What</th>
                  <th className="num">Credits</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>{stampFormat.format(new Date(entry.createdAt))}</td>
                    <td>{describe(entry, titles)}</td>
                    <td
                      className={`num ${entry.credits > 0 ? "positive" : entry.credits < 0 ? "negative" : "neutral"}`}
                    >
                      {signed(entry.credits)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">
            <strong>No credit history yet.</strong> Monthly credits, packs and
            usage appear here as they happen.
          </p>
        )}
      </section>
    </>
  );
}
