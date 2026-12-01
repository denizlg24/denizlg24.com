"use client";

import {
  EmbeddedCheckout,
  EmbeddedCheckoutProvider,
} from "@stripe/react-stripe-js";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { mutate } from "swr";
import {
  awaitCredits,
  errorText,
  send,
  stripeFor,
} from "@/components/account/billing/client";
import { Button } from "@/components/ui/button";
import { type ArrivalNotice, arrivalNotice } from "@/lib/billing/arrival";

export type PackRow = {
  id: string;
  name: string;
  credits: string;
  price: string;
  per100: string;
};

type Started = { client_secret: string; session_id: string };
type Open = Started & { pack: PackRow };

/** Waits for the purchased credits and refreshes the page's figures in place. */
function useArrival() {
  const router = useRouter();
  const [notice, setNotice] = useState<ArrivalNotice | null>(null);
  const track = useCallback(
    async (sessionId: string) => {
      setNotice({ tone: "info", text: "Confirming your order…" });
      setNotice(arrivalNotice(await awaitCredits(sessionId)));
      router.refresh();
      void mutate("/api/billing/documents");
    },
    [router],
  );
  return { notice, track };
}

/**
 * Credit packs sold through Stripe's embedded Checkout, mounted inline under
 * the pack table. Managed Payments (Stripe as merchant of record) accepts only
 * hosted or embedded Checkout, never Elements, so the form itself is Stripe's.
 */
export function BuyCredits({
  packs,
  publishableKey,
  returnedSession,
}: {
  packs: PackRow[];
  publishableKey: string;
  returnedSession: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState<Open | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { notice, track } = useArrival();
  const handled = useRef(false);
  const panel = useRef<HTMLDivElement>(null);

  // A payment method that had to leave the page returns here with the session id.
  useEffect(() => {
    if (!returnedSession || handled.current) return;
    handled.current = true;
    router.replace(`${pathname}#buy`, { scroll: false });
    void track(returnedSession);
  }, [returnedSession, pathname, router, track]);

  const openId = open?.session_id;
  useEffect(() => {
    if (openId)
      panel.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [openId]);

  async function start(row: PackRow) {
    if (working || open?.pack.id === row.id) return;
    setWorking(row.id);
    setError("");
    try {
      const started = await send<Started>("/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ priceId: row.id }),
      });
      setOpen({ ...started, pack: row });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWorking(null);
    }
  }

  const complete = () => {
    const sessionId = open?.session_id;
    setOpen(null);
    if (sessionId) void track(sessionId);
  };

  return (
    <>
      {notice ? (
        <p
          className={
            notice.tone === "error" ? "billing-error" : "account-notice"
          }
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
      {error ? (
        <p className="billing-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th>Pack</th>
              <th className="num">Credits</th>
              <th className="num">Price</th>
              <th className="num">Per 100 credits</th>
              <th aria-label="Buy" />
            </tr>
          </thead>
          <tbody>
            {packs.map((row) => {
              const chosen = open?.pack.id === row.id;
              return (
                <tr
                  key={row.id}
                  className={chosen ? "billing-pack-chosen" : undefined}
                  aria-current={chosen ? "true" : undefined}
                >
                  <td>{row.name}</td>
                  <td className="num">{row.credits}</td>
                  <td className="num">{row.price}</td>
                  <td className="num">{row.per100}</td>
                  <td className="num">
                    <Button
                      size="xs"
                      variant={chosen ? "secondary" : "default"}
                      disabled={working !== null || chosen}
                      onClick={() => start(row)}
                    >
                      {working === row.id
                        ? "Opening…"
                        : chosen
                          ? "Selected"
                          : "Buy"}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open ? (
        <div
          ref={panel}
          className="billing-checkout"
          role="region"
          aria-label={`Checkout: ${open.pack.name}`}
        >
          <div className="billing-checkout-head">
            <p className="billing-subhead">
              {open.pack.name}: {open.pack.credits} credits for{" "}
              {open.pack.price}
            </p>
            <Button size="xs" variant="ghost" onClick={() => setOpen(null)}>
              Cancel
            </Button>
          </div>
          <p className="figure-sub">
            Plus any sales tax or VAT for your country. Sold through Link,
            Stripe's checkout, which sends the receipt; card details never reach
            Stockwatcher.
          </p>
          <EmbeddedCheckoutProvider
            key={open.session_id}
            stripe={stripeFor(publishableKey)}
            options={{ clientSecret: open.client_secret, onComplete: complete }}
          >
            <EmbeddedCheckout className="billing-checkout-frame" />
          </EmbeddedCheckoutProvider>
        </div>
      ) : null}
    </>
  );
}
