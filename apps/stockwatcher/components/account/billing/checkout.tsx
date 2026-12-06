"use client";

import {
  EmbeddedCheckout,
  EmbeddedCheckoutProvider,
} from "@stripe/react-stripe-js";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  errorText,
  send,
  stripeFor,
} from "@/components/account/billing/client";
import { Button } from "@/components/ui/button";

type Started = { client_secret: string; session_id: string };

/**
 * Stripe's embedded Checkout for one pack, filling the checkout page. The
 * session is opened from the browser, never on render, so a prefetch of
 * the page creates none; completion hands back to /purchases, which waits for
 * the webhook's credits exactly as after a redirect.
 */
export function CheckoutForm({
  priceId,
  publishableKey,
}: {
  priceId: string;
  publishableKey: string;
}) {
  const router = useRouter();
  const [started, setStarted] = useState<Started | null>(null);
  const [error, setError] = useState("");
  const opening = useRef(false);

  const open = useCallback(async () => {
    if (opening.current) return;
    opening.current = true;
    setError("");
    try {
      setStarted(
        await send<Started>("/api/billing/checkout", {
          method: "POST",
          body: JSON.stringify({ priceId }),
        }),
      );
    } catch (reason) {
      setError(errorText(reason));
      opening.current = false;
    }
  }, [priceId]);

  useEffect(() => {
    void open();
  }, [open]);

  if (error)
    return (
      <div className="checkout-state">
        <p className="billing-error" role="alert">
          {error}
        </p>
        <Button size="sm" onClick={() => void open()}>
          Try again
        </Button>
      </div>
    );

  if (!started)
    return (
      <p className="checkout-state figure-sub" role="status">
        Opening secure checkout…
      </p>
    );

  const sessionId = started.session_id;
  return (
    <EmbeddedCheckoutProvider
      key={sessionId}
      stripe={stripeFor(publishableKey)}
      options={{
        clientSecret: started.client_secret,
        onComplete: () => router.replace(`/purchases?checkout=${sessionId}`),
      }}
    >
      <EmbeddedCheckout className="checkout-frame" />
    </EmbeddedCheckoutProvider>
  );
}
