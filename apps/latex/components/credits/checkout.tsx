"use client";

import {
  EmbeddedCheckout,
  EmbeddedCheckoutProvider,
} from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { useEffect, useRef, useState } from "react";

import { getJson, messageOf } from "@/lib/api";

export function Checkout({
  price,
  publishableKey,
}: {
  price: string;
  publishableKey: string;
}) {
  const [stripe] = useState(() =>
    typeof window === "undefined" ? null : loadStripe(publishableKey),
  );
  const [opened, setOpened] = useState<{ id: string; secret: string } | null>(
    null,
  );
  const [problem, setProblem] = useState("");
  const asked = useRef(false);
  useEffect(() => {
    // From the browser, never while rendering, so a prefetch opens none.
    if (asked.current) return;
    asked.current = true;
    getJson<{ id: string; secret: string }>("/api/billing/checkout", {
      method: "POST",
      json: { price },
    }).then(setOpened, (error: unknown) => setProblem(messageOf(error)));
  }, [price]);

  if (problem)
    return (
      <p className="problem" role="alert">
        {problem} <a href="/credits">Back to credits</a>
      </p>
    );
  if (!opened)
    return (
      <p className="note checkout-frame" role="status">
        Opening the checkout…
      </p>
    );
  return (
    <div className="checkout-frame">
      <EmbeddedCheckoutProvider
        stripe={stripe}
        options={{
          clientSecret: opened.secret,
          onComplete: () => location.replace(`/credits?checkout=${opened.id}`),
        }}
      >
        <EmbeddedCheckout />
      </EmbeddedCheckoutProvider>
    </div>
  );
}
