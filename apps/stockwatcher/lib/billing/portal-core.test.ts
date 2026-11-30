import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import {
  addTaxId,
  type BillingDocument,
  CustomerGone,
  cardAdded,
  listCards,
  listDocuments,
  PortalError,
  type PortalStripe,
  portalSummary,
  purchaseHistory,
  removeCard,
  removeTaxId,
  setDefaultCard,
  startCardSetup,
  updateDetails,
} from "./portal-core";

const MINE = "cus_mine";
const THEIRS = "cus_theirs";

type Call = [string, ...unknown[]];

/** A Stripe double holding two customers' cards, tax ids and documents. */
function fakeStripe() {
  const calls: Call[] = [];
  const customers: Record<string, Stripe.Customer> = {
    [MINE]: {
      id: MINE,
      name: "Ana",
      email: "ana@example.com",
      address: null,
      invoice_settings: { default_payment_method: "pm_mine_1" },
      tax_ids: { data: [] },
    } as unknown as Stripe.Customer,
    [THEIRS]: {
      id: THEIRS,
      invoice_settings: { default_payment_method: "pm_theirs" },
      tax_ids: { data: [] },
    } as unknown as Stripe.Customer,
  };
  const methods: Stripe.PaymentMethod[] = [
    ["pm_mine_1", MINE, "4242"],
    ["pm_mine_2", MINE, "5555"],
    ["pm_theirs", THEIRS, "0005"],
  ].map(
    ([id, customer, last4]) =>
      ({
        id,
        customer,
        card: { brand: "visa", last4, exp_month: 4, exp_year: 2030 },
      }) as unknown as Stripe.PaymentMethod,
  );
  const taxIds: Stripe.TaxId[] = [
    { id: "txi_mine", customer: MINE, type: "eu_vat", value: "PT1" },
    { id: "txi_theirs", customer: THEIRS, type: "eu_vat", value: "PT2" },
  ] as unknown as Stripe.TaxId[];

  const s: PortalStripe = {
    customers: {
      async retrieve(id) {
        calls.push(["customers.retrieve", id]);
        const customer = customers[id];
        if (!customer) throw new Error("No such customer");
        return customer;
      },
      async update(id, params) {
        calls.push(["customers.update", id, params]);
        const settings = params.invoice_settings?.default_payment_method;
        if (settings !== undefined)
          customers[id].invoice_settings.default_payment_method =
            settings || null;
        return customers[id];
      },
      async createTaxId(id, params) {
        calls.push(["customers.createTaxId", id, params]);
        if (params.value === "bad") throw new Error("invalid");
        return {
          id: "txi_new",
          customer: id,
          type: params.type,
          value: params.value,
          verification: { status: "pending" },
        } as unknown as Stripe.TaxId;
      },
      async retrieveTaxId(id, taxId) {
        calls.push(["customers.retrieveTaxId", id, taxId]);
        const found = taxIds.find(
          (item) => item.id === taxId && item.customer === id,
        );
        if (!found) throw new Error("No such tax id");
        return found;
      },
      async deleteTaxId(id, taxId) {
        calls.push(["customers.deleteTaxId", id, taxId]);
        return {};
      },
    },
    paymentMethods: {
      async list(params) {
        calls.push(["paymentMethods.list", params.customer]);
        return {
          data: methods.filter((method) => method.customer === params.customer),
        };
      },
      async retrieve(id) {
        calls.push(["paymentMethods.retrieve", id]);
        const found = methods.find((method) => method.id === id);
        if (!found) throw new Error("No such payment method");
        return found;
      },
      async update(id, params) {
        calls.push(["paymentMethods.update", id, params]);
        const found = methods.find((method) => method.id === id);
        if (!found) throw new Error("No such payment method");
        Object.assign(found, params);
        return found;
      },
      async detach(id) {
        calls.push(["paymentMethods.detach", id]);
        const index = methods.findIndex((method) => method.id === id);
        const [method] = methods.splice(index, 1);
        return method;
      },
    },
    setupIntents: {
      async create(params) {
        calls.push(["setupIntents.create", params]);
        return { client_secret: "seti_1_secret_x" } as Stripe.SetupIntent;
      },
    },
    invoices: {
      async list(params) {
        calls.push(["invoices.list", params.customer]);
        return {
          data: [
            {
              id: "in_1",
              customer: params.customer,
              status: "paid",
              total: 900,
              currency: "eur",
              created: 1_764_000_000,
              number: "SW-0001",
              hosted_invoice_url: "https://invoice.stripe.com/i/1",
              invoice_pdf: "https://pay.stripe.com/invoice/1/pdf",
            },
            { id: "in_draft", customer: params.customer, status: "draft" },
            { id: "in_other", customer: THEIRS, status: "paid" },
          ] as unknown as Stripe.Invoice[],
        };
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
  return { s, calls, customers, methods };
}

const rejectsWith = async (
  promise: Promise<unknown>,
  status: PortalError["status"],
) => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(PortalError);
  expect((error as PortalError).status).toBe(status);
};

describe("payment methods", () => {
  test("lists only the customer's cards and marks the default", async () => {
    const { s } = fakeStripe();
    const cards = await listCards(s, MINE);
    expect(cards.map((card) => [card.id, card.isDefault])).toEqual([
      ["pm_mine_1", true],
      ["pm_mine_2", false],
    ]);
  });

  test("a card setup is always for the stored customer, off-session", async () => {
    const { s, calls } = fakeStripe();
    expect(await startCardSetup(s, MINE)).toBe("seti_1_secret_x");
    expect(calls).toContainEqual([
      "setupIntents.create",
      {
        customer: MINE,
        usage: "off_session",
        allowed_payment_method_types: ["card"],
      },
    ]);
  });

  test("another customer's card cannot be made default or removed", async () => {
    const { s, calls } = fakeStripe();
    await rejectsWith(setDefaultCard(s, MINE, "pm_theirs"), 404);
    await rejectsWith(removeCard(s, MINE, "pm_theirs", true), 404);
    await rejectsWith(removeCard(s, MINE, "pm_missing", true), 404);
    expect(calls.some(([name]) => name === "customers.update")).toBe(false);
    expect(calls.some(([name]) => name === "paymentMethods.detach")).toBe(
      false,
    );
  });

  test("a card added in the portal is offered at checkout", async () => {
    const { s, methods, customers } = fakeStripe();
    await cardAdded(s, MINE, "pm_mine_2");
    expect(
      methods.find((method) => method.id === "pm_mine_2")?.allow_redisplay,
    ).toBe("always");
    expect(customers[MINE].invoice_settings.default_payment_method).toBe(
      "pm_mine_1",
    );
  });

  test("the first card added becomes the default", async () => {
    const { s, customers } = fakeStripe();
    Object.assign(customers[MINE].invoice_settings, {
      default_payment_method: null,
    });
    await cardAdded(s, MINE, "pm_mine_2");
    expect(customers[MINE].invoice_settings.default_payment_method).toBe(
      "pm_mine_2",
    );
  });

  test("another customer's card is never finished as added", async () => {
    const { s, calls } = fakeStripe();
    await rejectsWith(cardAdded(s, MINE, "pm_theirs"), 404);
    expect(
      calls.some(
        ([name]) =>
          name === "paymentMethods.update" || name === "customers.update",
      ),
    ).toBe(false);
  });

  test("sets the default on the stored customer", async () => {
    const { s, customers } = fakeStripe();
    await setDefaultCard(s, MINE, "pm_mine_2");
    expect(customers[MINE].invoice_settings.default_payment_method).toBe(
      "pm_mine_2",
    );
  });

  test("the default card is not removed without confirmation", async () => {
    const { s, calls } = fakeStripe();
    await rejectsWith(removeCard(s, MINE, "pm_mine_1", false), 409);
    expect(calls.some(([name]) => name === "paymentMethods.detach")).toBe(
      false,
    );
  });

  test("removing the confirmed default promotes another card", async () => {
    const { s, customers, methods } = fakeStripe();
    await removeCard(s, MINE, "pm_mine_1", true);
    expect(methods.map((method) => method.id)).not.toContain("pm_mine_1");
    expect(customers[MINE].invoice_settings.default_payment_method).toBe(
      "pm_mine_2",
    );
  });

  test("a non-default card is removed without touching the default", async () => {
    const { s, customers, calls } = fakeStripe();
    await removeCard(s, MINE, "pm_mine_2", false);
    expect(customers[MINE].invoice_settings.default_payment_method).toBe(
      "pm_mine_1",
    );
    expect(calls.some(([name]) => name === "customers.update")).toBe(false);
  });
});

describe("a customer deleted in Stripe", () => {
  test("is reported as gone, deleted or missing", async () => {
    const { s, customers } = fakeStripe();
    customers[MINE] = {
      id: MINE,
      deleted: true,
    } as unknown as Stripe.Customer;
    const deleted = await portalSummary(s, MINE).catch((error) => error);
    expect(deleted).toBeInstanceOf(CustomerGone);
    expect((deleted as CustomerGone).customerId).toBe(MINE);

    s.customers.retrieve = async () => {
      throw Object.assign(new Error("No such customer"), {
        code: "resource_missing",
        param: "id",
      });
    };
    expect(await portalSummary(s, MINE).catch((error) => error)).toBeInstanceOf(
      CustomerGone,
    );
  });

  test("other Stripe failures are not mistaken for a deleted customer", async () => {
    const { s } = fakeStripe();
    s.customers.retrieve = async () => {
      throw Object.assign(new Error("rate limited"), { code: "rate_limit" });
    };
    const error = await portalSummary(s, MINE).catch((reason) => reason);
    expect(error).not.toBeInstanceOf(PortalError);
  });
});

describe("billing details and tax ids", () => {
  test("summary reads the stored customer", async () => {
    const { s } = fakeStripe();
    const summary = await portalSummary(s, MINE);
    expect(summary.details).toMatchObject({
      name: "Ana",
      email: "ana@example.com",
    });
    expect(summary.cards).toHaveLength(2);
  });

  test("updates go to the stored customer only", async () => {
    const { s, calls } = fakeStripe();
    await updateDetails(s, MINE, {
      name: "Ana Lopes",
      email: "ana@example.com",
      address: {
        line1: "Rua Augusta 1",
        line2: null,
        city: "Lisboa",
        postal_code: "1100-053",
        state: null,
        country: "PT",
      },
    });
    const update = calls.find(([name]) => name === "customers.update");
    expect(update?.[1]).toBe(MINE);
    expect(update?.[2]).toMatchObject({
      name: "Ana Lopes",
      address: { line2: "", country: "PT" },
    });
  });

  test("another customer's tax id cannot be removed", async () => {
    const { s, calls } = fakeStripe();
    await rejectsWith(removeTaxId(s, MINE, "txi_theirs"), 404);
    expect(calls.some(([name]) => name === "customers.deleteTaxId")).toBe(
      false,
    );
    await removeTaxId(s, MINE, "txi_mine");
    expect(calls).toContainEqual(["customers.deleteTaxId", MINE, "txi_mine"]);
  });

  test("a rejected tax id is a generic 400", async () => {
    const { s } = fakeStripe();
    await rejectsWith(addTaxId(s, MINE, { type: "eu_vat", value: "bad" }), 400);
    expect(
      await addTaxId(s, MINE, { type: "eu_vat", value: "PT999" }),
    ).toMatchObject({ id: "txi_new", status: "pending" });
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
