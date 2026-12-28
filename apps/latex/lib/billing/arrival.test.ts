import { describe, expect, test } from "bun:test";
import {
  arrivalIn,
  awaitArrival,
  type CheckoutRead,
  type CheckoutState,
} from "./arrival";

const checkout = (change: Partial<CheckoutState> = {}): CheckoutState => ({
  credits: 500,
  expired: false,
  settling: false,
  ...change,
});

const OPEN: CheckoutRead = { checkout: checkout(), booked: false };
const UNKNOWN: CheckoutRead = { checkout: null, booked: false };
const BOOKED: CheckoutRead = { checkout: checkout(), booked: true };
const EXPIRED: CheckoutRead = {
  checkout: checkout({ expired: true }),
  booked: false,
};
const SETTLING: CheckoutRead = {
  checkout: checkout({ settling: true }),
  booked: false,
};

describe("one look at a checkout", () => {
  test.each([
    checkout(),
    checkout({ expired: true }),
    checkout({ settling: true }),
    checkout({ expired: true, settling: true }),
    null,
  ])("booked credits have been added, whatever Stripe says: %#", (state) => {
    expect(arrivalIn({ checkout: state, booked: true })).toBe("added");
  });

  test("an expired checkout is expired", () => {
    expect(arrivalIn(EXPIRED)).toBe("expired");
  });

  test("a payment that has yet to clear is settling", () => {
    expect(arrivalIn(SETTLING)).toBe("settling");
  });

  test("anything else is uncertain", () => {
    expect(arrivalIn(OPEN)).toBeNull();
    expect(arrivalIn(UNKNOWN)).toBeNull();
  });
});

describe("waiting for a purchase", () => {
  /** Answers the reads in turn, then the last one for ever. */
  function desk(...answers: (CheckoutRead | Error)[]) {
    const log: ("read" | "wait")[] = [];
    const waits: number[] = [];
    let next = 0;
    return {
      log,
      waits,
      read: async () => {
        log.push("read");
        const answer = answers[Math.min(next, answers.length - 1)] ?? OPEN;
        next += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      wait: async (ms: number) => {
        log.push("wait");
        waits.push(ms);
      },
    };
  }

  test.each([
    ["added", BOOKED],
    ["expired", EXPIRED],
    ["settling", SETTLING],
  ] as const)(
    "%s at the first look needs no waiting",
    async (arrival, read) => {
      const at = desk(read);
      expect(await awaitArrival(at.read, at.wait, 5)).toBe(arrival);
      expect(at.log).toEqual(["read"]);
    },
  );

  test("looks again until it is certain, waiting in between", async () => {
    const at = desk(OPEN, UNKNOWN, BOOKED);
    expect(await awaitArrival(at.read, at.wait, 5)).toBe("added");
    expect(at.log).toEqual(["read", "wait", "read", "wait", "read"]);
    for (const ms of at.waits) expect(ms).toBeGreaterThan(0);
  });

  test("a look that fails is not the end", async () => {
    const at = desk(new Error("offline"), OPEN, new Error("offline"), BOOKED);
    expect(await awaitArrival(at.read, at.wait, 5)).toBe("added");
    expect(at.log.filter((step) => step === "read")).toHaveLength(4);
  });

  test("the last look still counts", async () => {
    const at = desk(OPEN, OPEN, BOOKED);
    expect(await awaitArrival(at.read, at.wait, 3)).toBe("added");
  });

  test("is late after as many looks as it was given", async () => {
    const at = desk(OPEN, OPEN, OPEN, BOOKED);
    expect(await awaitArrival(at.read, at.wait, 3)).toBe("late");
    expect(at.log).toEqual(["read", "wait", "read", "wait", "read"]);
  });

  test("is late when every look fails", async () => {
    const at = desk(new Error("offline"));
    expect(await awaitArrival(at.read, at.wait, 3)).toBe("late");
    expect(at.log.filter((step) => step === "read")).toHaveLength(3);
  });

  test("a single look never waits", async () => {
    const at = desk(OPEN);
    expect(await awaitArrival(at.read, at.wait, 1)).toBe("late");
    expect(at.log).toEqual(["read"]);
  });

  test("gives up by itself when no limit is given", async () => {
    const at = desk(OPEN);
    expect(await awaitArrival(at.read, at.wait)).toBe("late");
  });
});
