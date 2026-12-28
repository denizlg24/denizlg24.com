/** What Stripe's events do to the ledger, with everything it touches passed in. */
import type Stripe from "stripe";

import { creditsIn, refundShare, sessionRef } from "./core";
import { type CreditDetails, PER_CREDIT } from "./types";

export type SessionLike = Pick<
  Stripe.Checkout.Session,
  | "id"
  | "mode"
  | "payment_status"
  | "client_reference_id"
  | "metadata"
  | "amount_total"
  | "currency"
>;

interface Payment {
  person: string;
  order: string;
  ref: string;
  details: CreditDetails;
}

export interface WebhookPorts {
  /** Both are false when the reference was booked before. */
  grant: (payment: Payment, amount: number) => Promise<boolean>;
  takeBack: (
    payment: Payment,
    target: number,
    restore?: boolean,
  ) => Promise<boolean>;
  sessionFor: (paymentIntent: string) => Promise<SessionLike | null>;
  charge: (
    id: string,
  ) => Promise<Pick<Stripe.Charge, "amount" | "amount_refunded">>;
  forgetCustomer: (customer: string) => Promise<void>;
}

export type Outcome =
  | "granted"
  | "taken back"
  | "given back"
  | "waiting for payment"
  | "customer forgotten"
  | "done before"
  | "ignored";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);

/** Whose order it is and for how much; null for another app's sale. */
function orderIn(session: SessionLike | null) {
  const credits = creditsIn(session?.metadata);
  const person = session?.client_reference_id;
  return session?.mode === "payment" && credits && person
    ? { session, person, pack: credits * PER_CREDIT }
    : null;
}

export async function applyEvent(
  event: Stripe.Event,
  ports: WebhookPorts,
): Promise<Outcome> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const order = orderIn(event.data.object);
      if (!order) return "ignored";
      const { session, person, pack } = order;
      // `no_payment_required`: a promotion code covered all of it.
      if (session.payment_status === "unpaid") return "waiting for payment";
      const granted = await ports.grant(
        {
          person,
          order: session.id,
          ref: sessionRef(session.id),
          details: {
            money: session.amount_total ?? 0,
            currency: session.currency ?? undefined,
          },
        },
        pack,
      );
      return granted ? "granted" : "done before";
    }
    case "charge.refunded": {
      const charge = event.data.object;
      const intent = idOf(charge.payment_intent);
      const order = intent ? orderIn(await ports.sessionFor(intent)) : null;
      if (!order) return "ignored";
      const taken = await ports.takeBack(
        {
          person: order.person,
          order: order.session.id,
          // The amount is cumulative, so each growth of it is one event.
          ref: `refund:${order.session.id}:${charge.amount_refunded}`,
          details: {
            money: charge.amount_refunded,
            currency: charge.currency,
          },
        },
        refundShare(order.pack, charge.amount_refunded, charge.amount),
      );
      return taken ? "taken back" : "done before";
    }
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated": {
      const dispute = event.data.object;
      const won = event.type === "charge.dispute.funds_reinstated";
      const intent = idOf(dispute.payment_intent);
      const chargeId = idOf(dispute.charge);
      const order = intent ? orderIn(await ports.sessionFor(intent)) : null;
      if (!order || !chargeId) return "ignored";
      let target = order.pack;
      if (won) {
        const { amount, amount_refunded } = await ports.charge(chargeId);
        target = refundShare(order.pack, amount_refunded, amount);
      }
      const changed = await ports.takeBack(
        {
          person: order.person,
          order: order.session.id,
          ref: `dispute:${dispute.id}:${won ? "won" : "lost"}`,
          details: { money: dispute.amount, currency: dispute.currency },
        },
        target,
        won,
      );
      if (!changed) return "done before";
      return won ? "given back" : "taken back";
    }
    case "customer.deleted":
      await ports.forgetCustomer(event.data.object.id);
      return "customer forgotten";
    default:
      return "ignored";
  }
}
