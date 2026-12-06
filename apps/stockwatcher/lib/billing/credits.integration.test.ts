import { beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import type { CheckoutSessionLike, WebhookDeps } from "./webhook-core";

const url = process.env.STOCKWATCHER_TEST_DATABASE_URL;

// Runs only against a disposable database:
//   STOCKWATCHER_TEST_DATABASE_URL=postgres://… bun test lib/billing
describe.skipIf(!url)("credits ledger", () => {
  let credits: typeof import("./credits");
  let webhook: typeof import("./webhook-core");

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BILLING = "1";
    process.env.FREE_CREDITS_MONTHLY = "1";
    process.env.CREDIT_FLOOR = "1";
    process.env.CHAT_RESERVE_CREDITS = "5";
    process.env.CREDIT_MARKUP = "2";
    mock.module("server-only", () => ({}));
    credits = await import("./credits");
    webhook = await import("./webhook-core");
  });

  const secret = "whsec_stockwatcher_integration";
  const stripe = new Stripe("sk_test_stockwatcher_integration");
  const sessions = new Map<string, CheckoutSessionLike>();

  // The real ledger; only Stripe lookups and the key sync are stubbed.
  const deps = (): WebhookDeps => ({
    adjustPaid: credits.adjustPaid,
    reverseOrder: credits.reverseOrder,
    syncUserKey: async () => undefined,
    sessionForPaymentIntent: async (intent) => sessions.get(intent) ?? null,
    forgetCustomer: async () => undefined,
    invalidateCustomer: async () => undefined,
    chargeAmounts: async (id) =>
      charges.get(id) ?? { amount: 1000, amount_refunded: 0 },
  });
  const charges = new Map<
    string,
    { amount: number; amount_refunded: number }
  >();

  async function deliver(type: string, object: unknown, key = secret) {
    const body = JSON.stringify({
      id: `evt_${randomUUID().replaceAll("-", "")}`,
      object: "event",
      type,
      created: Math.floor(Date.now() / 1000),
      data: { object },
    });
    const signature = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: body,
      secret: key,
    });
    return webhook.handleStripeWebhook(
      body,
      signature,
      { secret, verifier: stripe.webhooks },
      deps(),
    );
  }

  const checkout = (
    userId: string,
    overrides: Partial<CheckoutSessionLike> = {},
  ): CheckoutSessionLike => {
    const id = `cs_test_${randomUUID().replaceAll("-", "")}`;
    const session: CheckoutSessionLike = {
      id,
      mode: "payment",
      payment_status: "paid",
      client_reference_id: userId,
      metadata: { user_id: userId, credits: "1200" },
      amount_total: 1000,
      currency: "eur",
      customer: "cus_test",
      payment_intent: `pi_${id}`,
      invoice: null,
      ...overrides,
    };
    sessions.set(session.payment_intent as string, session);
    return session;
  };

  const refunded = (
    session: CheckoutSessionLike,
    amountRefunded: number,
    amount = 1000,
  ) => ({
    id: `ch_${session.id}`,
    object: "charge",
    amount,
    amount_refunded: amountRefunded,
    currency: "eur",
    payment_intent: session.payment_intent,
  });

  const user = () => ({ id: `test|${randomUUID()}`, demo: false });

  test("a new account starts with the monthly free credits", async () => {
    const balance = await credits.balance(user().id);
    expect(balance.free).toBe(1);
    expect(balance.paid).toBe(0);
    expect(balance.available).toBe(1);
  });

  test("usage drains free first, overdraws paid once, then refuses", async () => {
    const someone = user();
    const first = await credits.reserve(someone);
    if (!first.ok) throw new Error("first request should pass");
    const charged = await credits.settle(someone, first, {
      ref: `run:${randomUUID()}`,
      costUsd: 0.02,
      source: "chat",
    });
    expect(charged).toBe(4);
    const after = await credits.balance(someone.id);
    expect(after.free).toBe(0);
    expect(after.paid).toBe(-3);
    expect(after.held).toBe(0);
    const second = await credits.reserve(someone);
    expect(second.ok).toBe(false);
  });

  test("settling the same run twice charges once", async () => {
    const someone = user();
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: 10_000,
      kind: "purchase",
      ref: `stripe:session:${randomUUID()}`,
      meta: {},
    });
    const ref = `run:${randomUUID()}`;
    const hold = await credits.reserve(someone);
    if (!hold.ok) throw new Error("should pass");
    await credits.settle(someone, hold, { ref, costUsd: 0.01, source: "chat" });
    await credits.settle(someone, hold, { ref, costUsd: 0.01, source: "chat" });
    const balance = await credits.balance(someone.id);
    expect(balance.available).toBe(11 - 2);
  });

  test("a purchase replayed with the same ref grants once", async () => {
    const someone = user();
    const ref = `stripe:session:${randomUUID()}`;
    const grant = () =>
      credits.adjustPaid({
        userId: someone.id,
        amountMc: 500_000,
        kind: "purchase",
        ref,
        meta: { orderId: "o" },
      });
    expect(await grant()).toBe(true);
    expect(await grant()).toBe(false);
    expect((await credits.balance(someone.id)).paid).toBe(500);
  });

  test("parallel requests cannot all reserve the same credits", async () => {
    const someone = user();
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: 9_000,
      kind: "purchase",
      ref: `stripe:session:${randomUUID()}`,
      meta: {},
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => credits.reserve(someone)),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(2);
    const balance = await credits.balance(someone.id);
    expect(balance.held).toBe(10);
    for (const result of results) if (result.ok) await credits.release(result);
    expect((await credits.balance(someone.id)).held).toBe(0);
  });

  test("a hold grows only as far as the account can cover", async () => {
    const someone = user();
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: 19_000,
      kind: "purchase",
      ref: `stripe:session:${randomUUID()}`,
      meta: {},
    });
    const other = await credits.reserve(someone, 4_000);
    const hold = await credits.reserve(someone, 5_000, 5_000);
    if (!hold.ok || !hold.holdId || !other.ok)
      throw new Error("both should pass");
    expect(hold.amountMc).toBe(5_000);
    expect(await credits.extendHold(someone.id, hold.holdId, 12_000)).toBe(
      12_000,
    );
    expect(await credits.extendHold(someone.id, hold.holdId, 50_000)).toBe(
      16_000,
    );
    expect(await credits.extendHold(someone.id, hold.holdId, 1_000)).toBe(
      16_000,
    );
    expect((await credits.balance(someone.id)).held).toBe(20);
  });

  test("a reply larger than the balance is refused up front", async () => {
    const someone = user();
    const result = await credits.reserve(someone, 30_000, 25_000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.requiredCredits).toBe(25);
  });

  test("a signed paid checkout grants its credits once", async () => {
    const someone = user();
    const session = checkout(someone.id);
    expect(await deliver("checkout.session.completed", session)).toEqual({
      status: 200,
      result: "granted",
    });
    expect(await deliver("checkout.session.completed", session)).toEqual({
      status: 200,
      result: "duplicate",
    });
    expect((await credits.balance(someone.id)).paid).toBe(1200);

    await deliver("charge.refunded", refunded(session, 500));
    expect((await credits.balance(someone.id)).paid).toBe(600);
    await deliver("charge.refunded", refunded(session, 1000));
    await deliver("charge.refunded", refunded(session, 1000));
    expect((await credits.balance(someone.id)).paid).toBe(0);
  });

  test("an unpaid checkout grants only once its payment succeeds", async () => {
    const someone = user();
    const session = checkout(someone.id, { payment_status: "unpaid" });
    expect(await deliver("checkout.session.completed", session)).toEqual({
      status: 200,
      result: "awaiting payment",
    });
    expect((await credits.balance(someone.id)).paid).toBe(0);
    await deliver("checkout.session.async_payment_succeeded", {
      ...session,
      payment_status: "paid",
    });
    expect((await credits.balance(someone.id)).paid).toBe(1200);
  });

  test("a full refund of a taxed charge reverses every credit", async () => {
    const someone = user();
    const session = checkout(someone.id, { amount_total: 1230 });
    await deliver("checkout.session.completed", session);
    await deliver("charge.refunded", refunded(session, 1230, 1230));
    expect((await credits.balance(someone.id)).paid).toBe(0);
  });

  test("overlapping deliveries of growing refunds reverse only the total", async () => {
    const someone = user();
    const session = checkout(someone.id);
    await deliver("checkout.session.completed", session);
    await Promise.all(
      [250, 500, 500, 250].map((amount) =>
        deliver("charge.refunded", refunded(session, amount)),
      ),
    );
    expect((await credits.balance(someone.id)).paid).toBe(600);
  });

  test("a chargeback takes the pack back and a won dispute returns it", async () => {
    const someone = user();
    const session = checkout(someone.id);
    await deliver("checkout.session.completed", session);
    await deliver("charge.refunded", refunded(session, 250));
    expect((await credits.balance(someone.id)).paid).toBe(900);
    charges.set(`ch_${session.id}`, { amount: 1000, amount_refunded: 250 });
    const dispute = {
      id: `dp_${session.id}`,
      object: "dispute",
      amount: 750,
      currency: "eur",
      charge: `ch_${session.id}`,
      payment_intent: session.payment_intent,
    };
    await deliver("charge.dispute.funds_withdrawn", dispute);
    await deliver("charge.dispute.funds_withdrawn", dispute);
    expect((await credits.balance(someone.id)).paid).toBe(0);
    await deliver("charge.dispute.funds_reinstated", dispute);
    await deliver("charge.dispute.funds_reinstated", dispute);
    expect((await credits.balance(someone.id)).paid).toBe(900);
  });

  test("a checkout a promotion code made free still grants the pack", async () => {
    const someone = user();
    const session = checkout(someone.id, {
      payment_status: "no_payment_required",
      amount_total: 0,
    });
    expect(await deliver("checkout.session.completed", session)).toEqual({
      status: 200,
      result: "granted",
    });
    expect((await credits.balance(someone.id)).paid).toBe(1200);
  });

  test("a granted session is found by its ref for its own user only", async () => {
    const someone = user();
    const session = checkout(someone.id, {
      payment_status: "no_payment_required",
      amount_total: 0,
    });
    const ref = `stripe:session:${session.id}`;
    expect(await credits.hasEntry(someone.id, ref)).toBe(false);
    await deliver("checkout.session.completed", session);
    expect(await credits.hasEntry(someone.id, ref)).toBe(true);
    expect(await credits.hasEntry(user().id, ref)).toBe(false);
  });

  test("a ledger read by kind keeps purchases behind newer usage", async () => {
    const someone = user();
    const ref = `stripe:session:${randomUUID()}`;
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: 10_000,
      kind: "purchase",
      ref,
      meta: {},
    });
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: -2_000,
      kind: "refund",
      ref: `stripe:refund:${randomUUID()}:200`,
      meta: {},
    });
    for (let run = 0; run < 3; run++) {
      const hold = await credits.reserve(someone);
      if (!hold.ok) throw new Error("should pass");
      await credits.settle(someone, hold, {
        ref: `run:${randomUUID()}`,
        costUsd: 0.001,
        source: "chat",
      });
    }
    const newest = await credits.ledger(someone.id, 2);
    expect(newest.map((entry) => entry.kind)).toEqual(["usage", "usage"]);
    const bought = await credits.ledger(someone.id, 2, ["purchase", "refund"]);
    expect(bought.map((entry) => entry.kind).sort()).toEqual([
      "purchase",
      "refund",
    ]);
    expect(await credits.ledger(someone.id, 10, ["adjust"])).toEqual([]);
  });

  test("a forged webhook is refused and grants nothing", async () => {
    const someone = user();
    const forged = await deliver(
      "checkout.session.completed",
      checkout(someone.id),
      "whsec_not_the_secret",
    );
    expect(forged.status).toBe(403);
    expect((await credits.balance(someone.id)).paid).toBe(0);
  });

  test("purchases booked through Polar stay in the balance", async () => {
    const someone = user();
    await credits.adjustPaid({
      userId: someone.id,
      amountMc: 500_000,
      kind: "purchase",
      ref: `polar:order:${randomUUID()}`,
      meta: { orderId: randomUUID(), credits: 500 },
    });
    await deliver("checkout.session.completed", checkout(someone.id));
    expect((await credits.balance(someone.id)).paid).toBe(1700);
  });

  test("preview sessions bypass billing", async () => {
    const preview = { id: `demo|${randomUUID()}`, demo: true };
    const hold = await credits.reserve(preview);
    expect(hold).toEqual({
      ok: true,
      holdId: null,
      metered: false,
      amountMc: 0,
    });
  });

  test("gateway cost sums string costs and counts missing steps", () => {
    expect(
      credits.gatewayCost([
        { providerMetadata: { gateway: { cost: "0.0125" } } },
        { providerMetadata: { gateway: { cost: "0.0075" } } },
        { providerMetadata: {} },
      ]),
    ).toEqual({ costUsd: 0.02, missing: 1 });
    expect(credits.chargeFor(0.02)).toBe(4000);
  });
});
