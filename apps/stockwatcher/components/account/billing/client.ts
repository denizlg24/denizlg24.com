"use client";

import { loadStripe, type Stripe } from "@stripe/stripe-js";
import {
  type Arrival,
  awaitArrival,
  type SessionRead,
} from "@/lib/billing/arrival";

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

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * After a checkout completes: polls the session until the webhook books the
 * credits, the session fails, or about a minute passes. `lib/billing/arrival`
 * decides; this only fetches.
 */
export const awaitCredits = (sessionId: string): Promise<Arrival> =>
  awaitArrival(
    () =>
      send<SessionRead>(
        `/api/billing/session?id=${encodeURIComponent(sessionId)}`,
      ),
    wait,
  );
