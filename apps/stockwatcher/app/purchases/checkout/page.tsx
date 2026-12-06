import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckoutForm } from "@/components/account/billing/checkout";
import { currentUser } from "@/lib/auth";
import { balance, billingEnabled } from "@/lib/billing/credits";
import { creditPacks, publishableKey, stripeReady } from "@/lib/billing/stripe";
import { checkoutInput } from "@/lib/billing/stripe-core";

export const metadata: Metadata = {
  title: "Checkout · Stockwatcher",
  robots: { index: false, follow: false },
};

const creditFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount / 100);

export default async function CheckoutPage({
  searchParams,
}: PageProps<"/purchases/checkout">) {
  const user = await currentUser();
  if (!user) redirect("/");
  if (user.demo) redirect("/account");
  const key = publishableKey();
  if (!billingEnabled() || !stripeReady() || !key) redirect("/purchases");

  const input = checkoutInput.safeParse({ priceId: (await searchParams).pack });
  const [packs, current] = await Promise.all([
    input.success ? creditPacks().catch(() => []) : Promise.resolve([]),
    balance(user.id),
  ]);
  const pack = input.success
    ? packs.find((item) => item.id === input.data.priceId)
    : undefined;

  const crumbs = (
    <nav className="admin-crumbs" aria-label="Breadcrumb">
      <Link href="/purchases">Purchases</Link>
      <span aria-hidden>/</span>
      <span aria-current="page">Checkout</span>
    </nav>
  );

  if (!pack)
    return (
      <>
        {crumbs}
        <header className="view-header">
          <h1>Checkout</h1>
        </header>
        <p className="empty">
          <strong>That credit pack is no longer offered.</strong>{" "}
          <Link href="/purchases#buy">Choose another pack</Link>.
        </p>
      </>
    );

  return (
    <>
      {crumbs}
      <header className="view-header">
        <h1>Buy {creditFormat.format(pack.credits)} credits</h1>
        <Link href="/purchases#buy" className="checkout-back">
          Choose another pack
        </Link>
      </header>
      <div className="checkout-page">
        <aside className="checkout-summary" aria-labelledby="order">
          <h2 id="order" className="billing-subhead">
            Order
          </h2>
          <dl className="checkout-lines">
            <div>
              <dt>{pack.name}</dt>
              <dd>{money(pack.priceAmount, pack.currency)}</dd>
            </div>
            <div>
              <dt>Credits</dt>
              <dd>{creditFormat.format(pack.credits)}</dd>
            </div>
            <div>
              <dt>Per 100 credits</dt>
              <dd>
                {money(
                  Math.round((pack.priceAmount * 100) / pack.credits),
                  pack.currency,
                )}
              </dd>
            </div>
            <div>
              <dt>Balance now</dt>
              <dd>{creditFormat.format(current.available)}</dd>
            </div>
            <div className="checkout-total">
              <dt>Balance after</dt>
              <dd>{creditFormat.format(current.available + pack.credits)}</dd>
            </div>
          </dl>
          <ul className="checkout-notes">
            <li>
              Sales tax or VAT for your country is added at checkout. A
              promotion code is entered there too.
            </li>
            <li>
              Sold through Link, Stripe's checkout, which emails the receipt.
              Card details never reach Stockwatcher.
            </li>
            <li>
              Purchased credits do not expire. An unused pack can be refunded
              within 14 days.
            </li>
          </ul>
        </aside>
        <section className="checkout-pay" aria-label="Payment">
          <CheckoutForm priceId={pack.id} publishableKey={key} />
        </section>
      </div>
    </>
  );
}
