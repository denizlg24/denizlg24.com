import { describe, expect, test } from "bun:test";
import { shopKey } from "./identity";
import {
  type Incoming,
  type IngestPlan,
  planIngest,
  type Stored,
} from "./ingest";

const WINDOW = { from: "2026-12-01", to: "2026-12-31" };

function payment(overrides: Partial<Incoming> = {}): Incoming {
  return {
    providerId: "bank-1",
    state: "booked",
    date: "2026-12-10",
    amountMinor: -10_000,
    currency: "EUR",
    party: "Pingo Doce",
    detail: "COMPRA PINGO DOCE LISBOA",
    ...overrides,
  };
}

let nextId = 0;

/** The table after a plan is carried out. */
function apply(stored: readonly Stored[], plan: IngestPlan): Stored[] {
  const toStored = (id: string, row: IngestPlan["insert"][number]): Stored => ({
    id,
    providerId: row.providerId,
    contentKey: row.contentKey,
    state: row.state,
    date: row.date,
    amountMinor: row.amountMinor,
    currency: row.currency,
    shopKey: row.shopKey,
    detail: row.detail,
  });
  const updates = new Map(plan.update.map(({ id, row }) => [id, row]));
  return [
    ...stored
      .filter(({ id }) => !plan.gone.includes(id))
      .map((item) => {
        const row = updates.get(item.id);
        return row ? toStored(item.id, row) : item;
      }),
    ...plan.insert.map((row) => toStored(`row-${++nextId}`, row)),
  ];
}

function ledger(...incoming: Incoming[]): Stored[] {
  return apply([], planIngest({ incoming, stored: [], window: null }));
}

function counts(plan: IngestPlan) {
  return {
    insert: plan.insert.length,
    update: plan.update.length,
    gone: plan.gone.length,
  };
}

const NOTHING = { insert: 0, update: 0, gone: 0 };

