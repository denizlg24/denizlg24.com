import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import {
  type BillingDocument,
  CustomerGone,
  cardAdded,
  invoicePdf,
  listCards,
  listDocuments,
  PortalError,
  type PortalStripe,
  purchaseHistory,
  removeCard,
  setDefaultCard,
  startCardSetup,
} from "./portal-core";
import { fetchStripeFile, stripeFileUrl } from "./stripe-core";

const MINE = "cus_mine";
const THEIRS = "cus_theirs";

type Call = [string, ...unknown[]];

/** A Stripe double holding two customers' cards, invoices and receipts. */
function fakeStripe() {
  const calls: Call[] = [];
  const methods = new Map<string, { customer: string | null; last4: string }>([
    ["pm_mine_1", { customer: MINE, last4: "4242" }],
    ["pm_mine_2", { customer: MINE, last4: "1881" }],
    ["pm_theirs", { customer: THEIRS, last4: "0005" }],
  ]);
  let defaultMethod: string | null = "pm_mine_1";
  const method = (id: string) => {
    const found = methods.get(id);
    if (!found)
      throw Object.assign(new Error("No such"), { code: "resource_missing" });
    return {
      id,
      customer: found.customer,
      allow_redisplay: "unspecified",
      card: { brand: "visa", last4: found.last4, exp_month: 4, exp_year: 2031 },
    } as unknown as Stripe.PaymentMethod;
  };
  const invoice = (id: string, customer: string, extra = {}) =>
    ({
      id,
      customer,
      status: "paid",
      total: 900,
      currency: "eur",
      created: 1_764_000_000,
      number: "SW-0001",
      hosted_invoice_url: "https://invoice.stripe.com/i/1",
      invoice_pdf: "https://pay.stripe.com/invoice/1/pdf",
      ...extra,
    }) as unknown as Stripe.Invoice;
  const s: PortalStripe = {
    customers: {
      async retrieve(id) {
        calls.push(["customers.retrieve", id]);
        return {
          id,
          name: "Ana",
          email: "ana@example.com",
          phone: null,
          address: null,
          invoice_settings: { default_payment_method: defaultMethod },
        } as unknown as Stripe.Customer;
      },
      async update(id, params) {
        calls.push(["customers.update", id, params]);
        const next = params.invoice_settings?.default_payment_method;
        if (next !== undefined) defaultMethod = next || null;
        return { id, ...params } as unknown as Stripe.Customer;
      },
    },
    paymentMethods: {
      async list(params) {
        calls.push(["paymentMethods.list", params.customer]);
        // A misbehaving list still returns someone else's card; it is dropped.
        return { data: [...methods.keys()].map(method) };
      },
      async retrieve(id) {
        calls.push(["paymentMethods.retrieve", id]);
        return method(id);
      },
      async update(id, params) {
        calls.push(["paymentMethods.update", id, params]);
        return method(id);
      },
      async detach(id) {
        calls.push(["paymentMethods.detach", id]);
        const found = methods.get(id);
        if (found) found.customer = null;
        return method(id);
      },
    },
    setupIntents: {
      async create(params) {
        calls.push(["setupIntents.create", params.customer]);
        return { client_secret: "seti_secret" } as Stripe.SetupIntent;
      },
    },
    invoices: {
      async list(params) {
        calls.push(["invoices.list", params.customer]);
        return {
          data: [
            invoice("in_1", params.customer as string),
            { id: "in_draft", customer: params.customer, status: "draft" },
            { id: "in_other", customer: THEIRS, status: "paid" },
          ] as unknown as Stripe.Invoice[],
        };
      },
      async retrieve(id) {
        calls.push(["invoices.retrieve", id]);
        if (id === "in_1") return invoice(id, MINE);
        if (id === "in_theirs") return invoice(id, THEIRS);
        if (id === "in_draft")
          return invoice(id, MINE, { status: "draft", invoice_pdf: null });
        throw Object.assign(new Error("No such invoice"), {
          code: "resource_missing",
        });
      },
    },
    charges: {
      async list(params) {
        calls.push(["charges.list", params.customer]);
        return {
          data: [
            {
              id: "ch_1",
              customer: params.customer,
              status: "succeeded",
              amount: 900,
              amount_refunded: 450,
              refunded: false,
              currency: "eur",
              created: 1_764_000_100,
              receipt_url: "https://pay.stripe.com/receipts/1",
              receipt_number: "1234",
              payment_intent: "pi_1",
            },
            { id: "ch_other", customer: THEIRS, amount: 1 },
          ] as unknown as Stripe.Charge[],
        };
      },
    },
  };
  return { s, calls, methods, defaultOf: () => defaultMethod };
}

const missingCustomer = () =>
  Object.assign(new Error("No such customer"), {
    code: "resource_missing",
    param: "customer",
  });

