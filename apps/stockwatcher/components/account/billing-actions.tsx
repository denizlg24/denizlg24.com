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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type ArrivalNotice, arrivalNotice } from "@/lib/billing/arrival";

export type PackRow = {
  id: string;
  name: string;
  credits: string;
  price: string;
  per100: string;
};

type Started = { client_secret: string; session_id: string };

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

/** Credit packs sold through Stripe's embedded Checkout in a dialog on this page. */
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
  const [pack, setPack] = useState<PackRow | null>(null);
  const [checkout, setCheckout] = useState<Started | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { notice, track } = useArrival();
  const handled = useRef(false);

  // A payment method that had to leave the page returns here with the session id.
  useEffect(() => {
    if (!returnedSession || handled.current) return;
    handled.current = true;
    router.replace(`${pathname}#credits`, { scroll: false });
    void track(returnedSession);
  }, [returnedSession, pathname, router, track]);

  async function start(row: PackRow) {
    setWorking(row.id);
    setError("");
    try {
      const started = await send<Started>("/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ priceId: row.id }),
      });
      setPack(row);
      setCheckout(started);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWorking(null);
    }
  }

  const close = () => {
    setPack(null);
    setCheckout(null);
  };

  const complete = () => {
    const sessionId = checkout?.session_id;
    close();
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
            {packs.map((row) => (
              <tr key={row.id}>
                <td>{row.name}</td>
                <td className="num">{row.credits}</td>
                <td className="num">{row.price}</td>
                <td className="num">{row.per100}</td>
                <td className="num">
                  <Button
                    size="xs"
                    disabled={working !== null}
                    onClick={() => start(row)}
                  >
                    {working === row.id ? "Opening…" : "Buy"}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog
        open={checkout !== null}
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent className="billing-checkout-dialog">
          <DialogHeader>
            <DialogTitle>{pack?.name ?? "Buy credits"}</DialogTitle>
            <DialogDescription>
              {pack
                ? `${pack.credits} credits for ${pack.price}, plus any sales tax or VAT for your country. Sold through Link, Stripe's checkout, which sends the receipt; card details never reach Stockwatcher.`
                : null}
            </DialogDescription>
          </DialogHeader>
          {checkout ? (
            <div className="billing-checkout">
              <EmbeddedCheckoutProvider
                key={checkout.session_id}
                stripe={stripeFor(publishableKey)}
                options={{
                  clientSecret: checkout.client_secret,
                  onComplete: complete,
                }}
              >
                <EmbeddedCheckout />
              </EmbeddedCheckoutProvider>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
