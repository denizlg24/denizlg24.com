/**
 * Stripe webhook handling with its side effects injected, so it is tested
 * with signed fixture payloads and no database. `webhook.ts` wires the real
 * ledger, key sync and cache.
 */
import type Stripe from "stripe";
import {
  customerOf,
  disputeRef,
  packCredits,
  refundRef,
  refundTargetMc,
  sessionRef,
} from "./stripe-core";
import { MC_PER_CREDIT } from "./units";

type Meta = Record<string, string | number | boolean | null>;

export type CheckoutSessionLike = Pick<
  Stripe.Checkout.Session,
  | "id"
  | "mode"
  | "payment_status"
  | "client_reference_id"
  | "metadata"
  | "amount_total"
  | "currency"
  | "customer"
  | "payment_intent"
  | "invoice"
>;

export type WebhookDeps = {
  adjustPaid(input: {
    userId: string;
    amountMc: number;
    kind: "purchase";
    ref: string;
    meta: Meta;
  }): Promise<boolean>;
  reverseOrder(input: {
    userId: string;
    orderId: string;
    targetMc: number;
    kind: "refund";
    ref: string;
    meta: Meta;
    /** Lets a target below the reversed total give credits back. */
    restore?: boolean;
  }): Promise<boolean>;
  /** A charge's amounts, for a dispute that only carries its id. */
  chargeAmounts(
    chargeId: string,
  ): Promise<Pick<Stripe.Charge, "amount" | "amount_refunded">>;
  syncUserKey(userId: string): Promise<unknown>;
  /** The Checkout Session that created a payment intent, if any. */
  sessionForPaymentIntent(
    paymentIntentId: string,
  ): Promise<CheckoutSessionLike | null>;
  /** Drops the user mapping of a customer deleted in Stripe. */
  forgetCustomer(customerId: string): Promise<void>;
  /** Drops the cached cards and billing details of a customer. */
  invalidateCustomer(customerId: string): Promise<void>;
};

export type WebhookOutcome =
  | { status: 200; result: string }
  | { status: 400 | 403; error: string };

/** The parts of the Stripe SDK the handler needs to verify a delivery. */
export type EventVerifier = {
  constructEventAsync(
    payload: string,
    header: string,
    secret: string,
  ): Promise<Stripe.Event>;
};

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);

const sessionUser = (session: CheckoutSessionLike) =>
  session.client_reference_id ??
  (typeof session.metadata?.user_id === "string"
    ? session.metadata.user_id
    : null);

/** Verifies and applies a Stripe webhook. Every write is idempotent by ledger ref. */
export async function handleStripeWebhook(
  body: string,
  signature: string | null,
  options: { secret: string | undefined; verifier: EventVerifier },
  deps: WebhookDeps,
): Promise<WebhookOutcome> {
  if (!options.secret)
    return { status: 403, error: "Webhooks are not configured." };
  if (!signature) return { status: 403, error: "Invalid webhook signature." };
  let event: Stripe.Event;
  try {
    // Async verification works on both Node's crypto and Web Crypto builds.
    event = await options.verifier.constructEventAsync(
      body,
      signature,
      options.secret,
    );
  } catch (error) {
    const type =
      error && typeof error === "object" && "type" in error
        ? String(error.type)
        : "";
    return type === "StripeSignatureVerificationError"
      ? { status: 403, error: "Invalid webhook signature." }
      : { status: 400, error: "Invalid webhook payload." };
  }

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return grant(event.data.object, deps);
    case "checkout.session.async_payment_failed":
      return { status: 200, result: "payment failed" };
    case "charge.refunded":
      return refund(event.data.object, deps);
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated":
      return dispute(
        event.data.object,
        event.type === "charge.dispute.funds_reinstated",
        deps,
      );
    case "customer.deleted":
      await deps.forgetCustomer(event.data.object.id);
      await deps.invalidateCustomer(event.data.object.id);
      return { status: 200, result: "forgotten" };
    // Cards and details changed outside this app (Checkout saving a card,
    // the Dashboard, Link): drop the cached portal so the next read is fresh.
    case "customer.updated":
      await deps.invalidateCustomer(event.data.object.id);
      return { status: 200, result: "invalidated" };
    case "payment_method.attached":
    case "payment_method.detached": {
      const previous = event.data.previous_attributes as
        | { customer?: string | null }
        | undefined;
      const customer =
        customerOf(event.data.object.customer) ??
        customerOf(previous?.customer ?? null);
      if (!customer) return { status: 200, result: "ignored" };
      await deps.invalidateCustomer(customer);
      return { status: 200, result: "invalidated" };
    }
    default:
      return { status: 200, result: "ignored" };
  }
}

/**
 * Paid sessions grant their pack once. A session paid by a delayed method
 * completes `unpaid` and grants on `async_payment_succeeded` instead. A
 * session a promotion code covered entirely needs no payment and grants.
 */
