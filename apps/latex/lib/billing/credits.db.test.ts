import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

const url = process.env.LATEX_TEST_DATABASE_URL;
const everyday = process.env.LATEX_DATABASE_URL;

async function load(testUrl: string) {
  if (testUrl === everyday)
    throw new Error("LATEX_TEST_DATABASE_URL is the everyday database");
  process.env.LATEX_DATABASE_URL = testUrl;
  const database = await import("@/db");
  // Another file may have loaded the pool first, with the everyday address.
  if (database.databaseUrl !== testUrl)
    throw new Error("The pool is not connected to the test database");
  const [schema, credits] = await Promise.all([
    import("@/db/schema"),
    import("./credits"),
  ]);
  return { db: database.db, schema, credits };
}

describe.skipIf(!url)("the credit ledger", () => {
  let loaded: Awaited<ReturnType<typeof load>>;

  beforeAll(async () => {
    if (url) loaded = await load(url);
  });

  async function newPerson() {
    const id = `test-${randomUUID()}`;
    await loaded.db.insert(loaded.schema.people).values({ id, name: "Ada" });
    return id;
  }

  const paymentOf = (person: string, order = `cs_test_${randomUUID()}`) => ({
    person,
    order,
    ref: `ref-${randomUUID()}`,
    details: { money: 900, currency: "eur" },
  });

  /** A person with this many thousandths, and the order that gave them. */
  async function personWith(amount: number) {
    const person = await newPerson();
    const payment = paymentOf(person);
    expect(await loaded.credits.grant(payment, amount)).toBe(true);
    return { person, payment, order: payment.order };
  }

  async function held(person: string, amount: number) {
    const hold = await loaded.credits.hold(person, 1, amount);
    if (!hold) throw new Error("Nothing could be set aside");
    return hold;
  }

  /** What could be set aside now, without leaving it so. */
  async function available(person: string) {
    const hold = await loaded.credits.hold(person, 1, 1_000_000_000);
    if (!hold) return 0;
    await loaded.credits.release(hold.id);
    return hold.amount;
  }

  const times = <T>(count: number, run: (at: number) => Promise<T>) =>
    Promise.all(Array.from({ length: count }, (_, at) => run(at)));

  describe("somebody without credits", () => {
    const expectNothing = async (person: string) => {
      expect(await loaded.credits.balanceOf(person)).toBe(0);
      expect(await loaded.credits.hold(person, 1, 1_000)).toBeNull();
    };

    test("has a balance of zero and nothing to set aside", async () => {
      await expectNothing(await newPerson());
    });

    test("has the same when we do not know them at all", async () => {
      await expectNothing(`test-${randomUUID()}`);
    });
  });

  describe("granting", () => {
    test("adds to the balance, in credits", async () => {
      const { person } = await personWith(500_000);
      expect(await loaded.credits.balanceOf(person)).toBe(500);
      expect(await loaded.credits.grant(paymentOf(person), 1_500)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(501.5);
    });

    test("the same reference again adds nothing", async () => {
      const { person, payment } = await personWith(500_000);
      expect(await loaded.credits.grant(payment, 500_000)).toBe(false);
      expect(await loaded.credits.balanceOf(person)).toBe(500);
    });

    test("one reference ten times at once adds once", async () => {
      const person = await newPerson();
      const payment = paymentOf(person);
      const granted = await times(10, () =>
        loaded.credits.grant(payment, 500_000),
      );
      expect(granted.filter(Boolean)).toHaveLength(1);
      expect(await loaded.credits.balanceOf(person)).toBe(500);
    });

    test("ten payments at once all add", async () => {
      const person = await newPerson();
      const granted = await times(10, () =>
        loaded.credits.grant(paymentOf(person), 7_000),
      );
      expect(granted).toEqual(Array.from({ length: 10 }, () => true));
      expect(await loaded.credits.balanceOf(person)).toBe(70);
    });

    test("is for one person only", async () => {
      const { person } = await personWith(500_000);
      const other = await newPerson();
      expect(await loaded.credits.balanceOf(other)).toBe(0);
      expect(await loaded.credits.balanceOf(person)).toBe(500);
    });
  });

  describe("setting aside", () => {
    test("takes the most asked for when there is enough", async () => {
      const { person } = await personWith(5_000);
      expect((await loaded.credits.hold(person, 100, 2_000))?.amount).toBe(
        2_000,
      );
    });

    test("takes what is left when there is less", async () => {
      const { person } = await personWith(5_000);
      expect((await loaded.credits.hold(person, 100, 9_000))?.amount).toBe(
        5_000,
      );
    });

    test("needs the least asked for, and no more than that", async () => {
      const { person } = await personWith(5_000);
      expect(await loaded.credits.hold(person, 5_001, 9_000)).toBeNull();
      expect((await loaded.credits.hold(person, 5_000, 9_000))?.amount).toBe(
        5_000,
      );
    });

    test("leaves the balance, but not for the next one", async () => {
      const { person } = await personWith(5_000);
      await held(person, 3_000);
      expect(await loaded.credits.balanceOf(person)).toBe(5);
      expect(await loaded.credits.hold(person, 2_001, 9_000)).toBeNull();
      expect((await loaded.credits.hold(person, 1, 9_000))?.amount).toBe(2_000);
      expect(await loaded.credits.hold(person, 1, 9_000)).toBeNull();
    });

    test("does not touch what others have", async () => {
      const { person } = await personWith(5_000);
      const { person: other } = await personWith(5_000);
      await held(person, 5_000);
      expect(await available(other)).toBe(5_000);
    });

    test("what is released can be set aside again", async () => {
      const { person } = await personWith(5_000);
      const { id } = await held(person, 5_000);
      expect(await available(person)).toBe(0);
      await loaded.credits.release(id);
      expect(await available(person)).toBe(5_000);
      expect(await loaded.credits.balanceOf(person)).toBe(5);
    });

    test("what has expired can be set aside again", async () => {
      const { person } = await personWith(5_000);
      const { id } = await held(person, 5_000);
      const { creditHolds } = loaded.schema;
      await loaded.db
        .update(creditHolds)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(creditHolds.id, id));
      expect(await available(person)).toBe(5_000);
    });

    test("ten at once never come to more than the balance", async () => {
      const { person } = await personWith(5_000);
      const holds = await times(10, () =>
        loaded.credits.hold(person, 300, 700),
      );
      // Seven of 700 leave 100, which is less than the least.
      const amounts = holds.flatMap((hold) => (hold ? [hold.amount] : []));
      expect(amounts).toEqual(Array.from({ length: 7 }, () => 700));
    });
  });

  describe("spending", () => {
    test("ends the hold and lowers the balance by what was used", async () => {
      const { person } = await personWith(5_000);
      const { id } = await held(person, 3_000);
      await loaded.credits.spend(person, id, {
        job: "assistant",
        amount: 1_200,
        cost: 0.006,
      });
      expect(await loaded.credits.balanceOf(person)).toBe(3.8);
      expect(await available(person)).toBe(3_800);
    });

    test("leaves the person's other holds", async () => {
      const { person } = await personWith(5_000);
      const first = await held(person, 1_000);
      await held(person, 2_000);
      await loaded.credits.spend(person, first.id, {
        job: "assistant",
        amount: 500,
        cost: 0.0025,
      });
      // 5000 less 500 spent, less 2000 still set aside.
      expect(await available(person)).toBe(2_500);
    });

    test("one job on one day is one entry, added up", async () => {
      const { person } = await personWith(10_000);
      for (const [amount, cost] of [
        [1_000, 0.005],
        [250, 0.00125],
        [2_000, 0.01],
      ] as const) {
        const { id } = await held(person, 2_000);
        await loaded.credits.spend(person, id, {
          job: "assistant",
          amount,
          cost,
        });
      }
      const entries = await loaded.credits.listEntries(
        person,
        ["assistant"],
        10,
      );
      expect(entries).toHaveLength(1);
      expect(Math.abs(entries[0]?.credits ?? 0)).toBe(3.25);
      expect(entries[0]?.details.cost).toBeCloseTo(0.01625, 10);
      expect(entries[0]?.details.answers).toBe(3);
      expect(await loaded.credits.balanceOf(person)).toBe(6.75);
    });

    test("two jobs are two entries", async () => {
      const { person } = await personWith(10_000);
      for (const job of ["assistant", "completions"] as const) {
        const { id } = await held(person, 1_000);
        await loaded.credits.spend(person, id, {
          job,
          amount: job === "assistant" ? 900 : 100,
          cost: 0.001,
        });
      }
      const entries = await loaded.credits.listEntries(
        person,
        ["assistant", "completions"],
        10,
      );
      expect(
        entries
          .map(({ kind, credits }) => [kind, Math.abs(credits)] as const)
          .toSorted(([a], [b]) => a.localeCompare(b)),
      ).toEqual([
        ["assistant", 0.9],
        ["completions", 0.1],
      ]);
      expect(await loaded.credits.balanceOf(person)).toBe(9);
    });

    test("two people are two entries", async () => {
      for (const { person } of [
        await personWith(5_000),
        await personWith(5_000),
      ]) {
        const { id } = await held(person, 1_000);
        await loaded.credits.spend(person, id, {
          job: "assistant",
          amount: 1_000,
          cost: 0.005,
        });
        const [entry] = await loaded.credits.listEntries(
          person,
          ["assistant"],
          10,
        );
        expect(entry?.details.answers).toBe(1);
        expect(await loaded.credits.balanceOf(person)).toBe(4);
      }
    });

    test("ten at once all count", async () => {
      const { person } = await personWith(10_000);
      const holds: { id: string }[] = [];
      for (let at = 0; at < 10; at++) holds.push(await held(person, 500));
      await Promise.all(
        holds.map(({ id }) =>
          loaded.credits.spend(person, id, {
            job: "assistant",
            amount: 300,
            cost: 0.0015,
          }),
        ),
      );
      expect(await loaded.credits.balanceOf(person)).toBe(7);
      expect(await available(person)).toBe(7_000);
      const entries = await loaded.credits.listEntries(
        person,
        ["assistant"],
        10,
      );
      expect(entries).toHaveLength(1);
      expect(Math.abs(entries[0]?.credits ?? 0)).toBe(3);
      expect(entries[0]?.details.answers).toBe(10);
      expect(entries[0]?.details.cost).toBeCloseTo(0.015, 10);
    });
  });

  describe("taking back", () => {
    const back = (
      person: string,
      order: string,
      target: number,
      restore?: boolean,
    ) => loaded.credits.takeBack(paymentOf(person, order), target, restore);

    test("brings what was taken for the order to the target", async () => {
      const { person, order } = await personWith(5_000);
      expect(await back(person, order, 500)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(4.5);
      expect(await back(person, order, 1_000)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(4);
    });

    test("the same delivery again takes nothing", async () => {
      const { person, order } = await personWith(5_000);
      const refund = paymentOf(person, order);
      expect(await loaded.credits.takeBack(refund, 500)).toBe(true);
      expect(await loaded.credits.takeBack(refund, 500)).toBe(false);
      expect(await loaded.credits.balanceOf(person)).toBe(4.5);
    });

    test("a lower target does nothing", async () => {
      const { person, order } = await personWith(5_000);
      await back(person, order, 1_000);
      expect(await back(person, order, 500)).toBe(false);
      expect(await loaded.credits.balanceOf(person)).toBe(4);
    });

    test("a lower target gives the difference back when restoring", async () => {
      const { person, order } = await personWith(5_000);
      await back(person, order, 5_000);
      expect(await loaded.credits.balanceOf(person)).toBe(0);
      expect(await back(person, order, 500, true)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(4.5);
    });

    test("restoring to nothing gives everything back", async () => {
      const { person, order } = await personWith(5_000);
      await back(person, order, 5_000);
      expect(await back(person, order, 0, true)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(5);
    });

    test("a refund after a restored one counts from what is still taken", async () => {
      const { person, order } = await personWith(5_000);
      await back(person, order, 5_000);
      await back(person, order, 1_000, true);
      expect(await back(person, order, 2_500)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(2.5);
    });

    test("ten deliveries at once take the target once", async () => {
      const { person, order } = await personWith(5_000);
      const refund = paymentOf(person, order);
      const taken = await times(10, () =>
        loaded.credits.takeBack(refund, 1_000),
      );
      expect(taken.filter(Boolean)).toHaveLength(1);
      expect(await loaded.credits.balanceOf(person)).toBe(4);
    });

    test("a refund and a dispute at once take the target once", async () => {
      const { person, order } = await personWith(5_000);
      const taken = await times(10, () => back(person, order, 1_000));
      expect(taken.filter(Boolean)).toHaveLength(1);
      expect(await loaded.credits.balanceOf(person)).toBe(4);
    });

    test("credits already used leave less than nothing", async () => {
      const { person, order } = await personWith(5_000);
      const { id } = await held(person, 4_000);
      await loaded.credits.spend(person, id, {
        job: "assistant",
        amount: 4_000,
        cost: 0.02,
      });
      expect(await back(person, order, 5_000)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(-4);
      expect(await loaded.credits.hold(person, 1, 1_000)).toBeNull();
    });

    test("another order's refunds are not counted", async () => {
      const { person, order } = await personWith(5_000);
      const second = paymentOf(person);
      await loaded.credits.grant(second, 5_000);
      await back(person, order, 1_000);
      expect(await back(person, second.order, 1_000)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(8);
    });
  });

  describe("asking whether a payment is booked", () => {
    test("is true for the person it was booked for only", async () => {
      const { person, payment } = await personWith(5_000);
      const other = await newPerson();
      expect(await loaded.credits.isBooked(person, payment.ref)).toBe(true);
      expect(await loaded.credits.isBooked(other, payment.ref)).toBe(false);
    });

    test("is false for a reference nobody has used", async () => {
      const { person } = await personWith(5_000);
      expect(await loaded.credits.isBooked(person, randomUUID())).toBe(false);
    });
  });

  describe("listing entries", () => {
    /** Purchases of 1, 2, 3 and 4 credits, in that order. */
    async function withPurchases() {
      const person = await newPerson();
      for (const credits of [1, 2, 3, 4])
        await loaded.credits.grant(
          { ...paymentOf(person), details: { money: credits * 100 } },
          credits * 1_000,
        );
      return person;
    }

    test("puts the newest first, in credits", async () => {
      const person = await withPurchases();
      const entries = await loaded.credits.listEntries(
        person,
        ["purchase"],
        10,
      );
      expect(
        entries.map(({ kind, credits, details }) => ({
          kind,
          credits,
          money: details.money,
        })),
      ).toEqual([
        { kind: "purchase", credits: 4, money: 400 },
        { kind: "purchase", credits: 3, money: 300 },
        { kind: "purchase", credits: 2, money: 200 },
        { kind: "purchase", credits: 1, money: 100 },
      ]);
      const dates = entries.map(({ at }) => new Date(at).getTime());
      for (const date of dates)
        expect(Math.abs(Date.now() - date)).toBeLessThan(60_000);
      expect(dates).toEqual(dates.toSorted((a, b) => b - a));
    });

    test("keeps to the limit, from the newest", async () => {
      const person = await withPurchases();
      const entries = await loaded.credits.listEntries(person, ["purchase"], 2);
      expect(entries.map(({ credits }) => credits)).toEqual([4, 3]);
    });

    test("gives only the kinds asked for", async () => {
      const { person, order } = await personWith(5_000);
      await loaded.credits.takeBack(paymentOf(person, order), 1_000);
      const { id } = await held(person, 1_000);
      await loaded.credits.spend(person, id, {
        job: "completions",
        amount: 500,
        cost: 0.0025,
      });
      const kinds = async (
        ...asked: Parameters<typeof loaded.credits.listEntries>[1]
      ) =>
        (await loaded.credits.listEntries(person, asked, 10)).map(
          ({ kind }) => kind,
        );
      expect(await kinds("purchase")).toEqual(["purchase"]);
      expect(await kinds("refund")).toEqual(["refund"]);
      expect(await kinds("assistant")).toEqual([]);
      expect(await kinds("purchase", "refund")).toEqual(["refund", "purchase"]);
      expect(
        await kinds("purchase", "refund", "assistant", "completions"),
      ).toEqual(["completions", "refund", "purchase"]);
      expect(await kinds()).toEqual([]);
    });

    test("gives nobody else's", async () => {
      await withPurchases();
      const other = await newPerson();
      expect(await loaded.credits.listEntries(other, ["purchase"], 10)).toEqual(
        [],
      );
    });
  });

  describe("the customer at Stripe", () => {
    const newCustomer = () => `cus_${randomUUID()}`;

    test("is nobody at first", async () => {
      expect(await loaded.credits.customerOf(await newPerson())).toBeNull();
    });

    test("the first one is kept and later callers are told of it", async () => {
      const person = await newPerson();
      const first = newCustomer();
      expect(await loaded.credits.keepCustomer(person, first)).toBe(first);
      expect(await loaded.credits.keepCustomer(person, newCustomer())).toBe(
        first,
      );
      expect(await loaded.credits.customerOf(person)).toBe(first);
    });

    test("ten at once are all told of the same one", async () => {
      const person = await newPerson();
      const kept = await times(10, () =>
        loaded.credits.keepCustomer(person, newCustomer()),
      );
      expect(new Set(kept).size).toBe(1);
      expect(await loaded.credits.customerOf(person)).toBe(kept[0] ?? "");
    });

    test("keeping and forgetting one leaves the balance", async () => {
      const { person } = await personWith(5_000);
      const customer = newCustomer();
      expect(await loaded.credits.keepCustomer(person, customer)).toBe(
        customer,
      );
      expect(await loaded.credits.balanceOf(person)).toBe(5);
      await loaded.credits.forgetCustomer(customer);
      expect(await loaded.credits.balanceOf(person)).toBe(5);
    });

    test("credits can be granted after a customer was kept", async () => {
      const person = await newPerson();
      const customer = newCustomer();
      await loaded.credits.keepCustomer(person, customer);
      expect(await loaded.credits.balanceOf(person)).toBe(0);
      expect(await loaded.credits.grant(paymentOf(person), 5_000)).toBe(true);
      expect(await loaded.credits.balanceOf(person)).toBe(5);
      expect(await loaded.credits.customerOf(person)).toBe(customer);
    });

    test("a forgotten one makes room for another", async () => {
      const person = await newPerson();
      const [old, next] = [newCustomer(), newCustomer()];
      await loaded.credits.keepCustomer(person, old);
      await loaded.credits.forgetCustomer(old);
      expect(await loaded.credits.customerOf(person)).toBeNull();
      expect(await loaded.credits.keepCustomer(person, next)).toBe(next);
      expect(await loaded.credits.customerOf(person)).toBe(next);
    });

    test("forgetting one leaves everybody else's", async () => {
      const [person, other] = [await newPerson(), await newPerson()];
      const [mine, theirs] = [newCustomer(), newCustomer()];
      await loaded.credits.keepCustomer(person, mine);
      await loaded.credits.keepCustomer(other, theirs);
      await loaded.credits.forgetCustomer(mine);
      expect(await loaded.credits.customerOf(other)).toBe(theirs);
    });
  });

  test("a month of buying, using and refunding adds up", async () => {
    const { credits } = loaded;
    const { person, order } = await personWith(500_000);
    const second = paymentOf(person);
    await credits.grant(second, 1_000_000);

    const answer = await held(person, 20_000);
    await credits.spend(person, answer.id, {
      job: "assistant",
      amount: 12_345,
      cost: 0.061_725,
    });
    const completion = await held(person, 500);
    await credits.spend(person, completion.id, {
      job: "completions",
      amount: 55,
      cost: 0.000_275,
    });
    const stopped = await held(person, 20_000);
    await credits.release(stopped.id);

    // Half of the first order refunded, the second disputed and won.
    await credits.takeBack(paymentOf(person, order), 250_000);
    await credits.takeBack(paymentOf(person, second.order), 1_000_000);
    expect(await credits.balanceOf(person)).toBe(237.6);
    await credits.takeBack(paymentOf(person, second.order), 0, true);

    // 1,500,000 bought, 12,400 used and 250,000 taken back.
    expect(await credits.balanceOf(person)).toBe(1_237.6);
    expect(await available(person)).toBe(1_237_600);
  });
});
