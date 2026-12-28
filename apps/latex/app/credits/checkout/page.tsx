import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Checkout } from "@/components/credits/checkout";
import { priceIdSchema } from "@/lib/billing/core";
import { creditsOffered } from "@/lib/billing/meter";
import { listPacks, publishableKey } from "@/lib/billing/stripe";
import { creditCount, money } from "@/lib/billing/words";
import { requireViewer } from "@/lib/viewer";
import "../../dashboard.css";
import "../credits.css";

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const price = priceIdSchema.safeParse((await searchParams).pack);
  const viewer = await requireViewer("/credits");
  if (!viewer || !price.success || !creditsOffered()) redirect("/credits");
  // Without prices, the credits page says that they did not load.
  const pack = (await listPacks().catch(() => [])).find(
    (entry) => entry.id === price.data,
  );
  if (!pack) redirect("/credits");
  return (
    <div className="dashboard credits">
      <header>
        <Link href="/">latex.denizlg24.com</Link>
        {/* Not a Link, so the page it opens has its own security policy. */}
        <a className="quiet-button" href="/credits">
          Cancel
        </a>
      </header>
      <main>
        <h1>{creditCount(pack.credits)}</h1>
        <p>
          {money(pack.amount, pack.currency)}, once. Sold through Link, Stripe’s
          checkout, which emails you the receipt. Your card details go to
          Stripe, not to this site.
        </p>
        <Checkout price={pack.id} publishableKey={publishableKey()} />
      </main>
    </div>
  );
}
