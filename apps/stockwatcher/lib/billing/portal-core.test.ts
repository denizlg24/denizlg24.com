import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import {
  type BillingDocument,
  CustomerGone,
  listDocuments,
  PortalError,
  type PortalStripe,
  purchaseHistory,
} from "./portal-core";

const MINE = "cus_mine";
const THEIRS = "cus_theirs";

type Call = [string, ...unknown[]];

/** A Stripe double holding two customers' invoices and receipts. */
function fakeStripe() {
  const calls: Call[] = [];
  const s: PortalStripe = {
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
  return { s, calls };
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
