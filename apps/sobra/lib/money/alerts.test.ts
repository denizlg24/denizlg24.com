import { describe, expect, test } from "bun:test";
import { type AlertInput, deriveAlerts } from "./alerts";

const november = { start: "2026-11-01", end: "2026-11-30" };

function input(overrides: Partial<AlertInput> = {}): AlertInput {
  return {
    today: "2026-11-15",
    currency: "EUR",
    period: november,
    budgets: [],
    bills: [],
    paid: [],
    banks: [],
    bankReady: false,
    requests: [],
    ...overrides,
  };
}

type BudgetInput = AlertInput["budgets"][number];

function budget(overrides: Partial<BudgetInput> = {}): BudgetInput {
  return {
    id: "food",
    name: "Food",
    availableMinor: 10_000,
    spentMinor: 1_000,
    forecastMinor: 1_000,
    ...overrides,
  };
}

const onBudget = (
  overrides: Partial<BudgetInput>,
  rest: Partial<AlertInput> = {},
) => deriveAlerts(input({ budgets: [budget(overrides)], ...rest }));

describe("budgets", () => {
  test("over the available money is severity 2", () => {
    const alerts = onBudget({ spentMinor: 10_001, forecastMinor: 10_001 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: "budget_over", severity: 2 });
  });

  test.each([8_000, 9_999, 10_000])(
    "is near at %i of 10000 when heading over",
    (spentMinor) => {
      const alerts = onBudget({ spentMinor, forecastMinor: 10_001 });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ kind: "budget_near", severity: 1 });
    },
  );

  test.each([8_000, 9_999, 10_000])(
    "says nothing at %i of 10000 when it will hold",
    (spentMinor) => {
      expect(onBudget({ spentMinor, forecastMinor: spentMinor })).toEqual([]);
      expect(onBudget({ spentMinor, forecastMinor: 10_000 })).toEqual([]);
    },
  );

  test("a rent budget filled by the rent says nothing all month", () => {
    for (const today of ["2026-11-01", "2026-11-15", "2026-11-30"]) {
      expect(
        onBudget(
          {
            name: "Rent",
            availableMinor: 85_000,
            spentMinor: 85_000,
            forecastMinor: 85_000,
          },
          { today },
        ),
      ).toEqual([]);
    }
  });

  test("over stays an alert whatever the forecast says", () => {
    expect(
      onBudget({ spentMinor: 10_001, forecastMinor: 10_000 }).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["budget_over"]);
  });

  test("says nothing just under 80%", () => {
    expect(onBudget({ spentMinor: 7_999, forecastMinor: 10_001 })).toEqual([]);
  });

  test("near and over share a key within the month", () => {
    const near = onBudget({ spentMinor: 9_000, forecastMinor: 12_000 });
    const over = onBudget({ spentMinor: 11_000 }, { today: "2026-11-20" });
    expect(near).toHaveLength(1);
    expect(over[0]?.key).toBe(near[0]?.key ?? "missing");
  });

  test("a new month gives a new key", () => {
    const next = onBudget(
      { spentMinor: 9_000, forecastMinor: 12_000 },
      {
        today: "2026-12-15",
        period: { start: "2026-12-01", end: "2026-12-31" },
      },
    );
    expect(next).toHaveLength(1);
    expect(next[0]?.key).not.toBe(
      onBudget({ spentMinor: 9_000, forecastMinor: 12_000 })[0]?.key,
    );
  });

  test("each budget has its own key", () => {
    const alerts = deriveAlerts(
      input({
        budgets: [
          budget({ spentMinor: 9_000, forecastMinor: 12_000 }),
          budget({
            id: "fun",
            name: "Fun",
            spentMinor: 9_000,
            forecastMinor: 12_000,
          }),
        ],
      }),
    );
    expect(new Set(alerts.map(({ key }) => key)).size).toBe(2);
  });

  test("warns when the forecast is more than 10% over", () => {
    const alerts = onBudget({ spentMinor: 5_000, forecastMinor: 11_001 });
    expect(alerts.map(({ kind }) => kind)).toEqual(["budget_forecast"]);
    expect(alerts[0]?.key).not.toBe(
      onBudget({ spentMinor: 9_000, forecastMinor: 12_000 })[0]?.key,
    );
    expect(onBudget({ spentMinor: 5_000, forecastMinor: 11_000 })).toEqual([]);
  });

  test("waits for a third of the month before trusting the forecast", () => {
    const over = { spentMinor: 5_000, forecastMinor: 20_000 };
    expect(onBudget(over, { today: "2026-11-09" })).toEqual([]);
    expect(onBudget(over, { today: "2026-11-11" })).toHaveLength(1);
  });

  test("a near budget does not get a forecast alert as well", () => {
    expect(
      onBudget({ spentMinor: 9_000, forecastMinor: 20_000 }).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["budget_near"]);
  });

  test("an untouched budget says nothing, even with nothing available", () => {
    expect(onBudget({ spentMinor: 0, forecastMinor: 0 })).toEqual([]);
    expect(
      onBudget({ availableMinor: 0, spentMinor: 0, forecastMinor: 0 }),
    ).toEqual([]);
  });
});

