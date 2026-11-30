"use client";

import { type Appearance, loadStripe, type Stripe } from "@stripe/stripe-js";

const loaders = new Map<string, Promise<Stripe | null>>();

/** One Stripe.js instance per publishable key for the page's lifetime. */
export function stripeFor(publishableKey: string) {
  let loader = loaders.get(publishableKey);
  if (!loader) {
    loader = loadStripe(publishableKey);
    loaders.set(publishableKey, loader);
  }
  return loader;
}

export const appearance: Appearance = {
  theme: "stripe",
  variables: {
    colorPrimary: "#174e3a",
    colorDanger: "#b0342f",
    colorText: "#121814",
    colorBackground: "#fbfbf7",
    borderRadius: "3px",
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif',
    fontSizeBase: "14px",
  },
};

/** JSON request to a billing route; throws the route's own error message. */
export async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String(data.error)
        : "Something went wrong. Try again.";
    throw new Error(message);
  }
  return data as T;
}

export const errorText = (reason: unknown) =>
  reason instanceof Error ? reason.message : "Something went wrong. Try again.";

export const fetcher = <T>(path: string) => send<T>(path);

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount / 100);

export const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type SessionState = {
  status: "open" | "complete" | "expired";
  paymentStatus: "paid" | "unpaid" | "no_payment_required";
  credits: number | null;
};

type Overview = {
  ledger?: { meta: Record<string, unknown> }[];
};

export type Arrival =
  | { state: "added"; credits: number | null }
  | { state: "processing" }
  | { state: "pending" }
  | { state: "failed" };

/**
 * After a checkout completes: waits for Stripe to report it paid, then for
 * the webhook to book the credits in the ledger (about a minute at most).
 */
export async function awaitCredits(sessionId: string): Promise<Arrival> {
  const query = `/api/billing/session?id=${encodeURIComponent(sessionId)}`;
  let session: SessionState | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    session = await send<SessionState>(query).catch(() => null);
    if (session?.status === "complete") break;
    await wait(1500);
  }
  if (!session || session.status === "expired") return { state: "failed" };
  if (session.status !== "complete") return { state: "pending" };
  if (session.paymentStatus === "unpaid") return { state: "processing" };
  for (let attempt = 0; attempt < 20; attempt++) {
    const overview = await send<Overview>("/api/billing").catch(() => null);
    if (overview?.ledger?.some((entry) => entry.meta.orderId === sessionId))
      return { state: "added", credits: session.credits };
    await wait(3000);
  }
  return { state: "pending" };
}

export function arrivalMessage(arrival: Arrival) {
  switch (arrival.state) {
    case "added":
      return arrival.credits
        ? `Payment received. ${arrival.credits.toLocaleString("en-US")} credits were added to your balance.`
        : "Payment received. Your credits were added to your balance.";
    case "processing":
      return "Your payment is processing. Credits are added as soon as it clears, which can take a few days for bank payments.";
    case "pending":
      return "Payment received. Credits usually appear within a minute; they will show here once Stripe confirms the order.";
    case "failed":
      return "That checkout did not complete. Nothing was charged.";
  }
}
