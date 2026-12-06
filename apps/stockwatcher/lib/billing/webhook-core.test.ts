import { describe, expect, test } from "bun:test";
import Stripe from "stripe";
import {
  type CheckoutSessionLike,
  handleStripeWebhook,
  type WebhookDeps,
} from "./webhook-core";

const secret = "whsec_stockwatcher_test_secret";
const stripe = new Stripe("sk_test_stockwatcher_unit");

async function signed(event: { type: string; data: unknown }, key = secret) {
  const body = JSON.stringify({
    id: `evt_${crypto.randomUUID().replaceAll("-", "")}`,
    object: "event",
    api_version: "2026-11-18.endive",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    ...event,
  });
  return {
    body,
    signature: await stripe.webhooks.generateTestHeaderStringAsync({
      payload: body,
      secret: key,
    }),
  };
}

/** An in-memory ledger with the same idempotency rules as `credits.ts`. */
function fakeLedger(sessions: CheckoutSessionLike[] = []) {
  const rows = new Map<
    string,
    { userId: string; kind: string; amountMc: number; orderId?: string }
  >();
  const forgotten: string[] = [];
  const invalidated: string[] = [];
  const synced: string[] = [];
  let failSync = false;
  const deps: WebhookDeps = {
    async adjustPaid(input) {
      if (rows.has(input.ref)) return false;
      rows.set(input.ref, { ...input });
      return true;
    },
    async reverseOrder(input) {
      const done = [...rows.values()]
        .filter((row) => row.kind === "refund" && row.orderId === input.orderId)
        .reduce((sum, row) => sum - row.amountMc, 0);
      const owed = input.targetMc - done;
      if (owed === 0 || (owed < 0 && !input.restore) || rows.has(input.ref))
        return false;
      rows.set(input.ref, {
        userId: input.userId,
        kind: "refund",
        amountMc: -owed,
        orderId: input.orderId,
      });
      return true;
    },
    async syncUserKey(userId) {
      synced.push(userId);
      if (failSync) throw new Error("gateway down");
    },
    async sessionForPaymentIntent(paymentIntent) {
      return (
        sessions.find((session) => session.payment_intent === paymentIntent) ??
        null
      );
    },
    async forgetCustomer(customerId) {
      forgotten.push(customerId);
    },
    async invalidateCustomer(customerId) {
      invalidated.push(customerId);
    },
    async chargeAmounts(chargeId) {
      return charges.get(chargeId) ?? { amount: 1000, amount_refunded: 0 };
    },
  };
  const charges = new Map<
    string,
    { amount: number; amount_refunded: number }
  >();
  const paid = (userId: string) =>
    [...rows.values()]
      .filter((row) => row.userId === userId)
      .reduce((sum, row) => sum + row.amountMc, 0) / 1000;
  return {
    deps,
    rows,
    charges,
    paid,
    forgotten,
    invalidated,
    synced,
    failSyncs() {
      failSync = true;
    },
  };
}

const session = (
  overrides: Partial<CheckoutSessionLike> = {},
): CheckoutSessionLike => ({
  id: "cs_test_a1",
  mode: "payment",
  payment_status: "paid",
  client_reference_id: "user-1",
  metadata: { user_id: "user-1", credits: "1200", product: "1,200 credits" },
  amount_total: 1000,
  currency: "eur",
  customer: "cus_1",
  payment_intent: "pi_1",
  invoice: "in_1",
  ...overrides,
});

const charge = (amountRefunded: number, amount = 1000) => ({
  id: "ch_1",
  object: "charge",
  amount,
  amount_refunded: amountRefunded,
  currency: "eur",
  payment_intent: "pi_1",
  customer: "cus_1",
  refunded: amountRefunded >= amount,
});

const run = (
  ledger: ReturnType<typeof fakeLedger>,
  pending:
    | { body: string; signature: string | null }
    | Promise<{ body: string; signature: string | null }>,
  webhookSecret: string | undefined = secret,
) =>
  Promise.resolve(pending).then((delivery) =>
    handleStripeWebhook(
      delivery.body,
      delivery.signature,
      { secret: webhookSecret, verifier: stripe.webhooks },
      ledger.deps,
    ),
  );