describe("a customer deleted in Stripe", () => {
  test("is reported as gone", async () => {
    const { s } = fakeStripe();
    s.charges.list = async () => {
      throw missingCustomer();
    };
    const gone = await listDocuments(s, MINE).catch((error) => error);
    expect(gone).toBeInstanceOf(CustomerGone);
    expect((gone as CustomerGone).customerId).toBe(MINE);
  });

  test("other Stripe failures are not mistaken for a deleted customer", async () => {
    const { s } = fakeStripe();
    s.invoices.list = async () => {
      throw Object.assign(new Error("rate limited"), { code: "rate_limit" });
    };
    const error = await listDocuments(s, MINE).catch((reason) => reason);
    expect(error).not.toBeInstanceOf(PortalError);
  });
});

describe("documents and purchase history", () => {
  test("lists the customer's invoices and receipts, newest first", async () => {
    const { s } = fakeStripe();
    const docs = await listDocuments(s, MINE);
    expect(docs.map((doc) => [doc.id, doc.kind, doc.status])).toEqual([
      ["ch_1", "receipt", "partially refunded"],
      ["in_1", "invoice", "paid"],
    ]);
    expect(docs[1].pdf).toBe("https://pay.stripe.com/invoice/1/pdf");
  });

  test("ledger purchases join their invoice and receipt; Polar rows stay", async () => {
    const { s } = fakeStripe();
    const docs: BillingDocument[] = await listDocuments(s, MINE);
    const history = purchaseHistory(
      [
        {
          id: "l1",
          kind: "purchase",
          credits: 500,
          createdAt: "2026-11-30T10:00:00.000Z",
          meta: {
            orderId: "cs_1",
            provider: "stripe",
            product: "Stockwatcher 500 credits",
            amount: 900,
            currency: "eur",
            invoice: "in_1",
            paymentIntent: "pi_1",
          },
        },
        {
          id: "l2",
          kind: "usage",
          credits: -2,
          createdAt: "2026-11-30T09:00:00.000Z",
          meta: {},
        },
        {
          id: "l3",
          kind: "purchase",
          credits: 1200,
          createdAt: "2026-11-01T09:00:00.000Z",
          meta: {
            orderId: "0b5c6a9e-1111-4222-8333-944445555666",
            product: "Stockwatcher 1,200 credits",
            amount: 1000,
            currency: "eur",
          },
        },
      ],
      docs,
    );
    expect(history.map((item) => [item.id, item.provider])).toEqual([
      ["l1", "stripe"],
      ["l3", "polar"],
    ]);
    expect(history[0].invoice?.id).toBe("in_1");
    expect(history[0].receipt?.id).toBe("ch_1");
    expect(history[1].invoice).toBeNull();
    expect(history[1].receipt).toBeNull();
  });

  test("each refund row shows its own share, not the running total", () => {
    const refund = (id: string, refundedAmount: number, createdAt: string) => ({
      id,
      kind: "refund",
      credits: -100,
      createdAt,
      meta: {
        orderId: "cs_1",
        provider: "stripe",
        refundedAmount,
        currency: "eur",
      },
    });
    const history = purchaseHistory(
      [
        refund("r2", 700, "2026-11-30T12:00:00.000Z"),
        refund("r1", 300, "2026-11-30T11:00:00.000Z"),
      ],
      [],
    );
    expect(history.map((item) => [item.id, item.amount])).toEqual([
      ["r2", 400],
      ["r1", 300],
    ]);
  });
});