describe("a fresh payment", () => {
  test("is inserted as the bank gave it", () => {
    const plan = planIngest({
      incoming: [payment()],
      stored: [],
      window: WINDOW,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
    expect(plan.insert[0]).toMatchObject(payment());
  });

  test("nothing from the bank and nothing stored changes nothing", () => {
    expect(
      counts(planIngest({ incoming: [], stored: [], window: WINDOW })),
    ).toEqual(NOTHING);
  });
});

describe("the same answer again", () => {
  test.each([
    ["booked", payment()],
    ["pending", payment({ state: "pending" })],
    ["without a bank id", payment({ providerId: null })],
    ["without a named party", payment({ party: null })],
  ])("changes nothing for a payment that is %s", (_, incoming) => {
    const stored = ledger(incoming);
    expect(
      counts(planIngest({ incoming: [incoming], stored, window: WINDOW })),
    ).toEqual(NOTHING);
  });

  test("recognises a payment whose bank id changed overnight", () => {
    for (const state of ["booked", "pending"] as const) {
      const stored = ledger(payment({ state }));
      const plan = planIngest({
        incoming: [payment({ state, providerId: "bank-2" })],
        stored,
        window: WINDOW,
      });
      expect(plan.insert).toEqual([]);
      expect(plan.gone).toEqual([]);
    }
  });
});

describe("identical purchases on one day", () => {
  test.each([
    ["with bank ids", ["a", "b", "c"]],
    ["without bank ids", [null, null, null]],
  ])("stay as many as the bank lists, %s", (_, ids) => {
    const [first, second, third] = ids.map((providerId) =>
      payment({ providerId: providerId ?? null }),
    );
    const two = [first, second].filter((item) => item !== undefined);
    const stored = ledger(...two);
    expect(stored).toHaveLength(2);
    expect(
      counts(planIngest({ incoming: two, stored, window: WINDOW })),
    ).toEqual(NOTHING);

    const three = [...two, third].filter((item) => item !== undefined);
    expect(
      counts(planIngest({ incoming: three, stored, window: WINDOW })),
    ).toEqual({
      insert: 1,
      update: 0,
      gone: 0,
    });
  });
});

describe("look-alikes where only one has a bank id", () => {
  const withId = payment({ providerId: "a" });
  const withoutId = payment({ providerId: null });

  test("change nothing when listed again the other way round", () => {
    const stored = ledger(withoutId, withId);
    expect(
      counts(
        planIngest({
          incoming: [withId, withoutId],
          stored,
          window: WINDOW,
        }),
      ),
    ).toEqual(NOTHING);
  });

  test("give the same changes in either order when one is new", () => {
    const stored = ledger(withoutId);
    const plan = (incoming: Incoming[]) =>
      counts(planIngest({ incoming, stored, window: WINDOW }));
    expect(plan([withId, withoutId])).toEqual(plan([withoutId, withId]));
  });
});

describe("a pending payment that books", () => {
  const stored = ledger(payment({ state: "pending", providerId: "pending-1" }));
  const booked = (overrides: Partial<Incoming> = {}) =>
    planIngest({
      incoming: [payment({ providerId: "booked-1", ...overrides })],
      stored,
      window: null,
    });

  test.each([
    ["the same day", {}],
    ["5 days later", { date: "2026-12-15" }],
    ["15% dearer", { amountMinor: -11_500 }],
    ["15% cheaper", { amountMinor: -8_500 }],
  ])("updates the pending row when booked %s", (_, overrides) => {
    const plan = booked(overrides);
    expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
    expect(plan.update[0]?.id).toBe(stored[0]?.id);
    expect(plan.update[0]?.row).toMatchObject({
      ...payment({ providerId: "booked-1", ...overrides }),
    });
  });

  test.each([
    ["6 days later", { date: "2026-12-16" }],
    ["more than 15% dearer", { amountMinor: -11_501 }],
    ["more than 15% cheaper", { amountMinor: -8_499 }],
    [
      "at another shop",
      { party: "Continente", detail: "COMPRA CONTINENTE PORTO" },
    ],
    ["in another currency", { currency: "DKK" }],
    ["as a refund", { amountMinor: 10_000 }],
  ])("inserts instead when it comes %s", (_, overrides) => {
    expect(counts(booked(overrides))).toEqual({
      insert: 1,
      update: 0,
      gone: 0,
    });
  });

  test("absorbs only one booked payment", () => {
    const plan = planIngest({
      incoming: [
        payment({ providerId: "booked-1", date: "2026-12-11" }),
        payment({ providerId: "booked-2", date: "2026-12-11" }),
      ],
      stored,
      window: null,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 1, gone: 0 });
  });

  test("updates in place when the bank keeps its id", () => {
    const plan = booked({ providerId: "pending-1" });
    expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
    expect(plan.update[0]?.row.state).toBe("booked");
  });
});

describe("one payment listed as held and as booked under one id", () => {
  const held = payment({ state: "pending", amountMinor: -8_500 });
  const booked = payment({ amountMinor: -9_200, date: "2026-12-12" });
  const bothWays = (left: Incoming, right: Incoming, stored: Stored[] = []) =>
    [
      [left, right],
      [right, left],
    ].map((incoming) => planIngest({ incoming, stored, window: WINDOW }));

  test("is one booked payment, whatever the order", () => {
    for (const plan of bothWays(held, booked)) {
      expect(plan.insert).toHaveLength(1);
      expect(plan.insert[0]).toMatchObject(booked);
      expect(plan.update).toEqual([]);
    }
  });

  test("books the held row that is already stored", () => {
    const stored = ledger(held);
    for (const plan of bothWays(held, booked, stored)) {
      expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
      expect(plan.update[0]?.id).toBe(stored[0]?.id);
      expect(plan.update[0]?.row).toMatchObject(booked);
    }
  });

  test("changes nothing when it is already booked", () => {
    for (const plan of bothWays(held, booked, ledger(booked))) {
      expect(counts(plan)).toEqual(NOTHING);
    }
  });

  test("is one at 14 days apart and two at 15", () => {
    for (const [date, expected] of [
      ["2026-12-24", 1],
      ["2026-12-25", 2],
    ] as const) {
      for (const plan of bothWays(held, { ...booked, date })) {
        expect(plan.insert).toHaveLength(expected);
      }
    }
  });

  test.each([
    ["currency", { currency: "DKK" }],
    ["direction", { amountMinor: 9_200 }],
  ])("is two when the %s differs", (_, overrides) => {
    for (const plan of bothWays(held, { ...booked, ...overrides })) {
      expect(plan.insert).toHaveLength(2);
    }
  });
});

describe("a held payment that books under another name", () => {
  const held = payment({
    state: "pending",
    party: "SumUp Lisboa",
    detail: "SUMUP LISBOA",
  });
  const booked = payment({
    party: "Mercearia Aurora",
    detail: "MERCEARIA AURORA",
  });
  const stored = ledger(held);
  const plan = planIngest({ incoming: [booked], stored, window: WINDOW });

  test("takes the new name's shop key", () => {
    expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
    expect(plan.update[0]?.id).toBe(stored[0]?.id);
    expect(plan.update[0]?.row.shopKey).toBe(shopKey("Mercearia Aurora"));
  });

  test("is still the same payment when its id changes later", () => {
    const after = apply(stored, plan);
    const incoming = [{ ...booked, providerId: "bank-2" }];
    const later = planIngest({ incoming, stored: after, window: WINDOW });
    expect(later.insert).toEqual([]);
    expect(later.gone).toEqual([]);
    for (const { id, row } of later.update) {
      expect(id).toBe(stored[0]?.id ?? "missing");
      expect(row).toMatchObject({ ...booked, providerId: "bank-2" });
    }
  });
});

describe("a payment stored under an older name", () => {
  const PAYPAL = "COMPRA ESTRANG 2395 PAYPAL SPOTIFY P48FDB6A5";
  const bought = payment({ providerId: null, party: null, detail: PAYPAL });
  /** As it was kept when names were worked out less well. */
  const older = (...incoming: Incoming[]) =>
    ledger(...incoming).map((item, index) => ({
      ...item,
      shopKey: "estrang paypal spotify fdb",
      contentKey: `older-${index}`,
    }));

  test.each([
    ["without a bank id", bought],
    ["now with a bank id", { ...bought, providerId: "bank-1" }],
    ["while held", { ...bought, state: "pending" as const }],
  ])("takes the new one and is not added again, %s", (_, incoming) => {
    const stored = older({ ...incoming, providerId: null });
    const plan = planIngest({ incoming: [incoming], stored, window: WINDOW });
    expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
    expect(plan.update[0]?.id).toBe(stored[0]?.id);
    expect(plan.update[0]?.row.shopKey).toBe(shopKey(PAYPAL));
    expect(
      counts(
        planIngest({
          incoming: [incoming],
          stored: apply(stored, plan),
          window: WINDOW,
        }),
      ),
    ).toEqual(NOTHING);
  });

  test.each([
    [2, 2, { insert: 0, update: 2, gone: 0 }],
    [2, 3, { insert: 1, update: 2, gone: 0 }],
    [1, 2, { insert: 1, update: 1, gone: 0 }],
  ])(
    "keeps identical ones apart: %i stored, %i listed",
    (kept, listed, expected) => {
      const stored = older(...Array.from({ length: kept }, () => bought));
      const incoming = Array.from({ length: listed }, () => bought);
      const plan = planIngest({ incoming, stored, window: WINDOW });
      expect(counts(plan)).toEqual(expected);
      const after = apply(stored, plan);
      expect(after).toHaveLength(listed);
      expect(new Set(after.map(({ contentKey }) => contentKey)).size).toBe(
        listed,
      );
      expect(
        counts(planIngest({ incoming, stored: after, window: WINDOW })),
      ).toEqual(NOTHING);
    },
  );

  test.each([
    ["date", { date: "2026-12-11" }],
    ["amount", { amountMinor: -10_001 }],
    ["currency", { currency: "DKK" }],
    ["text", { detail: "COMPRA ESTRANG 2395 PAYPAL SPOTIFY P4A4E27DD" }],
  ])("is another payment when the %s differs", (_, overrides) => {
    const plan = planIngest({
      incoming: [{ ...bought, ...overrides }],
      stored: older(bought),
      window: WINDOW,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
  });
});

describe("two shops with the same words from the bank", () => {
  const by = (party: string, overrides: Partial<Incoming> = {}) =>
    payment({ providerId: null, party, detail: "Card payment", ...overrides });
  const held = by("Netflix", { state: "pending" });

  test.each(["pending", "booked"] as const)(
    "are two payments when the second is %s",
    (state) => {
      const stored = ledger(held);
      expect(stored[0]?.shopKey).toBe("netflix");
      const spotify = by("Spotify", { state });
      const alone = planIngest({ incoming: [spotify], stored, window: null });
      expect(counts(alone)).toEqual({ insert: 1, update: 0, gone: 0 });
      expect(alone.insert[0]?.party).toBe("Spotify");
      for (const incoming of [
        [held, spotify],
        [spotify, held],
      ]) {
        const plan = planIngest({ incoming, stored, window: WINDOW });
        expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
        expect(plan.insert[0]?.party).toBe("Spotify");
      }
    },
  );

  test("are two payments when both are booked", () => {
    const plan = planIngest({
      incoming: [by("Spotify")],
      stored: ledger(by("Netflix")),
      window: WINDOW,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
  });
});

test.each([
  ["estrang hostinger", "COMPRA ESTRANG 0136 hostinger.com", "hostinger"],
  [
    "estrang paypal microsoft ireland",
    "COMPRA ESTRANG 2395 PAYPAL MICROSOFT IRELAND DUBLIN",
    "paypal microsoft ireland dublin",
  ],
])(
  "a payment stored as %p is read again, not added again",
  (old, detail, next) => {
    const incoming = [payment({ providerId: null, party: null, detail })];
    const stored = ledger(...incoming).map((item) => ({
      ...item,
      shopKey: old,
      contentKey: "older",
    }));
    const plan = planIngest({ incoming, stored, window: WINDOW });
    expect(counts(plan)).toEqual({ insert: 0, update: 1, gone: 0 });
    expect(plan.update[0]?.row.shopKey).toBe(next);
  },
);

describe("a refund", () => {
  test("never matches a booked purchase of the same amount", () => {
    const plan = planIngest({
      incoming: [payment({ providerId: "refund", amountMinor: 10_000 })],
      stored: ledger(payment()),
      window: null,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
  });
});

describe("a bank id used again", () => {
  test("is a new payment when the amount differs from the booked row", () => {
    const plan = planIngest({
      incoming: [payment({ amountMinor: -4_200 })],
      stored: ledger(payment()),
      window: null,
    });
    expect(counts(plan)).toEqual({ insert: 1, update: 0, gone: 0 });
  });

  test("is a new payment 15 days later and the same one 14 days later", () => {
    const stored = ledger(payment());
    const on = (date: string) =>
      planIngest({ incoming: [payment({ date })], stored, window: null });
    expect(counts(on("2026-12-25"))).toEqual({ insert: 1, update: 0, gone: 0 });
    expect(on("2026-12-24").insert).toEqual([]);
  });
});

test("a booked payment never turns back to pending", () => {
  const stored = ledger(payment());
  for (const providerId of ["bank-1", "bank-2"]) {
    const plan = planIngest({
      incoming: [payment({ state: "pending", providerId })],
      stored,
      window: WINDOW,
    });
    expect(plan.insert).toEqual([]);
    expect(plan.update.filter(({ row }) => row.state === "pending")).toEqual(
      [],
    );
  }
});

describe("gone", () => {
  const goneFor = (
    stored: Stored[],
    window: { from: string; to: string } | null,
  ) => planIngest({ incoming: [], stored, window }).gone;

  test("lists a pending payment the bank dropped", () => {
    const stored = ledger(payment({ state: "pending" }));
    expect(goneFor(stored, WINDOW)).toEqual(stored.map(({ id }) => id));
  });

  test("includes the first and last day of the window, not the days around it", () => {
    const at = (date: string) =>
      goneFor(ledger(payment({ state: "pending", date })), WINDOW).length;
    expect(at("2026-12-01")).toBe(1);
    expect(at("2026-12-31")).toBe(1);
    expect(at("2026-11-30")).toBe(0);
    expect(at("2027-01-01")).toBe(0);
  });

  test("never lists a booked payment", () => {
    expect(goneFor(ledger(payment()), WINDOW)).toEqual([]);
  });

  test("is empty without a window", () => {
    expect(goneFor(ledger(payment({ state: "pending" })), null)).toEqual([]);
  });

  test("leaves out a pending payment that just booked", () => {
    const plan = planIngest({
      incoming: [payment({ providerId: "booked-1", date: "2026-12-12" })],
      stored: ledger(payment({ state: "pending" })),
      window: WINDOW,
    });
    expect(plan.gone).toEqual([]);
  });
});

test("a night at the bank: one books dearer, one changes id, one vanishes, one is new", () => {
  const dinner = payment({
    providerId: "p-dinner",
    state: "pending",
    party: "Restaurante Sol",
    detail: "RESTAURANTE SOL",
    amountMinor: -4_000,
  });
  const hold = payment({
    providerId: "p-hold",
    state: "pending",
    party: "Galp",
    detail: "GALP ENERGIA",
    amountMinor: -12_500,
  });
  const groceries = payment({ providerId: "g-1" });
  const stored = ledger(dinner, hold, groceries);
  const idOf = (amountMinor: number) =>
    stored.find((item) => item.amountMinor === amountMinor)?.id;

  const incoming = [
    { ...groceries, providerId: "g-2" },
    payment({
      providerId: "b-dinner",
      party: "Restaurante Sol",
      detail: "RESTAURANTE SOL",
      amountMinor: -4_400,
      date: "2026-12-12",
    }),
    payment({
      providerId: "n-1",
      party: "Netflix",
      detail: "NETFLIX",
      amountMinor: -1_299,
    }),
  ];
  const plan = planIngest({ incoming, stored, window: WINDOW });

  expect(plan.insert.map(({ party }) => party)).toEqual(["Netflix"]);
  expect(plan.update.find(({ id }) => id === idOf(-4_000))?.row).toMatchObject({
    amountMinor: -4_400,
    state: "booked",
  });
  expect(plan.gone).toEqual([idOf(-12_500) ?? "missing"]);
  expect(
    counts(
      planIngest({ incoming, stored: apply(stored, plan), window: WINDOW }),
    ),
  ).toEqual(NOTHING);
});

describe("over many random answers", () => {
  let state = 99;
  const pick = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  let serial = 0;
  // Few shops, days and amounts, so that look-alikes are common.
  const randomPayment = (): Incoming => {
    const shop = ["Pingo Doce", "Netflix", "Galp"][pick(3)] ?? "Galp";
    return {
      providerId: pick(4) === 0 ? null : `id-${++serial}`,
      state: pick(3) === 0 ? "pending" : "booked",
      date: `2026-12-${10 + pick(5)}`,
      amountMinor: [-1_000, -1_100, -2_500, 1_000][pick(4)] ?? -1_000,
      currency: pick(6) === 0 ? "DKK" : "EUR",
      party: pick(4) === 0 ? null : shop,
      detail: shop.toUpperCase(),
    };
  };
  const shuffled = <T>(items: readonly T[]): T[] =>
    items
      .map((item) => ({ item, at: pick(1_000_000) }))
      .sort((left, right) => left.at - right.at)
      .map(({ item }) => item);

  test("a repeat changes nothing, whatever its order", () => {
    for (let round = 0; round < 300; round++) {
      const answer = Array.from({ length: 1 + pick(10) }, randomPayment);
      const stored = ledger(...answer);
      const hint = JSON.stringify(answer);
      expect(stored.length, hint).toBe(answer.length);
      expect(
        counts(
          planIngest({ incoming: shuffled(answer), stored, window: WINDOW }),
        ),
        hint,
      ).toEqual(NOTHING);
    }
  });

  test("new bank ids add nothing", () => {
    for (let round = 0; round < 300; round++) {
      const answer = Array.from({ length: 1 + pick(10) }, randomPayment);
      const stored = ledger(...answer);
      const hint = JSON.stringify(answer);
      const renamed = answer.map((item) => ({
        ...item,
        providerId: `id-${++serial}`,
      }));
      const plan = planIngest({ incoming: renamed, stored, window: WINDOW });
      expect(plan.insert.length, hint).toBe(0);
      expect(plan.gone.length, hint).toBe(0);
    }
  });

  test("order never matters, keys stay unique, and a second pass settles", () => {
    for (let round = 0; round < 300; round++) {
      const first = Array.from({ length: 1 + pick(8) }, randomPayment);
      const stored = ledger(...first);
      const second = first
        .filter(() => pick(4) !== 0)
        .map(
          (item): Incoming =>
            item.state === "pending" && pick(2) === 0
              ? { ...item, state: "booked", providerId: `id-${++serial}` }
              : item,
        )
        .concat(Array.from({ length: pick(4) }, randomPayment));
      const hint = JSON.stringify({ first, second });

      const plan = planIngest({ incoming: second, stored, window: WINDOW });
      expect(
        counts(
          planIngest({ incoming: shuffled(second), stored, window: WINDOW }),
        ),
        hint,
      ).toEqual(counts(plan));

      const keys = [...stored, ...plan.insert].map(
        ({ contentKey }) => contentKey,
      );
      expect(new Set(keys).size, hint).toBe(keys.length);

      const touched = [...plan.update.map(({ id }) => id), ...plan.gone];
      expect(new Set(touched).size, hint).toBe(touched.length);

      const after = apply(stored, plan);
      expect(
        counts(planIngest({ incoming: second, stored: after, window: WINDOW })),
        hint,
      ).toEqual(NOTHING);
    }
  });
});
