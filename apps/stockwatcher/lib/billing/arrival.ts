/**
 * What the page says after an embedded Checkout finishes. Pure, so every path
 * is tested: the browser polls `/api/billing/session` (Stripe's view of the
 * session plus whether the webhook has booked it) and this decides when to
 * stop and what happened. Only the webhook grants credits; this only reads.
 *
 * - A session a promotion code covered completes `no_payment_required`: that
 *   is a success with nothing charged, not a failure.
 * - Only an expired session is a failure.
 * - A status that cannot be read is not "nothing was charged": the ledger is
 *   checked instead, and without an answer the page says it could not confirm.
 */

export type CheckoutState = {
  status: "open" | "complete" | "expired";
  paymentStatus: "paid" | "unpaid" | "no_payment_required";
  credits: number | null;
};

/** One poll: Stripe's state (null when it could not be read) and the ledger. */
export type SessionRead = {
  checkout: CheckoutState | null;
  /** The webhook has booked `stripe:session:<id>` for this user. */
  booked: boolean;
};

export type Arrival =
  | { state: "added"; credits: number | null; free: boolean | null }
  | { state: "processing" }
  | { state: "pending"; free: boolean }
  | { state: "unconfirmed" }
  | { state: "failed" };

const isFree = (checkout: CheckoutState | null) =>
  checkout ? checkout.paymentStatus === "no_payment_required" : null;

/**
 * A final answer from one poll, or null to keep polling. `known` is the last
 * state Stripe returned, kept across polls that could not read it.
 */
export function decide(
  read: SessionRead | null,
  known: CheckoutState | null,
): Arrival | null {
  const checkout = read?.checkout ?? known;
  if (read?.booked)
    return {
      state: "added",
      credits: checkout?.credits ?? null,
      free: isFree(checkout),
    };
  if (!checkout) return null;
  if (checkout.status === "expired") return { state: "failed" };
  if (checkout.status === "complete" && checkout.paymentStatus === "unpaid")
    return { state: "processing" };
  return null;
}

/** The answer once polling gives up without a booked ledger row. */
export function timedOut(known: CheckoutState | null): Arrival {
  if (!known) return { state: "unconfirmed" };
  return { state: "pending", free: isFree(known) === true };
}

export type ArrivalOptions = {
  /** Polls before giving up; the first `fast` are `fastMs` apart, then `slowMs`. */
  tries?: number;
  fast?: number;
  fastMs?: number;
  slowMs?: number;
};

/**
 * Polls until the credits are booked, the session is known to have failed or
 * to be processing, or about a minute passes.
 */
export async function awaitArrival(
  read: () => Promise<SessionRead | null>,
  wait: (ms: number) => Promise<void>,
  options: ArrivalOptions = {},
): Promise<Arrival> {
  const { tries = 25, fast = 5, fastMs = 1500, slowMs = 3000 } = options;
  let known: CheckoutState | null = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    const result = await read().catch(() => null);
    const answer = decide(result, known);
    if (result?.checkout) known = result.checkout;
    if (answer) return answer;
    if (attempt < tries - 1) await wait(attempt < fast ? fastMs : slowMs);
  }
  return timedOut(known);
}

const count = (credits: number) => credits.toLocaleString("en-US");

export type ArrivalNotice = {
  tone: "success" | "info" | "error";
  text: string;
};

export function arrivalNotice(arrival: Arrival): ArrivalNotice {
  switch (arrival.state) {
    case "added": {
      const lead =
        arrival.free === true
          ? "Promotion applied, nothing was charged."
          : "Payment received.";
      return {
        tone: "success",
        text: arrival.credits
          ? `${lead} ${count(arrival.credits)} credits were added to your balance.`
          : `${lead} Your credits were added to your balance.`,
      };
    }
    case "processing":
      return {
        tone: "info",
        text: "Your payment is processing. Credits are added as soon as it clears, which can take a few days for bank payments.",
      };
    case "pending":
      return {
        tone: "info",
        text: arrival.free
          ? "Promotion applied, nothing was charged. Credits usually appear within a minute; they will show here once Stripe confirms the order."
          : "Payment received. Credits usually appear within a minute; they will show here once Stripe confirms the order.",
      };
    case "unconfirmed":
      return {
        tone: "info",
        text: "We could not confirm this checkout yet. If it went through, Stripe emails a receipt and the credits appear here within a few minutes.",
      };
    case "failed":
      return {
        tone: "error",
        text: "That checkout expired before it was completed. Nothing was charged.",
      };
  }
}
