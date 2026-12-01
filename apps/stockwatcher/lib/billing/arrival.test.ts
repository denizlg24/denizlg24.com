import { describe, expect, test } from "bun:test";
import {
  type Arrival,
  arrivalNotice,
  awaitArrival,
  type CheckoutState,
  decide,
  type SessionRead,
  timedOut,
} from "./arrival";

const state = (overrides: Partial<CheckoutState> = {}): CheckoutState => ({
  status: "complete",
  paymentStatus: "paid",
  credits: 1200,
  ...overrides,
});

/** Replays one poll result per call, repeating the last; null throws. */
function polls(...reads: (SessionRead | null | "throw")[]) {
  let call = 0;
  const waits: number[] = [];
  return {
    read: async () => {
      const next = reads[Math.min(call++, reads.length - 1)];
      if (next === "throw") throw new Error("network");
      return next;
    },
    wait: async (ms: number) => {
      waits.push(ms);
    },
    calls: () => call,
    waits,
  };
}

const run = (fake: ReturnType<typeof polls>) =>
  awaitArrival(fake.read, fake.wait, { tries: 6 });

describe("after checkout", () => {
  test("a 100% promotion code is a success with nothing charged", async () => {
    const free = state({ paymentStatus: "no_payment_required" });
    const fake = polls(
      { checkout: free, booked: false },
      { checkout: free, booked: true },
    );
    const arrival = await run(fake);
    expect(arrival).toEqual({ state: "added", credits: 1200, free: true });
    expect(arrivalNotice(arrival)).toEqual({
      tone: "success",
      text: "Promotion applied, nothing was charged. 1,200 credits were added to your balance.",
    });
  });

  test("a free session not booked yet is pending, never failed", async () => {
    const free = state({ paymentStatus: "no_payment_required" });
    const arrival = await run(polls({ checkout: free, booked: false }));
    expect(arrival).toEqual({ state: "pending", free: true });
    expect(arrivalNotice(arrival).tone).toBe("info");
    expect(arrivalNotice(arrival).text).toContain("nothing was charged");
  });

  test("a paid session is added once the webhook books it", async () => {
    const fake = polls(
      { checkout: state({ status: "open" }), booked: false },
      { checkout: state(), booked: false },
      { checkout: state(), booked: true },
    );
    expect(await run(fake)).toEqual({
      state: "added",
      credits: 1200,
      free: false,
    });
    expect(fake.calls()).toBe(3);
  });

  test("only an expired session is a failure", async () => {
    const arrival = await run(
      polls({ checkout: state({ status: "expired" }), booked: false }),
    );
    expect(arrival).toEqual({ state: "failed" });
    expect(arrivalNotice(arrival).tone).toBe("error");
  });

  test("a delayed payment method is processing", async () => {
    expect(
      await run(
        polls({ checkout: state({ paymentStatus: "unpaid" }), booked: false }),
      ),
    ).toEqual({ state: "processing" });
  });

  test("an unreadable status checks the ledger instead of claiming nothing was charged", async () => {
    // Stripe unreadable (checkout null), request failures, then the ledger answers.
    const fake = polls(
      "throw",
      { checkout: null, booked: false },
      { checkout: null, booked: true },
    );
    expect(await run(fake)).toEqual({
      state: "added",
      credits: null,
      free: null,
    });

    const never = await run(polls("throw"));
    expect(never).toEqual({ state: "unconfirmed" });
    expect(arrivalNotice(never).text).not.toContain("Nothing was charged");
    expect(arrivalNotice(never).tone).toBe("info");
  });

  test("a status read once is kept across later failed reads", async () => {
    const free = state({ paymentStatus: "no_payment_required" });
    const fake = polls({ checkout: free, booked: false }, "throw", {
      checkout: null,
      booked: true,
    });
    expect(await run(fake)).toEqual({
      state: "added",
      credits: 1200,
      free: true,
    });
  });

  test("polls fast first, then slower, and stops at the limit", async () => {
    const fake = polls({ checkout: state({ status: "open" }), booked: false });
    await awaitArrival(fake.read, fake.wait, {
      tries: 4,
      fast: 2,
      fastMs: 10,
      slowMs: 20,
    });
    expect(fake.calls()).toBe(4);
    expect(fake.waits).toEqual([10, 10, 20]);
  });
});

describe("decide", () => {
  test("a booked row wins over any state", () => {
    expect(
      decide({ checkout: state({ status: "expired" }), booked: true }, null),
    ).toMatchObject({ state: "added" });
  });

  test("open sessions keep polling", () => {
    expect(
      decide({ checkout: state({ status: "open" }), booked: false }, null),
    ).toBeNull();
    expect(decide(null, null)).toBeNull();
  });

  test("giving up", () => {
    expect(timedOut(null)).toEqual({ state: "unconfirmed" });
    expect(timedOut(state())).toEqual({ state: "pending", free: false });
  });

  test("every arrival has a notice", () => {
    const all: Arrival[] = [
      { state: "added", credits: 5, free: false },
      { state: "added", credits: null, free: null },
      { state: "processing" },
      { state: "pending", free: false },
      { state: "unconfirmed" },
      { state: "failed" },
    ];
    for (const arrival of all) expect(arrivalNotice(arrival).text).toBeTruthy();
  });
});