async function grant(
  session: CheckoutSessionLike,
  deps: WebhookDeps,
): Promise<WebhookOutcome> {
  if (session.mode !== "payment")
    return { status: 200, result: "not a credit order" };
  const userId = sessionUser(session);
  const credits = packCredits(session.metadata);
  if (!userId || !credits) return { status: 200, result: "not a credit order" };
  if (
    session.payment_status !== "paid" &&
    session.payment_status !== "no_payment_required"
  )
    return { status: 200, result: "awaiting payment" };
  const granted = await deps.adjustPaid({
    userId,
    amountMc: credits * MC_PER_CREDIT,
    kind: "purchase",
    ref: sessionRef(session.id),
    meta: {
      orderId: session.id,
      provider: "stripe",
      credits,
      amount: session.amount_total ?? 0,
      currency: session.currency ?? null,
      product:
        typeof session.metadata?.product === "string"
          ? session.metadata.product
          : null,
      paymentIntent: idOf(session.payment_intent),
      invoice: idOf(session.invoice),
    },
  });
  if (granted) await keepKeyInStep(userId, deps);
  return { status: 200, result: granted ? "granted" : "duplicate" };
}

/**
 * Takes back the refunded share of the pack. `amount_refunded` is cumulative,
 * so each delivery brings the order's reversal up to that share once.
 */
async function refund(
  charge: Pick<
    Stripe.Charge,
    "id" | "amount" | "amount_refunded" | "currency" | "payment_intent"
  >,
  deps: WebhookDeps,
): Promise<WebhookOutcome> {
  const paymentIntent = idOf(charge.payment_intent);
  if (!paymentIntent) return { status: 200, result: "not a credit order" };
  const session = await deps.sessionForPaymentIntent(paymentIntent);
  const userId = session ? sessionUser(session) : null;
  const credits = session ? packCredits(session.metadata) : null;
  if (!session || !userId || !credits)
    return { status: 200, result: "not a credit order" };
  // A pack a promotion code made free was never charged: no refund of a
  // charge can take its credits back.
  if (session.amount_total === 0)
    return { status: 200, result: "nothing to refund" };
  const target = refundTargetMc(
    credits * MC_PER_CREDIT,
    charge.amount_refunded,
    charge.amount,
  );
  if (target <= 0) return { status: 200, result: "nothing to refund" };
  const reversed = await deps.reverseOrder({
    userId,
    orderId: session.id,
    targetMc: target,
    kind: "refund",
    ref: refundRef(session.id, charge.amount_refunded),
    meta: {
      orderId: session.id,
      provider: "stripe",
      charge: charge.id,
      paymentIntent,
      refundedAmount: charge.amount_refunded,
      currency: charge.currency,
    },
  });
  if (reversed) await keepKeyInStep(userId, deps);
  return { status: 200, result: reversed ? "reversed" : "duplicate" };
}

/**
 * A chargeback takes the whole pack back when the funds leave the balance.
 * If the dispute is won and the funds come back, the order returns to what
 * its refunds alone reversed.
 */
async function dispute(
  dispute: Pick<
    Stripe.Dispute,
    "id" | "amount" | "currency" | "charge" | "payment_intent"
  >,
  reinstated: boolean,
  deps: WebhookDeps,
): Promise<WebhookOutcome> {
  const paymentIntent = idOf(dispute.payment_intent);
  const chargeId = idOf(dispute.charge);
  if (!paymentIntent || !chargeId)
    return { status: 200, result: "not a credit order" };
  const session = await deps.sessionForPaymentIntent(paymentIntent);
  const userId = session ? sessionUser(session) : null;
  const credits = session ? packCredits(session.metadata) : null;
  if (!session || !userId || !credits)
    return { status: 200, result: "not a credit order" };
  const packMc = credits * MC_PER_CREDIT;
  let target = packMc;
  if (reinstated) {
    const charge = await deps.chargeAmounts(chargeId);
    target = refundTargetMc(packMc, charge.amount_refunded, charge.amount);
  }
  const changed = await deps.reverseOrder({
    userId,
    orderId: session.id,
    targetMc: target,
    kind: "refund",
    ref: disputeRef(dispute.id, reinstated),
    restore: reinstated,
    meta: {
      orderId: session.id,
      provider: "stripe",
      dispute: dispute.id,
      disputeOutcome: reinstated ? "reinstated" : "withdrawn",
      charge: chargeId,
      paymentIntent,
      disputedAmount: dispute.amount,
      currency: dispute.currency,
    },
  });
  if (changed) await keepKeyInStep(userId, deps);
  return {
    status: 200,
    result: changed ? (reinstated ? "reinstated" : "reversed") : "duplicate",
  };
}

/** A failed key sync must not fail the webhook: the credits are already booked. */
async function keepKeyInStep(userId: string, deps: WebhookDeps) {
  await deps.syncUserKey(userId).catch((error: unknown) =>
    console.error("Stockwatcher AI key sync failed", {
      error: error instanceof Error ? error.message.slice(0, 300) : "unknown",
    }),
  );
}