describe("bills due", () => {
  const due = (date: string) =>
    deriveAlerts(
      input({
        bills: [
          {
            recurringId: "rent",
            name: "Rent",
            date,
            amountMinor: 85_000,
            currency: "EUR",
          },
        ],
      }),
    );

  test.each([
    ["2026-11-15", /\btoday\b/i],
    ["2026-11-16", /\btomorrow\b/i],
    ["2026-11-17", /\bon\b.*\b17\b/i],
  ])("due on %s says when", (date, when) => {
    const alerts = due(date);
    expect(alerts.map(({ kind }) => kind)).toEqual(["bill_due"]);
    expect(alerts[0]?.body).toMatch(when);
  });

  test("a past bill or one three days away says nothing", () => {
    expect(due("2026-11-14")).toEqual([]);
    expect(due("2026-11-18")).toEqual([]);
  });
});

describe("bills that changed", () => {
  const changed = (amountMinor: number, date = "2026-11-14") =>
    deriveAlerts(
      input({
        paid: [
          {
            paymentId: "payment-1",
            recurringId: "power",
            name: "Power",
            date,
            amountMinor,
            usualMinor: 10_000,
            currency: "EUR",
          },
        ],
      }),
    ).map(({ kind }) => kind);

  test("10% dearer is an alert, less is not", () => {
    expect(changed(11_000)).toEqual(["bill_changed"]);
    expect(changed(10_999)).toEqual([]);
  });

  test("a cheaper bill says nothing", () => {
    expect(changed(5_000)).toEqual([]);
  });

  test("only the last 7 days count", () => {
    expect(changed(15_000, "2026-11-08")).toEqual(["bill_changed"]);
    expect(changed(15_000, "2026-11-07")).toEqual([]);
  });
});

describe("bank access", () => {
  const bank = (
    accessUntil: string | null,
    expired = false,
    today = "2026-11-15",
  ) =>
    deriveAlerts(
      input({
        today,
        banks: [{ id: "bank-1", bank: "Millennium", accessUntil, expired }],
      }),
    );

  test("warns from 7 days before it ends", () => {
    expect(bank("2026-11-22").map(({ kind }) => kind)).toEqual([
      "bank_expiring",
    ]);
    expect(bank("2026-11-23")).toEqual([]);
  });

  test("has expired once ended, or once the bank says so", () => {
    for (const alerts of [
      bank("2026-11-14"),
      bank("2026-12-30", true),
      bank(null, true),
    ]) {
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ kind: "bank_expired", severity: 2 });
    }
  });

  test("says nothing about access with no end", () => {
    expect(bank(null)).toEqual([]);
  });

  test("keeps its key from expiring to expired, and changes it on renewal", () => {
    const expiring = bank("2026-11-18");
    const expired = bank("2026-11-18", false, "2026-11-20");
    const renewed = bank("2027-05-17", false, "2027-05-15");
    expect(expiring).toHaveLength(1);
    expect(expired[0]?.key).toBe(expiring[0]?.key ?? "missing");
    expect(renewed).toHaveLength(1);
    expect(renewed[0]?.key).not.toBe(expiring[0]?.key);
  });
});

