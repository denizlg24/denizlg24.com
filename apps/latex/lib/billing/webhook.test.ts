import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import { applyEvent, type SessionLike, type WebhookPorts } from "./webhook";

const PACK = 500_000;

const session = (change: Partial<SessionLike> = {}): SessionLike => ({
  id: "cs_test_a1B2c3D4e5",
  mode: "payment",
  payment_status: "paid",
  client_reference_id: "person-ada",
  metadata: { latex_credits: "500" },
  amount_total: 900,
  currency: "eur",
  ...change,
});

type ChargeLike = Pick<
  Stripe.Charge,
  "id" | "amount" | "amount_refunded" | "payment_intent"
>;

const charge = (change: Partial<ChargeLike> = {}): ChargeLike => ({
  id: "ch_1",
  amount: 900,
  amount_refunded: 0,
  payment_intent: "pi_1",
  ...change,
});

type DisputeLike = Pick<
  Stripe.Dispute,
  "id" | "amount" | "charge" | "payment_intent" | "status"
>;

const dispute = (change: Partial<DisputeLike> = {}): DisputeLike => ({
  id: "dp_1",
  amount: 900,
  charge: "ch_1",
  payment_intent: "pi_1",
  status: "needs_response",
  ...change,
});

let events = 0;

/** Every call is a new delivery: an event id of its own. */
function event(type: Stripe.Event["type"], object: object): Stripe.Event {
  events += 1;
  const parsed: Stripe.Event = JSON.parse(
    JSON.stringify({
      id: `evt_${events}`,
      object: "event",
      type,
      api_version: null,
      created: 1_798_000_000 + events,
      livemode: false,
      pending_webhooks: 1,
      request: null,
      data: { object },
    }),
  );
  return parsed;
}

type Taken = Parameters<WebhookPorts["takeBack"]>;

/** Keeps references the way the ledger does: each counts once. */
function recorder(
  found: SessionLike | null = session(),
  charged: Pick<Stripe.Charge, "amount" | "amount_refunded"> = charge(),
) {
  const booked = new Set<string>();
  const once = (ref: string) => {
    if (booked.has(ref)) return false;
    booked.add(ref);
    return true;
  };
  const calls = {
    granted: [] as Parameters<WebhookPorts["grant"]>[],
    taken: [] as Taken[],
    intents: [] as string[],
    charges: [] as string[],
    forgotten: [] as string[],
  };
  const ports: WebhookPorts = {
    grant: async (payment, amount) => {
      calls.granted.push([payment, amount]);
      return once(payment.ref);
    },
    takeBack: async (payment, target, restore) => {
      calls.taken.push([payment, target, restore]);
      return once(payment.ref);
    },
    sessionFor: async (paymentIntent) => {
      calls.intents.push(paymentIntent);
      return found;
    },
    charge: async (id) => {
      calls.charges.push(id);
      return charged;
    },
    forgetCustomer: async (customer) => {
      calls.forgotten.push(customer);
    },
  };
  return { ports, ...calls };
}

const PAID = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
] as const;

describe("a checkout that was paid", () => {
  test.each(PAID)("%s gives the pack to the person", async (type) => {
    const to = recorder();
    expect(await applyEvent(event(type, session()), to.ports)).toBe("granted");
    expect(to.granted).toHaveLength(1);
    expect(to.granted[0]?.[0]).toMatchObject({
      person: "person-ada",
      order: "cs_test_a1B2c3D4e5",
      details: { money: 900, currency: "eur" },
    });
    expect(to.granted[0]?.[1]).toBe(PACK);
    expect(to.taken).toEqual([]);
  });

  test("one session is given once, whichever event says so", async () => {
    const to = recorder();
    const outcomes: string[] = [];
    for (const type of [...PAID, ...PAID])
      outcomes.push(await applyEvent(event(type, session()), to.ports));
    expect(outcomes).toEqual([
      "granted",
      "done before",
      "done before",
      "done before",
    ]);
    expect(new Set(to.granted.map(([payment]) => payment.ref)).size).toBe(1);
  });

  test("two sessions of one person are two purchases", async () => {
    const to = recorder();
    for (const id of ["cs_test_one", "cs_test_two"])
      expect(
        await applyEvent(
          event("checkout.session.completed", session({ id })),
          to.ports,
        ),
      ).toBe("granted");
  });

  test("a pack that cost nothing is given too", async () => {
    const to = recorder();
    const free = session({
      payment_status: "no_payment_required",
      amount_total: 0,
    });
    expect(
      await applyEvent(event("checkout.session.completed", free), to.ports),
    ).toBe("granted");
    expect(to.granted[0]?.[1]).toBe(PACK);
  });

  test("an unpaid one waits, and is given once the money clears", async () => {
    const to = recorder();
    expect(
      await applyEvent(
        event(
          "checkout.session.completed",
          session({ payment_status: "unpaid" }),
        ),
        to.ports,
      ),
    ).toBe("waiting for payment");
    expect(to.granted).toEqual([]);
    expect(
      await applyEvent(
        event("checkout.session.async_payment_succeeded", session()),
        to.ports,
      ),
    ).toBe("granted");
  });
});