describe("stripe webhook", () => {
  test("a paid checkout grants its credits once, then syncs the key", async () => {
    const ledger = fakeLedger();
    const event = {
      type: "checkout.session.completed",
      data: { object: session() },
    };
    expect(await run(ledger, signed(event))).toEqual({
      status: 200,
      result: "granted",
    });
    expect(await run(ledger, signed(event))).toEqual({
      status: 200,
      result: "duplicate",
    });
    expect(ledger.paid("user-1")).toBe(1200);
    expect([...ledger.rows.keys()]).toEqual(["stripe:session:cs_test_a1"]);
    expect(ledger.synced).toEqual(["user-1"]);
  });

  test("an unpaid completion waits for async_payment_succeeded", async () => {
    const ledger = fakeLedger();
    const pending = session({ payment_status: "unpaid" });
    expect(
      await run(
        ledger,
        signed({
          type: "checkout.session.completed",
          data: { object: pending },
        }),
      ),
    ).toEqual({ status: 200, result: "awaiting payment" });
    expect(ledger.paid("user-1")).toBe(0);
    expect(
      (
        await run(
          ledger,
          signed({
            type: "checkout.session.async_payment_failed",
            data: { object: pending },
          }),
        )
      ).status,
    ).toBe(200);
    expect(ledger.paid("user-1")).toBe(0);
    await run(
      ledger,
      signed({
        type: "checkout.session.async_payment_succeeded",
        data: { object: session() },
      }),
    );
    expect(ledger.paid("user-1")).toBe(1200);
  });

  test("a session a promotion code made free still grants the pack", async () => {
    const ledger = fakeLedger();
    const free = session({
      payment_status: "no_payment_required",
      amount_total: 0,
    });
    expect(
      await run(
        ledger,
        signed({ type: "checkout.session.completed", data: { object: free } }),
      ),
    ).toEqual({ status: 200, result: "granted" });
    expect(ledger.paid("user-1")).toBe(1200);
  });

  test("a zero-amount session grants once across redeliveries, with its amount booked as 0", async () => {
    const ledger = fakeLedger();
    const free = session({
      id: "cs_test_b1Free_0",
      payment_status: "no_payment_required",
      amount_total: 0,
      payment_intent: null,
      invoice: null,
    });
    const event = {
      type: "checkout.session.completed",
      data: { object: free },
    };
    const results = await Promise.all([
      run(ledger, signed(event)),
      run(ledger, signed(event)),
    ]);
    expect(
      results.map((outcome) => "result" in outcome && outcome.result).sort(),
    ).toEqual(["duplicate", "granted"]);
    expect(await run(ledger, signed(event))).toEqual({
      status: 200,
      result: "duplicate",
    });
    expect(ledger.paid("user-1")).toBe(1200);
    expect([...ledger.rows.keys()]).toEqual([
      "stripe:session:cs_test_b1Free_0",
    ]);
    expect(ledger.synced).toEqual(["user-1"]);
  });

  test("completed and async_payment_succeeded for one paid session grant once", async () => {
    const ledger = fakeLedger();
    const paid = session();
    for (const type of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.completed",
    ])
      await run(ledger, signed({ type, data: { object: paid } }));
    expect(ledger.paid("user-1")).toBe(1200);
    expect(ledger.rows.size).toBe(1);

    // The other order: a delayed method succeeds first, then completed replays.
    const late = fakeLedger();
    const delayed = session({ id: "cs_live_c2" });
    expect(
      await run(
        late,
        signed({
          type: "checkout.session.async_payment_succeeded",
          data: { object: delayed },
        }),
      ),
    ).toEqual({ status: 200, result: "granted" });
    expect(
      await run(
        late,
        signed({
          type: "checkout.session.completed",
          data: { object: delayed },
        }),
      ),
    ).toEqual({ status: 200, result: "duplicate" });
    expect(late.paid("user-1")).toBe(1200);
  });

  test("a refund cannot take back a pack a promotion code made free", async () => {
    const free = session({
      payment_status: "no_payment_required",
      amount_total: 0,
    });
    const ledger = fakeLedger([free]);
    await run(
      ledger,
      signed({ type: "checkout.session.completed", data: { object: free } }),
    );
    for (const refunded of [charge(0, 0), charge(500)])
      expect(
        await run(
          ledger,
          signed({ type: "charge.refunded", data: { object: refunded } }),
        ),
      ).toEqual({ status: 200, result: "nothing to refund" });
    expect(ledger.paid("user-1")).toBe(1200);
    expect([...ledger.rows.keys()]).toEqual(["stripe:session:cs_test_a1"]);
  });

  test("refunds reverse proportionally and only up to the total", async () => {
    const paid = session();
    const ledger = fakeLedger([paid]);
    await run(
      ledger,
      signed({ type: "checkout.session.completed", data: { object: paid } }),
    );
    const refund = (amount: number) =>
      signed({ type: "charge.refunded", data: { object: charge(amount) } });

    expect(await run(ledger, refund(500))).toEqual({
      status: 200,
      result: "reversed",
    });
    expect(ledger.paid("user-1")).toBe(600);
    // Overlapping and replayed deliveries of smaller totals do nothing.
    await Promise.all([run(ledger, refund(250)), run(ledger, refund(500))]);
    expect(ledger.paid("user-1")).toBe(600);
    await run(ledger, refund(1000));
    await run(ledger, refund(1000));
    expect(ledger.paid("user-1")).toBe(0);
    expect(ledger.rows.has("stripe:refund:cs_test_a1:500")).toBe(true);
    expect(ledger.rows.has("stripe:refund:cs_test_a1:1000")).toBe(true);
  });

  test("a full refund of a taxed charge reverses every credit", async () => {
    const paid = session({ amount_total: 1230 });
    const ledger = fakeLedger([paid]);
    await run(
      ledger,
      signed({ type: "checkout.session.completed", data: { object: paid } }),
    );
    await run(
      ledger,
      signed({
        type: "charge.refunded",
        data: { object: charge(1230, 1230) },
      }),
    );
    expect(ledger.paid("user-1")).toBe(0);
  });

  test("a chargeback reverses the pack once; a won dispute restores it", async () => {
    const paid = session();
    const ledger = fakeLedger([paid]);
    await run(
      ledger,
      signed({ type: "checkout.session.completed", data: { object: paid } }),
    );
    await run(
      ledger,
      signed({ type: "charge.refunded", data: { object: charge(250) } }),
    );
    expect(ledger.paid("user-1")).toBe(900);
    ledger.charges.set("ch_1", { amount: 1000, amount_refunded: 250 });
    const dispute = (type: string) =>
      signed({
        type,
        data: {
          object: {
            id: "dp_1",
            object: "dispute",
            amount: 750,
            currency: "eur",
            charge: "ch_1",
            payment_intent: "pi_1",
          },
        },
      });

    expect(
      await run(ledger, dispute("charge.dispute.funds_withdrawn")),
    ).toEqual({ status: 200, result: "reversed" });
    await run(ledger, dispute("charge.dispute.funds_withdrawn"));
    expect(ledger.paid("user-1")).toBe(0);
    expect(ledger.rows.has("stripe:dispute:dp_1:withdrawn")).toBe(true);

    expect(
      await run(ledger, dispute("charge.dispute.funds_reinstated")),
    ).toEqual({ status: 200, result: "reinstated" });
    await run(ledger, dispute("charge.dispute.funds_reinstated"));
    expect(ledger.paid("user-1")).toBe(900);
  });

  test("a refund for a charge that sold no credits is ignored", async () => {
    const ledger = fakeLedger([]);
    expect(
      await run(
        ledger,
        signed({ type: "charge.refunded", data: { object: charge(500) } }),
      ),
    ).toEqual({ status: 200, result: "not a credit order" });
  });

  test("a failing key sync does not fail the webhook", async () => {
    const ledger = fakeLedger();
    ledger.failSyncs();
    expect(
      await run(
        ledger,
        signed({
          type: "checkout.session.completed",
          data: { object: session() },
        }),
      ),
    ).toEqual({ status: 200, result: "granted" });
  });

  test("forged, unsigned or unconfigured deliveries grant nothing", async () => {
    const ledger = fakeLedger();
    const event = {
      type: "checkout.session.completed",
      data: { object: session() },
    };
    const forged = await signed(event, "whsec_not_the_secret");
    expect((await run(ledger, forged)).status).toBe(403);
    expect(
      (await run(ledger, { ...(await signed(event)), signature: null })).status,
    ).toBe(403);
    const unconfigured = await signed(event);
    expect(
      (
        await handleStripeWebhook(
          unconfigured.body,
          unconfigured.signature,
          { secret: undefined, verifier: stripe.webhooks },
          ledger.deps,
        )
      ).status,
    ).toBe(403);
    const tampered = await signed(event);
    expect(
      (
        await run(ledger, {
          body: tampered.body.replace('"1200"', '"999999"'),
          signature: tampered.signature,
        })
      ).status,
    ).toBe(403);
    expect(ledger.paid("user-1")).toBe(0);
  });

  test("a customer deleted in Stripe is forgotten", async () => {
    const ledger = fakeLedger();
    expect(
      await run(
        ledger,
        signed({
          type: "customer.deleted",
          data: { object: { id: "cus_9", object: "customer", deleted: true } },
        }),
      ),
    ).toEqual({ status: 200, result: "forgotten" });
    expect(ledger.forgotten).toEqual(["cus_9"]);
  });

  test("card and customer changes drop the cached portal", async () => {
    const ledger = fakeLedger();
    const method = (customer: string | null) => ({
      id: "pm_1",
      object: "payment_method",
      type: "card",
      customer,
    });
    expect(
      await run(
        ledger,
        signed({
          type: "customer.updated",
          data: { object: { id: "cus_1", object: "customer" } },
        }),
      ),
    ).toEqual({ status: 200, result: "invalidated" });
    await run(
      ledger,
      signed({
        type: "payment_method.attached",
        data: { object: method("cus_2") },
      }),
    );
    // A detached card no longer names its customer; the previous one does.
    await run(
      ledger,
      signed({
        type: "payment_method.detached",
        data: {
          object: method(null),
          previous_attributes: { customer: "cus_3" },
        },
      }),
    );
    expect(
      await run(
        ledger,
        signed({
          type: "payment_method.detached",
          data: { object: method(null) },
        }),
      ),
    ).toEqual({ status: 200, result: "ignored" });
    expect(ledger.invalidated).toEqual(["cus_1", "cus_2", "cus_3"]);
    expect(ledger.paid("user-1")).toBe(0);
  });

  test("other events are acknowledged and ignored", async () => {
    const ledger = fakeLedger();
    expect(
      await run(
        ledger,
        signed({
          type: "invoice.paid",
          data: { object: { id: "in_1", object: "invoice" } },
        }),
      ),
    ).toEqual({ status: 200, result: "ignored" });
  });
});