describe("refund state", () => {
  const now = new Date("2026-12-01T12:00:00.000Z");
  const bought = (
    id: string,
    createdAt: string,
    meta: Record<string, unknown> = {},
  ) => ({
    id,
    kind: "purchase",
    credits: 1200,
    createdAt,
    meta: {
      orderId: `cs_test_${id}`,
      provider: "stripe",
      product: "Stockwatcher 1,200 credits",
      amount: 900,
      currency: "usd",
      ...meta,
    },
  });
  const refunded = (
    order: string,
    credits: number,
    refundedAmount: number,
    meta: Record<string, unknown> = {},
  ) => ({
    id: `r-${order}-${refundedAmount}`,
    kind: "refund",
    credits: -credits,
    createdAt: "2026-11-30T12:00:00.000Z",
    meta: {
      orderId: `cs_test_${order}`,
      provider: "stripe",
      refundedAmount,
      currency: "usd",
      ...meta,
    },
  });
  const byId = (rows: ReturnType<typeof purchaseHistory>) =>
    new Map(rows.map((row) => [row.id, row]));

  test("a free pack is marked free, with nothing to refund", () => {
    const [free] = purchaseHistory(
      [bought("free", "2026-11-30T12:00:00.000Z", { amount: 0 })],
      [],
      now,
    );
    expect(free.free).toBe(true);
    expect(free.amount).toBe(0);
    expect(free.refund).toEqual({
      status: "free",
      reversedCredits: 0,
      refundedAmount: null,
      eligible: false,
      until: null,
    });
  });

  test("a paid Stripe pack is eligible within 14 days and not after", () => {
    const rows = byId(
      purchaseHistory(
        [
          bought("fresh", "2026-11-30T12:00:00.000Z"),
          bought("edge", "2026-11-17T12:00:00.000Z"),
          bought("old", "2026-11-17T11:59:00.000Z"),
          {
            ...bought("polar", "2026-11-30T12:00:00.000Z"),
            meta: { orderId: "0b5c6a9e-1111", amount: 900, currency: "usd" },
          },
        ],
        [],
        now,
      ),
    );
    expect(rows.get("fresh")?.refund).toMatchObject({
      status: "none",
      eligible: true,
      until: "2026-12-14T12:00:00.000Z",
    });
    expect(rows.get("edge")?.refund?.eligible).toBe(true);
    expect(rows.get("old")?.refund).toMatchObject({
      eligible: false,
      until: null,
    });
    expect(rows.get("polar")?.provider).toBe("polar");
    expect(rows.get("polar")?.refund?.eligible).toBe(false);
  });

  test("partial and full reversals, including a chargeback", () => {
    const rows = byId(
      purchaseHistory(
        [
          refunded("half", 600, 450),
          bought("half", "2026-11-29T12:00:00.000Z"),
          refunded("all", 300, 225),
          refunded("all", 900, 900),
          bought("all", "2026-11-29T12:00:00.000Z"),
          {
            ...refunded("disputed", 1200, 0, {
              dispute: "dp_1",
              disputeOutcome: "withdrawn",
              refundedAmount: undefined,
              disputedAmount: 900,
            }),
            id: "dispute-row",
          },
          bought("disputed", "2026-11-29T12:00:00.000Z"),
        ],
        [],
        now,
      ),
    );
    expect(rows.get("half")?.refund).toMatchObject({
      status: "partial",
      reversedCredits: 600,
      refundedAmount: 450,
      eligible: true,
    });
    expect(rows.get("all")?.refund).toMatchObject({
      status: "refunded",
      reversedCredits: 1200,
      refundedAmount: 900,
      eligible: false,
    });
    expect(rows.get("disputed")?.refund).toMatchObject({
      status: "refunded",
      eligible: false,
    });
    expect(rows.get("dispute-row")?.kind).toBe("chargeback");
    expect(rows.get("dispute-row")?.refund).toBeNull();
  });

  test("the receipt's refunded amount fills in before the webhook lands", () => {
    const [row] = purchaseHistory(
      [
        bought("pending", "2026-11-30T12:00:00.000Z", {
          paymentIntent: "pi_9",
        }),
      ],
      [
        {
          id: "ch_9",
          kind: "receipt",
          number: null,
          status: "partially refunded",
          amount: 900,
          amountRefunded: 300,
          currency: "usd",
          created: "2026-11-30T12:00:00.000Z",
          url: null,
          pdf: null,
          paymentIntent: "pi_9",
          description: null,
        },
      ],
      now,
    );
    expect(row.refund).toMatchObject({ status: "none", refundedAmount: 300 });
  });
});

describe("cards", () => {
  test("lists only the customer's own cards, default flagged", async () => {
    const { s } = fakeStripe();
    expect(
      (await listCards(s, MINE)).map((card) => [card.last4, card.isDefault]),
    ).toEqual([
      ["4242", true],
      ["1881", false],
    ]);
  });

  test("another customer's card cannot be made default, added or removed", async () => {
    const { s, calls } = fakeStripe();
    for (const action of [
      () => setDefaultCard(s, MINE, "pm_theirs"),
      () => cardAdded(s, MINE, "pm_theirs"),
      () => removeCard(s, MINE, "pm_theirs", true),
      () => removeCard(s, MINE, "pm_missing", true),
    ])
      await expect(action()).rejects.toMatchObject({ status: 404 });
    expect(
      calls.filter(([name]) =>
        [
          "customers.update",
          "paymentMethods.detach",
          "paymentMethods.update",
        ].includes(name),
      ),
    ).toEqual([]);
  });

  test("the default card is removed only when confirmed; the next one takes over", async () => {
    const { s, defaultOf } = fakeStripe();
    await expect(
      removeCard(s, MINE, "pm_mine_1", false),
    ).rejects.toBeInstanceOf(PortalError);
    expect(defaultOf()).toBe("pm_mine_1");
    await removeCard(s, MINE, "pm_mine_1", true);
    expect(defaultOf()).toBe("pm_mine_2");
  });

  test("a non-default card is removed without confirmation", async () => {
    const { s, methods, defaultOf } = fakeStripe();
    await removeCard(s, MINE, "pm_mine_2", false);
    expect(methods.get("pm_mine_2")?.customer).toBeNull();
    expect(defaultOf()).toBe("pm_mine_1");
  });

  test("a confirmed new card is offered at checkout and set default if none", async () => {
    const { s, calls, defaultOf } = fakeStripe();
    await setDefaultCard(s, MINE, "pm_mine_2");
    expect(defaultOf()).toBe("pm_mine_2");
    await cardAdded(s, MINE, "pm_mine_1");
    expect(calls).toContainEqual([
      "paymentMethods.update",
      "pm_mine_1",
      { allow_redisplay: "always" },
    ]);
    expect(defaultOf()).toBe("pm_mine_2");
  });

  test("setup intents are created for the stored customer only", async () => {
    const { s, calls } = fakeStripe();
    expect(await startCardSetup(s, MINE)).toBe("seti_secret");
    expect(calls).toContainEqual(["setupIntents.create", MINE]);
  });
});