const FOREIGN: [string, Partial<SessionLike>][] = [
  ["without a person", { client_reference_id: null }],
  ["without metadata", { metadata: null }],
  ["without our key", { metadata: {} }],
  ["of the other app", { metadata: { credits: "500" } }],
  ["for a subscription", { mode: "subscription" }],
];

describe("a checkout that is not ours", () => {
  for (const type of PAID)
    test.each(FOREIGN)(`${type} %s is ignored`, async (_, change) => {
      const to = recorder();
      expect(await applyEvent(event(type, session(change)), to.ports)).toBe(
        "ignored",
      );
      expect(to.granted).toEqual([]);
      expect(to.taken).toEqual([]);
    });

  test("an unpaid one of the other app is ignored", async () => {
    const to = recorder();
    const other = session({
      payment_status: "unpaid",
      metadata: { credits: "500" },
    });
    expect(
      await applyEvent(event("checkout.session.completed", other), to.ports),
    ).toBe("ignored");
  });
});

describe("a refund", () => {
  const refund = (amount_refunded: number, change: Partial<ChargeLike> = {}) =>
    event("charge.refunded", charge({ amount_refunded, ...change }));

  test("takes back the share of the pack that was refunded", async () => {
    const to = recorder();
    expect(await applyEvent(refund(225), to.ports)).toBe("taken back");
    expect(to.intents).toEqual(["pi_1"]);
    expect(to.taken).toHaveLength(1);
    expect(to.taken[0]?.[0]).toMatchObject({
      person: "person-ada",
      order: "cs_test_a1B2c3D4e5",
    });
    // 225 of 900 is a quarter of 500 credits.
    expect(to.taken[0]?.[1]).toBe(125_000);
    expect(to.taken[0]?.[2]).not.toBe(true);
    expect(to.granted).toEqual([]);
  });

  test("of everything takes back the whole pack", async () => {
    const to = recorder();
    await applyEvent(refund(900), to.ports);
    expect(to.taken[0]?.[1]).toBe(PACK);
  });

  test("after another aims for the share of both, under its own reference", async () => {
    const to = recorder();
    expect(await applyEvent(refund(225), to.ports)).toBe("taken back");
    expect(await applyEvent(refund(450), to.ports)).toBe("taken back");
    expect(to.taken.map(([, target]) => target)).toEqual([125_000, 250_000]);
    expect(to.taken[0]?.[0].ref).not.toBe(to.taken[1]?.[0].ref);
  });

  test("told twice is done once", async () => {
    const to = recorder();
    expect(await applyEvent(refund(225), to.ports)).toBe("taken back");
    expect(await applyEvent(refund(225), to.ports)).toBe("done before");
  });

  test("finds the session through an expanded payment intent", async () => {
    const to = recorder();
    const expanded = {
      ...charge({ amount_refunded: 900 }),
      payment_intent: { id: "pi_9", object: "payment_intent" },
    };
    expect(await applyEvent(event("charge.refunded", expanded), to.ports)).toBe(
      "taken back",
    );
    expect(to.intents).toEqual(["pi_9"]);
  });

  test("without a session is ignored", async () => {
    const to = recorder(null);
    expect(await applyEvent(refund(900), to.ports)).toBe("ignored");
    expect(to.taken).toEqual([]);
  });

  test("of a charge without a payment intent is ignored", async () => {
    const to = recorder(null);
    expect(
      await applyEvent(refund(900, { payment_intent: null }), to.ports),
    ).toBe("ignored");
    expect(to.taken).toEqual([]);
  });

  test.each(FOREIGN)("of a sale %s takes nothing", async (_, change) => {
    const to = recorder(session(change));
    expect(await applyEvent(refund(900), to.ports)).toBe("ignored");
    expect(to.taken).toEqual([]);
  });
});