describe("bank ready", () => {
  test("tells a member who may connect a bank", () => {
    const alerts = deriveAlerts(input({ bankReady: true }));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      kind: "bank_ready",
      severity: 1,
      href: "/accounts",
    });
  });

  test("says nothing otherwise", () => {
    expect(deriveAlerts(input({ bankReady: false }))).toEqual([]);
  });
});

describe("bank requests", () => {
  type Ask = AlertInput["requests"][number];
  const ask = (overrides: Partial<Ask> = {}): Ask => ({
    subject: "practice-maria",
    name: "Maria",
    email: "maria@example.com",
    askedAt: "2026-11-15T09:00:00.000Z",
    ...overrides,
  });
  const keyOf = (request: Ask, rest: Partial<AlertInput> = {}) => {
    const [alert] = deriveAlerts(input({ requests: [request], ...rest }));
    expect(alert?.kind).toBe("bank_request");
    return alert?.key ?? "missing";
  };

  test("say who asked and which email to share with", () => {
    const alerts = deriveAlerts(input({ requests: [ask()] }));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      kind: "bank_request",
      severity: 1,
      title: "Maria wants to connect a bank",
      body: "Share Sobra with maria@example.com",
      href: "/settings",
    });
  });

  test("give one alert each, with its own key", () => {
    // The same name and moment, so only the person tells them apart.
    const alerts = deriveAlerts(
      input({ requests: [ask(), ask({ subject: "practice-maria-2" })] }),
    );
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map(({ key }) => key)).size).toBe(2);
  });

  test("a second ask by the same person has a new key", () => {
    expect(
      keyOf(
        ask({ email: "new@example.com", askedAt: "2026-11-15T09:00:01.000Z" }),
      ),
    ).not.toBe(keyOf(ask()));
  });

  test("the same ask keeps its key whatever else happens", () => {
    expect(
      keyOf(ask(), {
        today: "2026-12-02",
        period: { start: "2026-12-01", end: "2026-12-31" },
        currency: "DKK",
      }),
    ).toBe(keyOf(ask()));
    const other = ask({ subject: "practice-rui", name: "Rui" });
    for (const requests of [
      [ask(), other],
      [other, ask()],
    ]) {
      const alerts = deriveAlerts(input({ requests, bankReady: true }));
      expect(alerts.map(({ key }) => key)).toContain(keyOf(ask()));
    }
  });
});

test("a busy day gives one alert per situation, the same every time", () => {
  const busy = input({
    budgets: [
      budget({ spentMinor: 12_000, forecastMinor: 20_000 }),
      budget({
        id: "fun",
        name: "Fun",
        spentMinor: 5_000,
        forecastMinor: 12_000,
      }),
      budget({ id: "home", name: "Home" }),
    ],
    bills: [
      {
        recurringId: "rent",
        name: "Rent",
        date: "2026-11-16",
        amountMinor: 85_000,
        currency: "EUR",
      },
    ],
    paid: [
      {
        paymentId: "payment-1",
        recurringId: "power",
        name: "Power",
        date: "2026-11-14",
        amountMinor: 6_000,
        usualMinor: 5_000,
        currency: "EUR",
      },
    ],
    banks: [
      {
        id: "bank-1",
        bank: "Millennium",
        accessUntil: "2026-11-18",
        expired: false,
      },
    ],
    bankReady: true,
    requests: [
      {
        subject: "practice-maria",
        name: "Maria",
        email: "maria@example.com",
        askedAt: "2026-11-15T09:00:00.000Z",
      },
    ],
  });
  const before = structuredClone(busy);
  const alerts = deriveAlerts(busy);

  expect(alerts.map(({ kind }) => kind).sort()).toEqual([
    "bank_expiring",
    "bank_ready",
    "bank_request",
    "bill_changed",
    "bill_due",
    "budget_forecast",
    "budget_over",
  ]);
  expect(new Set(alerts.map(({ key }) => key)).size).toBe(7);
  expect(deriveAlerts(busy)).toEqual(alerts);
  expect(busy).toEqual(before);
});

test("a quiet day gives nothing", () => {
  expect(deriveAlerts(input())).toEqual([]);
});