describe("invoice PDFs", () => {
  test("only the customer's own finalised invoice is served", async () => {
    const { s } = fakeStripe();
    expect(await invoicePdf(s, MINE, "in_1")).toEqual({
      url: "https://pay.stripe.com/invoice/1/pdf",
      number: "SW-0001",
    });
    for (const id of ["in_theirs", "in_draft", "in_missing"])
      await expect(invoicePdf(s, MINE, id)).rejects.toMatchObject({
        status: 404,
      });
  });

  test("files are fetched from Stripe hosts only", () => {
    expect(stripeFileUrl("https://pay.stripe.com/invoice/1/pdf")).toBe(true);
    expect(stripeFileUrl("https://files.stripe.com/x")).toBe(true);
    for (const url of [
      "http://pay.stripe.com/invoice/1/pdf",
      "https://stripe.com.evil.test/pdf",
      "https://evilstripe.com/pdf",
      "https://user:pw@pay.stripe.com/pdf",
      "not a url",
    ])
      expect(stripeFileUrl(url)).toBe(false);
  });

  /** A fetch stub answering each URL from a table and logging what it was asked. */
  const hops = (table: Record<string, Response>) => {
    const asked: string[] = [];
    const fetcher = async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      asked.push(url);
      return table[url] ?? new Response("missing", { status: 404 });
    };
    return { asked, fetcher };
  };
  const redirect = (location: string) =>
    new Response(null, { status: 302, headers: { location } });

  test("a file is followed through Stripe redirects", async () => {
    const { asked, fetcher } = hops({
      "https://pay.stripe.com/invoice/1/pdf": redirect(
        "https://files.stripe.com/links/abc",
      ),
      "https://files.stripe.com/links/abc": redirect("/files/abc.pdf"),
      "https://files.stripe.com/files/abc.pdf": new Response("%PDF"),
    });
    const response = await fetchStripeFile(
      "https://pay.stripe.com/invoice/1/pdf",
      {},
      fetcher,
    );
    expect(await response?.text()).toBe("%PDF");
    expect(asked).toEqual([
      "https://pay.stripe.com/invoice/1/pdf",
      "https://files.stripe.com/links/abc",
      "https://files.stripe.com/files/abc.pdf",
    ]);
  });

  test("a redirect off Stripe is refused before it is requested", async () => {
    const { asked, fetcher } = hops({
      "https://pay.stripe.com/invoice/1/pdf": redirect(
        "https://storage.example.com/abc.pdf",
      ),
    });
    expect(
      await fetchStripeFile(
        "https://pay.stripe.com/invoice/1/pdf",
        {},
        fetcher,
      ),
    ).toBeNull();
    expect(asked).toEqual(["https://pay.stripe.com/invoice/1/pdf"]);
    expect(
      await fetchStripeFile("https://evil.test/pdf", {}, fetcher),
    ).toBeNull();
    expect(asked).toHaveLength(1);
  });

  test("redirects stop after three hops or without a location", async () => {
    const loop = hops({
      "https://pay.stripe.com/a": redirect("https://pay.stripe.com/b"),
      "https://pay.stripe.com/b": redirect("https://pay.stripe.com/c"),
      "https://pay.stripe.com/c": redirect("https://pay.stripe.com/d"),
      "https://pay.stripe.com/d": redirect("https://pay.stripe.com/e"),
      "https://pay.stripe.com/e": new Response("%PDF"),
    });
    expect(
      await fetchStripeFile("https://pay.stripe.com/a", {}, loop.fetcher),
    ).toBeNull();
    expect(loop.asked).toHaveLength(4);
    const bare = hops({
      "https://pay.stripe.com/a": new Response(null, { status: 302 }),
    });
    expect(
      await fetchStripeFile("https://pay.stripe.com/a", {}, bare.fetcher),
    ).toBeNull();
  });
});