describe("a dispute", () => {
  const withdrawn = () => event("charge.dispute.funds_withdrawn", dispute());
  const reinstated = () =>
    event("charge.dispute.funds_reinstated", dispute({ status: "won" }));

  test("that takes the money takes the whole pack", async () => {
    const to = recorder();
    expect(await applyEvent(withdrawn(), to.ports)).toBe("taken back");
    expect(to.taken).toHaveLength(1);
    expect(to.taken[0]?.[0]).toMatchObject({
      person: "person-ada",
      order: "cs_test_a1B2c3D4e5",
    });
    expect(to.taken[0]?.[1]).toBe(PACK);
    expect(to.taken[0]?.[2]).not.toBe(true);
  });

  test("takes the whole pack even after part was refunded", async () => {
    const to = recorder(session(), charge({ amount_refunded: 225 }));
    await applyEvent(withdrawn(), to.ports);
    expect(to.taken[0]?.[1]).toBe(PACK);
  });

  test("that is won gives everything back when nothing was refunded", async () => {
    const to = recorder();
    expect(await applyEvent(reinstated(), to.ports)).toBe("given back");
    expect(to.charges).toEqual(["ch_1"]);
    expect(to.taken).toHaveLength(1);
    expect(to.taken[0]?.[0]).toMatchObject({
      person: "person-ada",
      order: "cs_test_a1B2c3D4e5",
    });
    expect(to.taken[0]?.[1]).toBe(0);
    expect(to.taken[0]?.[2]).toBe(true);
    expect(to.granted).toEqual([]);
  });

  test("that is won still leaves out what was refunded", async () => {
    const to = recorder(session(), charge({ amount_refunded: 225 }));
    expect(await applyEvent(reinstated(), to.ports)).toBe("given back");
    expect(to.taken[0]?.[1]).toBe(125_000);
    expect(to.taken[0]?.[2]).toBe(true);
  });

  test("told twice is done once, each way", async () => {
    const to = recorder();
    const outcomes: string[] = [];
    for (const next of [withdrawn, withdrawn, reinstated, reinstated])
      outcomes.push(await applyEvent(next(), to.ports));
    expect(outcomes).toEqual([
      "taken back",
      "done before",
      "given back",
      "done before",
    ]);
  });

  for (const next of [withdrawn, reinstated]) {
    const { type } = next();

    test(`${type} without a session is ignored`, async () => {
      const to = recorder(null);
      expect(await applyEvent(next(), to.ports)).toBe("ignored");
      expect(to.taken).toEqual([]);
    });

    test.each(FOREIGN)(`${type} of a sale %s is ignored`, async (_, change) => {
      const to = recorder(session(change));
      expect(await applyEvent(next(), to.ports)).toBe("ignored");
      expect(to.taken).toEqual([]);
    });
  }
});

test("a payment, its refunds and its dispute never share a reference", async () => {
  const refunded = charge({ amount_refunded: 450 });
  const to = recorder(session(), refunded);
  const outcomes: string[] = [];
  for (const next of [
    event("checkout.session.completed", session()),
    event("charge.refunded", charge({ amount_refunded: 225 })),
    event("charge.refunded", refunded),
    event("charge.dispute.funds_withdrawn", dispute()),
    event("charge.dispute.funds_reinstated", dispute({ status: "won" })),
  ])
    outcomes.push(await applyEvent(next, to.ports));
  expect(outcomes).toEqual([
    "granted",
    "taken back",
    "taken back",
    "taken back",
    "given back",
  ]);
  expect(to.taken.map(([, target]) => target)).toEqual([
    125_000, 250_000, 500_000, 250_000,
  ]);
  const refs = [...to.granted, ...to.taken].map(([payment]) => payment.ref);
  expect(new Set(refs).size).toBe(5);
});

test("a deleted customer is forgotten", async () => {
  const to = recorder();
  expect(
    await applyEvent(
      event("customer.deleted", { id: "cus_1", object: "customer" }),
      to.ports,
    ),
  ).toBe("customer forgotten");
  expect(to.forgotten).toEqual(["cus_1"]);
});

const OTHERS: [Stripe.Event["type"], object][] = [
  ["checkout.session.expired", session({ payment_status: "unpaid" })],
  [
    "checkout.session.async_payment_failed",
    session({ payment_status: "unpaid" }),
  ],
  ["charge.succeeded", charge()],
  ["charge.dispute.created", dispute()],
  ["charge.dispute.closed", dispute({ status: "lost" })],
  ["customer.updated", { id: "cus_1", object: "customer" }],
];

test.each(OTHERS)("%s changes nothing", async (type, object) => {
  const to = recorder();
  expect(await applyEvent(event(type, object), to.ports)).toBe("ignored");
  expect(to.granted).toEqual([]);
  expect(to.taken).toEqual([]);
  expect(to.forgotten).toEqual([]);
});

describe("a failure reaches Stripe, so that it asks again", () => {
  const broken = async () => {
    throw new Error("unreachable");
  };

  const failures: [string, Partial<WebhookPorts>, Stripe.Event][] = [
    [
      "granting",
      { grant: broken },
      event("checkout.session.completed", session()),
    ],
    [
      "finding the session",
      { sessionFor: broken },
      event("charge.refunded", charge({ amount_refunded: 900 })),
    ],
    [
      "taking back",
      { takeBack: broken },
      event("charge.refunded", charge({ amount_refunded: 900 })),
    ],
    [
      "reading the charge",
      { charge: broken },
      event("charge.dispute.funds_reinstated", dispute()),
    ],
    [
      "forgetting",
      { forgetCustomer: broken },
      event("customer.deleted", { id: "cus_1", object: "customer" }),
    ],
  ];

  test.each(failures)("%s", async (_, port, next) => {
    const ports: WebhookPorts = { ...recorder().ports, ...port };
    await expect(applyEvent(next, ports)).rejects.toThrow("unreachable");
  });
});
