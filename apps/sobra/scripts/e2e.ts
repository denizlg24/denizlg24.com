/**
 * Drives a running Sobra and its practice bank over HTTP, as people nobody
 * else uses. `bun scripts/e2e.ts`; SOBRA_URL and PRACTICE_BANK_URL override.
 */
import {
  type SobraPayment,
  sobraBankAccess,
  sobraBankAccessRequest,
  sobraBudgetDetail,
  sobraBudgetSuggestion,
  sobraFamily,
  sobraMe,
  sobraPayment,
  sobraRecurringList,
  sobraShopBriefs,
} from "@repo/schemas/sobra";
import { z } from "zod";
import {
  APP,
  callback,
  comeBack,
  created,
  day,
  daysAgo,
  eventually,
  ids,
  isSilent,
  Person,
  RUN,
  request,
  results,
  Section,
  spentOf,
  sum,
} from "./e2e/harness";

const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const isRefused = (status: number) => status === 400 || status === 404;
const named = (payments: readonly SobraPayment[], text: string) =>
  payments.filter((item) =>
    `${item.shop} ${item.detail}`.toLowerCase().includes(text.toLowerCase()),
  );

async function access(t: Section) {
  const reads = [
    "me",
    "accounts",
    "alerts",
    "bank-access",
    "bank-access/requests",
    "banks",
    "budgets",
    "budgets/suggestions",
    "categories",
    "family",
    "shops",
    "overview",
    "payments",
    "recurring",
  ];
  for (const [label, headers] of [
    ["no token", {}],
    ["a garbage token", { authorization: "Bearer not.a.token" }],
  ] as const) {
    const statuses = await Promise.all(
      reads.map(async (path) => {
        const { status } = await request("GET", `/api/v1/${path}`, { headers });
        return `${path} ${status}`;
      }),
    );
    t.same(
      `${label} is refused everywhere`,
      statuses,
      reads.map((path) => `${path} 401`),
    );
    const write = await request("POST", "/api/v1/categories", {
      headers,
      body: { name: "x" },
    });
    t.same(`${label} cannot write`, write.status, 401);
  }

  const person = await Person.signIn("access");
  t.same(
    "a new person needs a name first",
    (await person.call("GET", "me")).status,
    409,
  );
  await person.post(sobraMe, "me", { name: person.name, timezone: "UTC" });
  t.same(
    "and is let in once named",
    (await person.call("GET", "overview")).status,
    200,
  );

  const patches: Record<string, unknown> = {
    payments: { note: "x" },
    budgets: { name: "x" },
    categories: { name: "x" },
    accounts: { name: "x" },
    recurring: { name: "x" },
  };
  for (const id of [UNKNOWN, "not-an-id"]) {
    const kind = id === UNKNOWN ? "an unknown" : "a malformed";
    const tries: [string, string, unknown?][] = [
      ["GET", `payments/${id}`],
      ["GET", `budgets/${id}`],
      ...Object.entries(patches).map(
        ([path, body]): [string, string, unknown] => [
          "PATCH",
          `${path}/${id}`,
          body,
        ],
      ),
      ["DELETE", `payments/${id}`],
      ["DELETE", `budgets/${id}`],
      ["DELETE", `accounts/${id}`],
      ["DELETE", `recurring/${id}`],
      ["DELETE", `connections/${id}?forget=1`],
      ["DELETE", `categories/${id}`, { moveTo: null }],
    ];
    const wrong: string[] = [];
    for (const [method, path, body] of tries) {
      const { status } = await person.call(method, path, body);
      if (status !== 404) wrong.push(`${method} ${path} → ${status}`);
    }
    t.check(`${kind} id is not found`, wrong.length === 0, wrong);
  }

  const groceries = (await person.category("Groceries")).id;
  const bad: [string, string, string, unknown?][] = [
    ["a body that is not JSON", "POST", "categories", "{nope"],
    ["a blank name", "POST", "categories", { name: "  " }],
    [
      "a payment of nothing",
      "POST",
      "payments",
      { date: day(), shop: "x", amountMinor: 0 },
    ],
    [
      "a fraction of a cent",
      "POST",
      "payments",
      { date: day(), shop: "x", amountMinor: -1.5 },
    ],
    [
      "a payment without a date",
      "POST",
      "payments",
      { shop: "x", amountMinor: -1 },
    ],
    [
      "a day that does not exist",
      "POST",
      "payments",
      { date: "2026-02-30", shop: "x", amountMinor: -1 },
    ],
    [
      "a month that does not exist",
      "POST",
      "payments",
      { date: "2026-13-01", shop: "x", amountMinor: -1 },
    ],
    [
      "a budget without categories",
      "POST",
      "budgets",
      { name: "x", limitMinor: 1, rollover: "none", categoryIds: [] },
    ],
    [
      "a budget of nothing",
      "POST",
      "budgets",
      { name: "x", limitMinor: 0, rollover: "none", categoryIds: [groceries] },
    ],
    [
      "an unknown rhythm",
      "POST",
      "recurring",
      {
        name: "x",
        direction: "out",
        amountMinor: 1,
        cadence: "daily",
        anchorDate: day(),
      },
    ],
    [
      "a bill on a day that does not exist",
      "POST",
      "recurring",
      {
        name: "x",
        direction: "out",
        amountMinor: 1,
        cadence: "monthly",
        anchorDate: "2026-02-30",
      },
    ],
    [
      "a range from a day that does not exist",
      "GET",
      "payments?from=2026-02-30&to=2026-03-01",
    ],
    ["an unknown period", "GET", "payments?period=decade"],
    ["a page of nothing", "GET", "payments?limit=0"],
    ["a backwards offset", "GET", "payments?offset=-1"],
    ["an unknown timezone", "PATCH", "me", { timezone: "Mars/Olympus" }],
    [
      "a start on the 29th",
      "PATCH",
      "me",
      { monthStart: { kind: "day", day: 29 } },
    ],
  ];
  for (const [label, method, path, body] of bad) {
    const answer = await person.call(method, path, body);
    t.check(
      `${label} is bad input`,
      answer.status === 400,
      `${answer.status} ${answer.text.slice(0, 200)}`,
    );
  }
  for (const [label, method, path, body] of [
    [
      "an enormous amount",
      "POST",
      "payments",
      { date: day(), shop: "x", amountMinor: -9_007_199_254_740_991 },
    ],
    ["a null byte in a search", "GET", "payments?q=a%00b", undefined],
    [
      "a null byte in a note",
      "POST",
      "payments",
      { date: day(), shop: "x", amountMinor: -1, note: "a\u0000b" },
    ],
  ] as const) {
    const answer = await person.call(method, path, body);
    t.check(
      `${label} does not break the server`,
      answer.status < 500,
      `${answer.status}`,
    );
  }
  t.same(
    "the person still works after all that",
    (await person.call("GET", "overview")).status,
    200,
  );

  const cookie = `sobra-practice=${person.token}`;
  const write = (name: string, origin?: string) =>
    request("POST", "/api/v1/categories", {
      headers: { cookie, ...(origin ? { origin } : {}) },
      body: { name },
    });
  const own = await write("From our page", new URL(APP).origin);
  t.same("a cookie write from the app's own page works", own.status, 200);
  for (const [label, origin] of [
    ["another site", "https://evil.example"],
    ["a look-alike site", `${new URL(APP).origin}.evil.example`],
    ["nowhere", undefined],
  ] as const) {
    const answer = await write(`From ${label}`, origin);
    t.check(
      `a cookie write from ${label} is refused`,
      answer.status === 401 || answer.status === 403,
      answer.status,
    );
  }
  t.same(
    "and only the app's own write happened",
    (await person.categories())
      .map(({ name }) => name)
      .filter((name) => name.startsWith("From ")),
    ["From our page"],
  );
}

async function isolation(t: Section) {
  const secret = `Zebra${RUN}`;
  const [owner, other] = await Promise.all([
    Person.arrive("owner"),
    Person.arrive("other"),
  ]);
  t.same(
    "the owner's bank connects",
    await owner.connect("Practice Nordic"),
    "connected",
  );
  const categoryId = await owner.addCategory(`${secret} category`);
  const wallet = await owner.addAccount(`${secret} wallet`);
  const payment = await owner.addPayment({
    shop: `${secret} shop`,
    amountMinor: -1_234,
    accountId: wallet.id,
    categoryId,
    note: `${secret} note`,
  });
  const budget = await owner.addBudget({
    name: `${secret} budget`,
    limitMinor: 50_000,
    categoryIds: [categoryId],
  });
  const { items } = await owner.post(sobraRecurringList, "recurring", {
    name: `${secret} bill`,
    direction: "out",
    amountMinor: 700,
    cadence: "monthly",
    anchorDate: day(),
  });
  const recurring = t.need(
    "recurring item",
    items.find((item) => item.name === `${secret} bill`),
  );
  await owner.settle(t, "for the owner");
  const connection = t.need(
    "connection",
    (await owner.accounts()).connections[0],
  );
  const nordic = t.need(
    "bank account",
    (await owner.accounts()).accounts.find((item) => item.connectionId),
  );

  const everything = async (person: Person) => {
    const reads = [
      "accounts",
      "alerts",
      "budgets",
      "categories",
      "overview",
      "shops",
      "recurring",
      "payments?period=all&flow=all&limit=200",
    ];
    return Promise.all(
      reads.map(async (path) => (await person.call("GET", path)).text),
    );
  };
  const before = await everything(owner);

  const attempts: [string, string, unknown?][] = [
    ["GET", `payments/${payment.id}`],
    ["PATCH", `payments/${payment.id}`, { note: "mine" }],
    ["PATCH", `payments/${payment.id}`, { categoryId: null, always: true }],
    ["DELETE", `payments/${payment.id}`],
    ["GET", `budgets/${budget.id}`],
    ["PATCH", `budgets/${budget.id}`, { limitMinor: 1 }],
    ["DELETE", `budgets/${budget.id}`],
    ["PATCH", `categories/${categoryId}`, { name: "mine" }],
    ["DELETE", `categories/${categoryId}`, { moveTo: null }],
    ["PATCH", `accounts/${wallet.id}`, { shared: true }],
    ["PATCH", `accounts/${nordic.id}`, { hidden: true }],
    ["DELETE", `accounts/${wallet.id}`],
    ["DELETE", `accounts/${nordic.id}`],
    ["DELETE", `connections/${connection.id}?forget=1`],
    ["PATCH", `recurring/${recurring.id}`, { status: "paused" }],
    ["DELETE", `recurring/${recurring.id}`],
  ];
  const own = await other.addPayment({ shop: "Own shop", amountMinor: -100 });
  const ownCategory = await other.addCategory("Own category");
  const ownBudget = await other.addBudget({
    name: "Own budget",
    limitMinor: 1_000,
    categoryIds: [ownCategory],
  });
  const base = { date: day(), shop: "Borrowed", amountMinor: -100 };
  const bill = {
    name: "Borrowed",
    direction: "out",
    amountMinor: 100,
    cadence: "monthly",
    anchorDate: day(),
  };
  const borrowed: [string, string, unknown?][] = [
    ["POST", "payments", { ...base, accountId: wallet.id }],
    ["POST", "payments", { ...base, categoryId }],
    ["PATCH", `payments/${own.id}`, { categoryId }],
    ["PATCH", `payments/${own.id}`, { categoryId, always: true }],
    [
      "POST",
      "budgets",
      {
        name: "Borrowed",
        limitMinor: 100,
        rollover: "none",
        categoryIds: [categoryId],
      },
    ],
    [
      "PATCH",
      `budgets/${ownBudget.id}`,
      { categoryIds: [ownCategory, categoryId] },
    ],
    ["POST", "recurring", { ...bill, categoryId }],
    ["POST", "recurring", { ...bill, accountId: wallet.id }],
    ["DELETE", `categories/${ownCategory}`, { moveTo: categoryId }],
  ];
  for (const [label, tries] of [
    ["another's things cannot be read, changed or deleted", attempts],
    ["another's category or account cannot be used", borrowed],
  ] as const) {
    const wrong: string[] = [];
    for (const [method, path, body] of tries) {
      const { status } = await other.call(method, path, body);
      if (!isRefused(status))
        wrong.push(`${method} ${path} ${JSON.stringify(body)} → ${status}`);
    }
    t.check(label, wrong.length === 0, wrong);
  }
  t.same("nothing of the owner's changed", await everything(owner), before);
  t.same(
    "nothing borrowed was stored",
    named(await other.all(), "Borrowed").length,
    0,
  );
  t.check(
    "nothing of the owner's shows up in the other's answers",
    !(await everything(other)).some((text) => text.includes(secret)),
  );
  for (const filter of [
    `budget=${budget.id}`,
    `category=${categoryId}`,
    `account=${wallet.id}`,
  ]) {
    const answer = await other.call(
      "GET",
      `payments?period=all&flow=all&${filter}`,
    );
    t.check(
      `filtering by another's ${filter.split("=")[0]} shows none of it`,
      isRefused(answer.status) ||
        (answer.status === 200 &&
          !answer.text.includes(secret) &&
          !answer.text.includes(payment.id)),
      `${answer.status} ${answer.text.slice(0, 200)}`,
    );
  }

  const seen = async () => {
    const answer = await other.call("GET", "family");
    const family = sobraFamily.parse(answer.json);
    return {
      extra: !Bun.deepEquals(family, answer.json),
      text: answer.text,
      owner: t.need(
        "owner in the family",
        family.people.find((item) => item.subject === owner.subject),
      ),
    };
  };
  const { total } = await owner.budgets();
  const first = await seen();
  t.same(
    "the family sees what is left and spent by default",
    first.owner.budget && [
      first.owner.budget.leftMinor,
      first.owner.budget.spentMinor,
    ],
    [total.leftMinor, total.spentMinor],
  );
  t.same("but no accounts by default", first.owner.accounts, []);
  t.check(
    "and never shops, budgets or categories",
    !first.text.includes(secret) && !first.extra,
    first.text,
  );
  await owner.call("PATCH", `accounts/${nordic.id}`, { shared: true });
  // The practice bank opens every account with 1200.00 before its payments.
  t.same("a shared account shows its balance", (await seen()).owner.accounts, [
    {
      name: nordic.name,
      balanceMinor: 120_000 - 18_950 - 8_900 - 34_900 + 200_000,
      currency: "DKK",
    },
  ]);
  await owner.call("PATCH", `accounts/${nordic.id}`, { shared: false });
  t.same("and stops when no longer shared", (await seen()).owner.accounts, []);
  await owner.patch(sobraMe, "me", { shareLeft: false });
  t.same(
    "what is left is hidden once it is not shared",
    (await seen()).owner.budget,
    null,
  );
}

async function links(t: Section) {
  const [person, thief] = await Promise.all([
    Person.arrive("links"),
    Person.arrive("thief"),
  ]);
  const [mine, theirs] = [await person.session(), await thief.session()];
  const banks = async (who: Person) =>
    (await who.accounts()).connections.map((item) => item.bank);

  t.same(
    "a bank with no accounts says so",
    await person.connect("Practice Empty"),
    "no_accounts",
  );
  const refused = await person.startLink("Practice Nordic");
  t.same(
    "saying no is a cancel",
    await comeBack(callback({ state: refused, error: "access_denied" }), mine),
    "cancelled",
  );
  const failing = await person.startLink("Practice Nordic");
  t.same(
    "a code the bank never gave fails",
    await comeBack(callback({ state: failing, code: "made-up" }), mine),
    "failed",
  );
  t.same(
    "so does a link nobody started",
    await comeBack(callback({ state: "made-up", code: "made-up" }), mine),
    "failed",
  );
  t.same(
    "and one with nothing in it",
    await comeBack(callback({}), mine),
    "failed",
  );
  t.same("none of these leave a bank behind", await banks(person), []);

  const link = await person.allow("Practice Nordic");
  t.same("allowing alone connects nothing", await banks(person), []);
  t.same("signed out it fails", await comeBack(link), "failed");
  t.same(
    "so it does with a garbage session",
    await comeBack(link, "sobra-practice=garbage"),
    "failed",
  );
  t.same("and for another member", await comeBack(link, theirs), "failed");
  const state = new URL(link).searchParams.get("state") ?? "";
  await comeBack(callback({ state, error: "access_denied" }), theirs);
  t.same("who gains nothing", await banks(thief), []);
  t.same("and has no payments of it", (await thief.all()).length, 0);
  t.same("nor does the owner yet", await banks(person), []);
  t.same("who still can finish", await comeBack(link, mine), "connected");
  t.same("and has the bank", await banks(person), ["Practice Nordic"]);
  t.same("a link works once", await comeBack(link, mine), "failed");
  t.same("nor for another afterwards", await comeBack(link, theirs), "failed");
  t.same("and the bank is there once", await banks(person), [
    "Practice Nordic",
  ]);
  t.same("and nowhere else", await banks(thief), []);

  const once = await person.allow("Practice Savings");
  const outcomes = await Promise.all([1, 2, 3].map(() => comeBack(once, mine)));
  t.same(
    "three visits at the same time connect once",
    [
      outcomes.filter((item) => item === "connected").length,
      (await banks(person)).sort(),
    ],
    [1, ["Practice Nordic", "Practice Savings"]],
  );
  const unused = new URL(await person.allow("Practice Bank")).searchParams;
  const gone = await person.call(
    "POST",
    "connections/finish",
    Object.fromEntries(unused),
  );
  t.check(
    "the phone's own way to finish is gone",
    gone.status === 404 || gone.status === 405,
    gone.status,
  );
  t.same("and connects nothing", (await banks(person)).sort(), [
    "Practice Nordic",
    "Practice Savings",
  ]);
}

/** Every answer the bank gives sums to the balance it reports. */
function matchesBalance(
  t: Section,
  when: string,
  accounts: Awaited<ReturnType<Person["accounts"]>>["accounts"],
  payments: readonly SobraPayment[],
) {
  for (const account of accounts.filter((item) => item.connectionId)) {
    t.same(
      `${account.name} adds up to the bank's balance ${when}`,
      120_000 +
        sum(
          payments
            .filter((item) => item.account.id === account.id)
            .map((item) => item.amountMinor),
        ),
      account.balanceMinor,
    );
  }
}

async function dedupe(t: Section) {
  const person = await Person.arrive("dedupe");
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const first = await person.settle(t, "after connecting");
  matchesBalance(
    t,
    "after connecting",
    (await person.accounts()).accounts,
    first,
  );
  const coffees = (payments: readonly SobraPayment[]) =>
    named(payments, "CAFE DA ESQUINA").filter(
      (item) => item.amountMinor === -590,
    ).length;
  t.same("two identical coffees are two", coffees(first), 2);

  t.same("a second sync adds nothing", (await person.sync()).added, 0);
  t.same(
    "and keeps the same payments",
    ids(await person.settle(t, "after a second sync")),
    ids(first),
  );

  const hotel = t.need("held hotel", named(first, "HOTEL BAIXA PORTO")[0]);
  t.same(
    "the hotel is held at 85.00",
    [hotel.amountMinor, hotel.pending],
    [-8_500, true],
  );
  const categoryId = await person.addCategory("Work trips");
  await person.patch(sobraPayment, `payments/${hotel.id}`, {
    categoryId,
    shop: "Night in Porto",
    note: "claim this",
  });

  await person.lever("change-references");
  t.same("changed references add nothing", (await person.sync()).added, 0);
  const renamed = await person.settle(t, "after references changed");
  t.same("and lose nothing", ids(renamed), ids(first));
  t.same("the coffees are still two", coffees(renamed), 2);

  await person.lever("book-holds");
  await person.sync();
  const booked = await person.settle(t, "after the hotel booked");
  const hotels = named(booked, "HOTEL BAIXA PORTO");
  t.same(
    "the hotel is one payment of 92.00, no longer held",
    hotels.map((item) => [item.amountMinor, item.pending]),
    [[-9_200, false]],
  );
  t.same(
    "and keeps the category and note given while held",
    hotels.map((item) => [item.category?.id, item.note, item.toCheck]),
    [[categoryId, "claim this", false]],
  );
  t.same(
    "and the name the person gave it",
    hotels.map((item) => item.shop),
    ["Night in Porto"],
  );
  t.same("nothing else came or went", booked.length, first.length);
  matchesBalance(
    t,
    "after the hotel booked",
    (await person.accounts()).accounts,
    booked,
  );

  await person.pay("current", -777, "COMPRA 4821 QUIOSQUE CENTRAL");
  await person.pay("current", -777, "COMPRA 4821 QUIOSQUE CENTRAL");
  await Promise.all(
    [1, 2, 3, 4].map(() => person.call("POST", "accounts/sync")),
  );
  await person.sync();
  const crowded = await person.settle(t, "after syncs at the same time");
  t.same(
    "syncs at the same time add each new payment once",
    named(crowded, "QUIOSQUE").length,
    2,
  );
  matchesBalance(
    t,
    "after syncs at the same time",
    (await person.accounts()).accounts,
    crowded,
  );
}

/** Days since the same day of the month, `back` months ago. */
function monthsAgo(back: number): number {
  const now = new Date(`${day()}T00:00:00Z`);
  const date = Math.min(now.getUTCDate(), 28);
  return daysAgo(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, date))
      .toISOString()
      .slice(0, 10),
  );
}

async function transfers(t: Section) {
  const person = await Person.arrive("transfers");
  await person.pay("current", -7_700, "TRF PARA AFORRO");
  await person.pay("savings2", 7_700, "TRF DE CONTA ORDENADO");
  for (const back of [0, 1, 2, 3]) {
    await person.pay("current", -4_100, "TRF MENSAL AFORRO", monthsAgo(back));
    await person.pay("savings2", 4_100, "TRF MENSAL RECEBIDA", monthsAgo(back));
  }
  const saved = async () =>
    (await person.recurring()).items.filter(
      (item) => item.amountMinor === 4_100,
    );

  t.same(
    "the first bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const alone = await person.settle(t, "with one bank");
  const pairs = alone.filter(
    (item) =>
      Math.abs(item.amountMinor) === 15_000 && item.detail.includes("TRF"),
  );
  t.check(
    "money moved between accounts of one bank is a transfer",
    pairs.length >= 12 && pairs.every((item) => item.transfer),
    pairs
      .filter((item) => !item.transfer)
      .map((item) => [item.date, item.amountMinor, item.detail]),
  );
  t.same(
    "a monthly payment with no other half is found as recurring",
    (await saved()).length,
    1,
  );

  t.same(
    "the second bank connects",
    await person.connect("Practice Savings"),
    "connected",
  );
  const both = await person.settle(t, "with both banks");
  const halves = both.filter(
    (item) =>
      [4_100, 7_700].includes(Math.abs(item.amountMinor)) &&
      item.detail.startsWith("TRF"),
  );
  t.same("both halves of all five transfers are there", halves.length, 10);
  t.check(
    "and marked once the second bank is in",
    halves.every((item) => item.transfer),
    halves
      .filter((item) => !item.transfer)
      .map((item) => [item.date, item.amountMinor, item.detail]),
  );
  t.same("the recurring item built on them is gone", await saved(), []);

  const income = (await person.category("Income")).id;
  const overview = await person.overview();
  t.same(
    "transfers are not spending",
    overview.spentMinor,
    spentOf(both, income, overview.period),
  );
  t.same(
    "nor income",
    overview.incomeMinor,
    sum(
      named(both, "ACME")
        .filter((item) => item.date >= overview.period.start)
        .map((item) => item.amountMinor),
    ),
  );
  for (const flow of ["spending", "in"]) {
    const listed = new Set(ids(await person.all({ period: "all", flow })));
    t.same(
      `no transfer is listed under ${flow}`,
      halves.filter((item) => listed.has(item.id)).length,
      0,
    );
  }
}

async function categories(t: Section) {
  const person = await Person.arrive("categories");
  const starting = (await person.categories()).map(({ name }) => name);
  await person.pay("current", -610, "COMPRA 4821 CAFE DA ESQUINA", 12);
  await person.pay("current", -620, "COMPRA 4821 CAFE DA ESQUINA", 45);
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const payments = await person.settle(t, "after connecting");
  const all = await person.categories();

  for (const shop of ["PINGO DOCE", "CONTINENTE", "LIDL"]) {
    const found = named(payments, shop);
    t.check(
      `${shop} is in Groceries`,
      found.length > 0 &&
        found.every((item) => item.category?.name === "Groceries"),
      [...new Set(found.map((item) => item.category?.name ?? "none"))],
    );
  }
  t.same(
    "every payment is placed, a transfer, or waiting to be checked",
    payments.filter(isSilent),
    [],
  );
  const vet = t.need("vet", named(payments, "VETERINARIA")[0]);
  t.check("the vet is placed or waits, never silent", !isSilent(vet), vet);
  const school = t.need("school", named(payments, "COLEGIO")[0]);
  const made = all.find((item) => item.id === school.category?.id);
  t.check(
    "the school gets a new category, marked as made by ai",
    made?.origin === "ai" && !starting.includes(made.name),
    made ?? school,
  );
  const salary = named(payments, "ACME");
  t.check(
    "salary is income",
    salary.length >= 6 &&
      salary.every(
        (item) =>
          all.find(({ id }) => id === item.category?.id)?.kind === "income",
      ),
    salary.map((item) => item.category?.name ?? "none"),
  );

  const refund = t.need(
    "refund",
    named(payments, "ZARA").find((item) => item.amountMinor === 2_495),
  );
  t.same(
    "a refund lands in the shop's category",
    refund.category?.name,
    "Shopping",
  );
  const zara = await person.payments({ period: "all", q: "zara", limit: 200 });
  t.check(
    "and is listed as spending",
    zara.payments.some((item) => item.id === refund.id),
  );
  t.same(
    "and lowers it",
    zara.totalMinor,
    -sum(named(payments, "ZARA").map((item) => item.amountMinor)),
  );

  const before = await person.overview();
  const friend = t.need("MB WAY payment", named(payments, "MB WAY")[0]);
  t.check(
    "a payment to a person waits to be checked",
    friend.toCheck && before.toCheck.some((item) => item.id === friend.id),
    friend,
  );
  const fun = (await person.category("Fun")).id;
  const health = (await person.category("Health")).id;
  const placed = await person.patch(sobraPayment, `payments/${friend.id}`, {
    categoryId: fun,
  });
  const after = await person.overview();
  t.same(
    "placing it takes it out",
    [placed.toCheck, placed.category?.id, after.toCheckCount],
    [false, fun, before.toCheckCount - 1],
  );
  t.check(
    "and off the list",
    !after.toCheck.some((item) => item.id === friend.id),
  );

  const coffees = named(payments, "CAFE DA ESQUINA");
  t.same("there are four coffees to place", coffees.length, 4);
  const byHand = t.need("coffee", coffees[0]);
  const always = t.need("coffee", coffees[1]);
  await person.patch(sobraPayment, `payments/${byHand.id}`, {
    categoryId: fun,
  });
  await person.patch(sobraPayment, `payments/${always.id}`, {
    categoryId: health,
    always: true,
  });
  await person.pay("current", -650, "COMPRA 4821 CAFE DA ESQUINA");
  await person.sync();
  const later = named(
    await person.settle(t, "after always"),
    "CAFE DA ESQUINA",
  );
  const placedIn = (test: (item: SobraPayment) => boolean) =>
    later.filter(test).map((item) => item.category?.name ?? "none");
  t.same(
    "always covers the shop's other payments",
    placedIn((item) => item.amountMinor !== -650 && item.id !== byHand.id),
    ["Health", "Health", "Health"],
  );
  t.same(
    "and the ones still to come",
    placedIn((item) => item.amountMinor === -650),
    ["Health"],
  );
  t.same(
    "but not one placed by hand",
    placedIn((item) => item.id === byHand.id),
    ["Fun"],
  );
}

/**
 * What a bill that differs every month should be expected at. Written from the
 * rule, not taken from the app. Oldest first; none may be over 35% from the
 * middle, which the practice electricity never is.
 */
function usualOf(amounts: readonly number[]): number {
  const recent = amounts.slice(-6);
  const changes = recent.filter((amount, index) => {
    const before = recent[index - 1];
    return before !== undefined && Math.abs(amount - before) > before * 0.05;
  });
  return changes.length > 1
    ? Math.round(sum(recent) / recent.length)
    : (recent.at(-1) ?? 0);
}

async function recurring(t: Section) {
  const person = await Person.arrive("recurring");
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const payments = await person.settle(t, "after connecting");
  const { items } = await person.recurring();
  const latest = (text: string) =>
    Math.abs(named(payments, text)[0]?.amountMinor ?? 0);

  const electricity = named(payments, "EDP")
    .toSorted((left, right) => left.date.localeCompare(right.date))
    .map((item) => -item.amountMinor);
  const [least, most] = [Math.min(...electricity), Math.max(...electricity)];
  const usual = usualOf(electricity);
  t.check(
    "there are six electricity bills or more, of 46.00 to 53.00",
    electricity.length >= 6 && least >= 4_600 && most <= 5_300,
    electricity,
  );
  console.log(
    `      recurring: electricity ${electricity.join(", ")}; ${usual} expected`,
  );

  for (const [what, name, direction, price, amount] of [
    ["the rent", "sol", "out", "latest", latest("RENDA CASA")],
    ["the phone", "vodafone", "out", "latest", latest("VODAFONE")],
    ["electricity", "edp", "out", "usual", usual],
    ["Netflix", "netflix", "out", "latest", latest("NETFLIX")],
    ["the gym", "fitness", "out", "latest", latest("FITNESS")],
    ["the salary", "acme", "in", "latest", latest("ACME")],
  ] as const) {
    const found = items.filter((item) =>
      item.name.toLowerCase().includes(name),
    );
    t.same(
      `${what} is found, monthly, at its ${price} price`,
      found.map((item) => [
        item.direction,
        item.cadence,
        item.amountMinor,
        item.found,
      ]),
      [[direction, "monthly", amount, true]],
    );
    t.check(
      `${what} is next due in the future`,
      found.every((item) => item.nextDate !== null && item.nextDate > day()),
      found.map((item) => item.nextDate),
    );
  }
  const expected = items
    .filter((item) => item.name.toLowerCase().includes("edp"))
    .map((item) => item.amountMinor);
  t.check(
    "electricity is expected between its smallest and largest bill",
    expected.length === 1 &&
      expected.every((amount) => amount >= least && amount <= most),
    expected,
  );
  const netflixAgo = daysAgo(
    t.need("Netflix", named(payments, "NETFLIX")[0]).date,
  );
  if (netflixAgo < 30)
    t.same("Netflix shows the price after its rise", latest("NETFLIX"), 1_599);
  t.same("nothing else is taken for a bill", items.length, 6);

  const { period } = await person.overview();
  const due = daysAgo(period.end) === 0 ? day() : day(-1);
  const added = await person.post(sobraRecurringList, "recurring", {
    name: "Piano lessons",
    direction: "out",
    amountMinor: 5_000,
    cadence: "monthly",
    anchorDate: due,
  });
  const piano = t.need(
    "added item",
    added.items.find((item) => item.name === "Piano lessons"),
  );
  t.same(
    "one added by hand shows",
    [piano.amountMinor, piano.status, piano.found],
    [5_000, "active", false],
  );
  const upcoming = async () => {
    const { upcoming: list, billsMinor } = await person.overview();
    return {
      listed: list.some((item) => item.recurringId === piano.id),
      billsMinor,
    };
  };
  const snapshot = await person.overview();
  t.same(
    "projection ends on the forecast",
    snapshot.line.find((row) => row.date === period.end)?.projectedMinor,
    period.end === period.today ? snapshot.spentMinor : snapshot.forecastMinor,
  );
  t.check(
    "calendar includes the due date",
    added.schedule.some((row) => row.id === piano.id && row.date === due),
  );
  const active = await upcoming();
  t.check("and is upcoming", active.listed);
  await person.patch(sobraRecurringList, `recurring/${piano.id}`, {
    status: "paused",
  });
  const paused = await upcoming();
  t.check("a paused one is not upcoming", !paused.listed);
  t.same(
    "nor counted in the bills to come",
    active.billsMinor - paused.billsMinor,
    5_000,
  );
  await person.patch(sobraRecurringList, `recurring/${piano.id}`, {
    status: "active",
  });
  t.same("and comes back when resumed", await upcoming(), active);

  const netflix = t.need(
    "Netflix item",
    items.find((item) => item.name.toLowerCase().includes("netflix")),
  );
  const has = async () =>
    (await person.recurring()).items.some((item) =>
      item.name.toLowerCase().includes("netflix"),
    );
  await person.patch(sobraRecurringList, `recurring/${netflix.id}`, {
    status: "dismissed",
  });
  t.check("a dismissed one is gone", !(await has()));
  await person.pay("current", -345, "COMPRA 4821 QUIOSQUE CENTRAL");
  await person.sync();
  await person.settle(t, "after dismissing");
  t.check("and stays gone after a sync", !(await has()));
}

async function editedBills(t: Section) {
  const person = await Person.arrive("edited bills");
  const music = "DD ESCOLA MUSICA LISBOA";
  await person.pay("current", -5_000, music, monthsAgo(1));
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  await person.settle(t, "after connecting");
  const amountOf = async (id: string) =>
    (await person.recurring()).items.find((item) => item.id === id)
      ?.amountMinor;

  const phone = t.need(
    "phone bill",
    (await person.recurring()).items.find((item) =>
      item.name.toLowerCase().includes("vodafone"),
    ),
  );
  await person.patch(sobraRecurringList, `recurring/${phone.id}`, {
    amountMinor: 3_700,
  });
  t.same(
    "an edited bill reads back as edited",
    await amountOf(phone.id),
    3_700,
  );
  const { items } = await person.post(sobraRecurringList, "recurring", {
    name: "Escola Musica Lisboa",
    direction: "out",
    amountMinor: 5_300,
    cadence: "monthly",
    anchorDate: day(-1),
  });
  const lessons = t.need(
    "lessons",
    items.find((item) => item.name === "Escola Musica Lisboa"),
  );
  t.same(
    "one added near the last price is as typed",
    lessons.amountMinor,
    5_300,
  );

  for (const round of [1, 2]) {
    await person.pay("current", -300 - round, "COMPRA 4821 QUIOSQUE CENTRAL");
    await person.sync();
    await person.settle(t, `after sync ${round}`);
    t.same(
      `both stay as typed after sync ${round}`,
      [await amountOf(phone.id), await amountOf(lessons.id)],
      [3_700, 5_300],
    );
  }

  await person.pay("current", -5_450, music, -1);
  await person.sync();
  await person.settle(t, "after a later payment");
  t.check(
    "a payment dated after the edit brings its price",
    await eventually(async () => (await amountOf(lessons.id)) === 5_450),
    await amountOf(lessons.id),
  );
  t.same("and leaves the other bill alone", await amountOf(phone.id), 3_700);
}

/** Overview, budgets and the payments themselves tell one story. */
async function agree(t: Section, person: Person, when: string) {
  const [
    { budgets, otherSpentMinor, total, period },
    overview,
    payments,
    income,
  ] = await Promise.all([
    person.budgets(),
    person.overview(),
    person.all(),
    person.category("Income"),
  ]);
  t.same(
    `what is left is what is available less what is spent ${when}`,
    [...budgets, total].map((item) => item.leftMinor),
    [...budgets, total].map((item) => item.availableMinor - item.spentMinor),
  );
  t.same(
    `unpaid bills reduce the remaining limit once ${when}`,
    [...budgets, total].map((row) => row.afterBillsMinor),
    [...budgets, total].map((row) => row.leftMinor - row.billsMinor),
  );
  t.same(
    `the overview reserves the same bills ${when}`,
    overview.plan.afterBillsMinor,
    total.afterBillsMinor,
  );
  for (const budget of budgets) {
    const listed = await person.payments({ budget: budget.id });
    const mine = payments.filter((item) => item.budget?.id === budget.id);
    t.same(
      `${budget.name} equals the sum of its payments ${when}`,
      [listed.totalMinor, spentOf(mine, income.id, period)],
      [budget.spentMinor, budget.spentMinor],
    );
  }
  const uncovered = await person.payments({ budget: "none" });
  t.same(
    `other spending equals the payments no budget covers ${when}`,
    uncovered.totalMinor,
    otherSpentMinor,
  );
  t.same(
    `the total is every budget plus other spending ${when}`,
    [total.spentMinor, spentOf(payments, income.id, period)],
    [
      sum(budgets.map((item) => item.spentMinor)) + otherSpentMinor,
      total.spentMinor,
    ],
  );
  t.same(
    `the overview agrees ${when}`,
    [
      overview.spentMinor,
      overview.leftMinor,
      overview.availableMinor,
      overview.otherSpentMinor,
      overview.budgets,
    ],
    [
      total.spentMinor,
      total.leftMinor,
      total.availableMinor,
      otherSpentMinor,
      budgets,
    ],
  );
  t.same(
    `the overview's line ends at what is spent ${when}`,
    overview.line.find((point) => point.date === period.today)?.spentMinor,
    total.spentMinor,
  );
  return { budgets, otherSpentMinor, total };
}

async function budgets(t: Section) {
  const person = await Person.arrive("budgets");
  await person.pay("current", -2_345, "COMPRA 4821 PINGO DOCE LISBOA");
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  await person.settle(t, "after connecting");
  const suggested = async () =>
    (
      await person.get(z.array(sobraBudgetSuggestion), "budgets/suggestions")
    ).flatMap((item) => item.categoryIds);
  const groceries = (await person.category("Groceries")).id;
  const home = (await person.category("Home")).id;
  t.check(
    "a budget is suggested for groceries",
    (await suggested()).includes(groceries),
  );

  const food = await person.addBudget({
    name: "Food",
    limitMinor: 60_000,
    categoryIds: [groceries],
  });
  await person.addBudget({
    name: "Rent",
    limitMinor: 65_000,
    categoryIds: [home],
  });
  const left = await suggested();
  t.check(
    "covered categories are no longer suggested",
    left.length > 0 && !left.includes(groceries) && !left.includes(home),
  );
  const twice = {
    name: "Twice",
    limitMinor: 100,
    rollover: "none",
    categoryIds: [groceries],
  };
  t.same(
    "a category in two budgets is refused",
    (await person.call("POST", "budgets", twice)).status,
    409,
  );
  t.same(
    "also when a budget is changed",
    (
      await person.call("PATCH", `budgets/${food.id}`, {
        categoryIds: [groceries, home],
      })
    ).status,
    409,
  );

  const start = await agree(t, person, "at first");
  const briefs = await person.get(sobraShopBriefs, "shops");
  t.same(
    "shop summaries belong to the signed-in member",
    briefs.subject,
    person.subject,
  );
  t.check(
    "grocery arrivals link to Food",
    briefs.shops.some((s) => s.href === `/budgets/${food.id}`),
  );
  const foodSpent = (state: typeof start) =>
    state.budgets.find((item) => item.id === food.id)?.spentMinor ?? 0;
  const detail = await person.get(sobraBudgetDetail, `budgets/${food.id}`);
  t.same(
    "a budget's page shows the same budget",
    detail.budget,
    start.budgets.find((item) => item.id === food.id),
  );
  t.same(
    "and shops that add up to it",
    sum(detail.shops.map((item) => item.spentMinor)),
    foodSpent(start),
  );

  const shopping = t.need(
    "today's shopping",
    named(await person.all(), "PINGO DOCE").find(
      (item) => item.amountMinor === -2_345,
    ),
  );
  await person.patch(sobraPayment, `payments/${shopping.id}`, {
    excluded: true,
  });
  const without = await agree(t, person, "with a payment left out");
  t.same(
    "a payment that is not spending leaves its budget",
    foodSpent(start) - foodSpent(without),
    2_345,
  );
  t.same(
    "and the total",
    start.total.spentMinor - without.total.spentMinor,
    2_345,
  );
  await person.patch(sobraPayment, `payments/${shopping.id}`, {
    excluded: false,
  });
  t.same(
    "and returns to both",
    (await agree(t, person, "with it back")).total.spentMinor,
    start.total.spentMinor,
  );

  const market = await person.addPayment({
    shop: "Mercado",
    amountMinor: -1_111,
    categoryId: groceries,
  });
  t.same(
    "one added by hand counts",
    foodSpent(await agree(t, person, "with one by hand")) - foodSpent(start),
    1_111,
  );
  t.same(
    "and can be deleted",
    (await person.call("DELETE", `payments/${market.id}`)).status,
    204,
  );
  t.same(
    "and then no longer counts",
    foodSpent(await agree(t, person, "after deleting it")),
    foodSpent(start),
  );

  await person.call("PATCH", `budgets/${food.id}`, { limitMinor: 70_000 });
  t.same(
    "raising a limit makes more available",
    (await agree(t, person, "with a higher limit")).total.availableMinor,
    135_000,
  );
  await person.call("DELETE", `budgets/${food.id}`);
  const removed = await agree(t, person, "without the budget");
  t.same(
    "a deleted budget's spending becomes other spending",
    removed.otherSpentMinor,
    start.otherSpentMinor + foodSpent(start),
  );
}

async function rollover(t: Section) {
  const person = await Person.arrive("rollover");
  // Moving the month's start to today puts yesterday in an earlier month.
  const date = Number(day().slice(8));
  const today = Math.min(28, date);
  const startOn = (start: number) =>
    person.patch(sobraMe, "me", { monthStart: { kind: "day", day: start } });
  await startOn(today === 1 ? 2 : 1);
  const hobby = await person.addCategory("Hobby");
  const books = await person.addCategory("Books");
  const earlier = day(date - today + 1);
  for (const [shop, amountMinor, when, categoryId] of [
    ["Loja", -3_000, earlier, hobby],
    ["Livraria", -2_500, earlier, books],
    ["Livraria", -400, day(), books],
  ] as const) {
    await person.addPayment({ shop, amountMinor, date: when, categoryId });
  }
  const { id } = await person.addBudget({
    name: "Hobby",
    limitMinor: 10_000,
    rollover: "surplus",
    categoryIds: [hobby],
  });
  await startOn(today);
  const state = async () => {
    const { budgets: list } = await person.budgets();
    const found = t.need(
      "budget",
      list.find((item) => item.id === id),
    );
    return [
      found.limitMinor,
      found.carryMinor,
      found.availableMinor,
      found.spentMinor,
    ];
  };
  const change = async (body: Record<string, unknown>) => {
    const { status } = await person.call("PATCH", `budgets/${id}`, body);
    if (status !== 200) throw new Error(`the change answered ${status}`);
    return state();
  };

  t.same(
    "last month's 70.00 is carried",
    await state(),
    [10_000, 7_000, 17_000, 0],
  );
  t.same(
    "raising the limit keeps the carry",
    await change({ limitMinor: 20_000 }),
    [20_000, 7_000, 27_000, 0],
  );
  t.same(
    "lowering it too",
    await change({ limitMinor: 5_000 }),
    [5_000, 7_000, 12_000, 0],
  );
  t.same(
    "another rollover that carries keeps it",
    await change({ rollover: "both" }),
    [5_000, 7_000, 12_000, 0],
  );
  t.same(
    "another category counts from now, not from before",
    await change({ categoryIds: [hobby, books] }),
    [5_000, 7_000, 12_000, 400],
  );
  t.same(
    "all at once as well",
    await change({
      limitMinor: 20_000,
      rollover: "surplus",
      categoryIds: [hobby],
    }),
    [20_000, 7_000, 27_000, 0],
  );
  t.same(
    "a new name changes nothing",
    await change({ name: "Pastimes" }),
    [20_000, 7_000, 27_000, 0],
  );
  t.same(
    "without rollover nothing is carried",
    await change({ rollover: "none" }),
    [20_000, 0, 20_000, 0],
  );
}

async function alerts(t: Section) {
  const person = await Person.arrive("alerts");
  await person.pay("current", -5_000, "COMPRA 4821 PINGO DOCE LISBOA");
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const first = await person.settle(t, "after connecting");
  const accounts = ids((await person.accounts()).accounts);
  const budgetAlerts = async () =>
    (await person.alerts()).filter((item) => item.kind.startsWith("budget_"));

  const home = (await person.category("Home")).id;
  await person.addBudget({
    name: "Rent",
    limitMinor: 65_000,
    categoryIds: [home],
  });
  await person.settle(t, "with a rent budget");
  t.same(
    "a rent budget filled by the rent is no warning",
    await budgetAlerts(),
    [],
  );

  const groceries = (await person.category("Groceries")).id;
  const food = await person.addBudget({
    name: "Food",
    limitMinor: 1_000,
    categoryIds: [groceries],
  });
  t.check(
    "going over raises an alert",
    await eventually(async () => (await budgetAlerts()).length > 0),
  );
  for (let again = 0; again < 3; again++) await person.sync();
  await person.pay("current", -4_000, "COMPRA 4821 PINGO DOCE LISBOA");
  await person.sync();
  const later = await person.settle(t, "after more syncs");
  t.same(
    "exactly one, however often it settles",
    (await budgetAlerts()).map((item) => [item.kind, item.resolved]),
    [["budget_over", false]],
  );
  await person.call("PATCH", `budgets/${food.id}`, { limitMinor: 10_000_000 });
  t.check(
    "it resolves once the limit covers what is spent",
    await eventually(async () =>
      (await budgetAlerts()).every((item) => item.resolved),
    ),
    await budgetAlerts(),
  );

  await person.lever("limit", { on: true });
  await person.pay("current", -888, "COMPRA 4821 QUIOSQUE CENTRAL");
  await person.call("POST", "accounts/sync");
  t.same(
    "a bank that says wait loses no payments",
    ids(await person.settle(t, "while limited")),
    ids(later),
  );
  const status = async () =>
    (await person.accounts()).connections.map((item) => item.status);
  t.check(
    "and has not expired",
    !(await status()).includes("expired"),
    await status(),
  );
  await person.lever("limit", { on: false });
  const arrived = await eventually(async () => {
    await person.call("POST", "accounts/sync");
    return named(await person.all(), "QUIOSQUE").length > 0;
  });
  t.check(
    "and works again when the limit ends",
    arrived,
    "the payment made meanwhile never arrived",
  );

  await person.lever("end-sessions");
  await person.call("POST", "accounts/sync");
  const bankAlerts = async () =>
    (await person.alerts()).filter(
      (item) => item.kind === "bank_expired" && !item.resolved,
    );
  t.check(
    "ended access raises one alert",
    await eventually(async () => (await bankAlerts()).length === 1),
    await person.alerts(),
  );
  t.same("and the bank reads expired", await status(), ["expired"]);
  t.same(
    "reconnecting works",
    await person.connect("Practice Bank"),
    "connected",
  );
  const renewed = await person.settle(t, "after reconnecting");
  t.same("and renews the same bank", await status(), ["active"]);
  const ended = async () =>
    (await person.alerts()).filter((item) => item.kind === "bank_expired");
  t.check(
    "and resolves the alert about it",
    await eventually(async () => (await bankAlerts()).length === 0),
    await ended(),
  );
  t.same(
    "with the same accounts",
    ids((await person.accounts()).accounts),
    accounts,
  );
  const expected = first.length + 2;
  t.same("and no payment twice", renewed.length, expected);
  matchesBalance(
    t,
    "after reconnecting",
    (await person.accounts()).accounts,
    renewed,
  );
}

async function filters(t: Section) {
  const person = await Person.arrive("filters");
  t.same(
    "the bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  const digits = "1234567890123456789012345";
  for (const shop of [
    "100% Vegan",
    "snake_case",
    "plain",
    "back\\slash",
    `Ref ${digits}`,
  ]) {
    await person.addPayment({ shop, amountMinor: -300 });
  }
  const groceries = (await person.category("Groceries")).id;
  await person.addBudget({
    name: "Food",
    limitMinor: 50_000,
    categoryIds: [groceries],
  });
  const all = await person.settle(t, "after connecting");
  const every = { period: "all", flow: "all" };
  const spending = { period: "all", flow: "spending" };
  const listed = await person.all(spending);
  const query = async (
    name: string,
    filter: Record<string, string | number>,
    expected: SobraPayment[],
  ) => t.same(name, ids(await person.all(filter)), ids(expected));

  await query(
    "text finds a shop",
    { ...every, q: "pingo" },
    named(all, "pingo"),
  );
  await query(
    "in any case",
    { ...every, q: "PiNgO dOcE" },
    named(all, "pingo doce"),
  );
  await query(
    "text finds nothing that is not there",
    { ...every, q: `none${RUN}` },
    [],
  );
  for (const q of ["%", "_", "\\"]) {
    await query(`${q} is only itself`, { ...every, q }, named(all, q));
  }
  for (const q of [digits, `${digits},90`, `-${digits}`]) {
    const answer = await person.call(
      "GET",
      `payments?${new URLSearchParams({ ...every, q })}`,
    );
    t.same(`searching ${q} answers`, answer.status, 200);
  }
  await query(
    "and finds it as text",
    { ...every, q: digits },
    named(all, digits),
  );
  const byAmount = all.filter(
    (item) =>
      Math.abs(item.amountMinor) === 590 ||
      /5[.,]90/.test(`${item.shop} ${item.detail}`),
  );
  t.check("there are payments of 5.90 to find", byAmount.length >= 2);
  await query("5.90 finds the amount", { ...every, q: "5.90" }, byAmount);
  await query("5,90 finds the same", { ...every, q: "5,90" }, byAmount);

  await query(
    "spending is money out and refunds",
    spending,
    all.filter((item) => !item.transfer && item.category?.name !== "Income"),
  );
  await query(
    "in is money received",
    { period: "all", flow: "in" },
    named(all, "ACME"),
  );
  await query(
    "no budget",
    { ...spending, budget: "none" },
    listed.filter((item) => !item.budget),
  );
  await query(
    "one category",
    { ...spending, category: groceries },
    listed.filter((item) => item.category?.id === groceries),
  );
  await query(
    "no category",
    { ...every, category: "none" },
    all.filter((item) => !item.category),
  );
  const savings = t.need(
    "savings",
    (await person.accounts()).accounts.find((item) => item.name === "Poupança"),
  );
  await query(
    "one account",
    { ...every, account: savings.id },
    all.filter((item) => item.account.id === savings.id),
  );
  const between = (min: number, max: number) =>
    listed.filter(
      (item) =>
        Math.abs(item.amountMinor) >= min && Math.abs(item.amountMinor) <= max,
    );
  await query(
    "from an amount to another",
    { ...spending, min: 1_000, max: 2_000 },
    between(1_000, 2_000),
  );
  await query(
    "exactly one amount",
    { ...spending, min: 2_990, max: 2_990 },
    between(2_990, 2_990),
  );
  await query(
    "at least",
    { ...spending, min: 10_000 },
    between(10_000, Number.MAX_SAFE_INTEGER),
  );

  const today = new Date(`${day()}T00:00:00Z`);
  const monthOf = (back: number) => {
    const at = (offset: number, date: number) =>
      new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, date),
      )
        .toISOString()
        .slice(0, 10);
    return { start: at(-back, 1), end: at(1 - back, 0) };
  };
  const covered: number[] = [];
  for (const period of ["last", "this", "3m", "6m", "all"]) {
    const answer = await person.payments({ period, limit: 1 });
    const { start, end } = answer.period;
    await query(
      `the period ${period} holds exactly its days`,
      { period },
      listed.filter((item) => item.date >= start && item.date <= end),
    );
    if (period === "this")
      t.same("this is the calendar month", answer.period, monthOf(0));
    if (period === "last")
      t.same("last is the month before", answer.period, monthOf(1));
    else covered.push(answer.count);
  }
  t.same(
    "longer periods hold more",
    covered,
    covered.toSorted((left, right) => left - right),
  );
  await query(
    "a range of days, both included",
    { ...spending, from: day(20), to: day(4) },
    listed.filter((item) => item.date >= day(20) && item.date <= day(4)),
  );
  await query(
    "a single day",
    { ...spending, from: day(4), to: day(4) },
    listed.filter((item) => item.date === day(4)),
  );

  const keys: Record<string, (item: SobraPayment) => string | number> = {
    date: (item) => item.date,
    amount: (item) => item.amountMinor,
    shop: (item) =>
      item.shop
        .normalize("NFD")
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase(),
  };
  for (const [sort, key] of Object.entries(keys)) {
    const orders: (string | number)[][] = [];
    for (const dir of ["asc", "desc"]) {
      const paged = await person.all({ ...spending, sort, dir }, 23);
      t.same(
        `pages by ${sort} ${dir} neither overlap nor miss any`,
        ids(paged),
        ids(listed),
      );
      orders.push(paged.map(key));
    }
    const [up = [], down = []] = orders;
    const sorted = up.toSorted((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    t.check(
      `${sort} sorts`,
      Bun.deepEquals(up, sorted) || Bun.deepEquals(up, sorted.toReversed()),
      up.slice(0, 12),
    );
    t.same(`${sort} sorts the other way round too`, down, up.toReversed());
  }

  for (const [label, filter] of [
    ["everything", spending],
    ["a search", { ...spending, q: "pingo" }],
    ["this month", { period: "this" }],
  ] as const) {
    const page = await person.payments({ ...filter, limit: 3 });
    const full = await person.all(filter);
    const total = -sum(full.map((item) => item.baseMinor ?? 0));
    t.same(
      `count and total of ${label} cover more than the page`,
      [page.count, page.totalMinor],
      [full.length, total],
    );
    t.check(
      `the average of ${label} is total over count`,
      Math.abs(page.averageMinor - total / full.length) <= 1,
      page.averageMinor,
    );
  }
  const month = await person.payments({ period: "this" });
  t.same(
    "every day so far is in the month's chart",
    month.days.map(({ date }) => date),
    Array.from({ length: today.getUTCDate() }, (_, index) =>
      day(today.getUTCDate() - 1 - index),
    ),
  );
  t.same(
    "and the days add up to the total",
    sum(month.days.map((item) => item.spentMinor)),
    month.totalMinor,
  );
  const picked = await person.payments({
    period: "this",
    from: day(),
    to: day(),
  });
  t.same("picking a day leaves the chart alone", picked.days, month.days);
}

async function currency(t: Section) {
  const person = await Person.arrive("currency");
  t.same(
    "the bank connects",
    await person.connect("Practice Nordic"),
    "connected",
  );
  await person.addPayment({ shop: "Mercado", amountMinor: -10_000 });
  await person.settle(t, "after connecting");
  const danish = async () =>
    (await person.all()).filter((item) => item.currency === "DKK");
  t.same(
    "the bank's four payments arrive in DKK",
    (await danish()).map((item) => item.amountMinor).sort((a, b) => a - b),
    [-34_900, -18_950, -8_900, 200_000],
  );
  if (
    !(await eventually(async () =>
      (await danish()).every((item) => item.baseMinor !== null),
    ))
  ) {
    t.skip("conversions", "no exchange rates; is the internet reachable?");
    return;
  }
  const converted = await danish();
  // The krone is pegged to the euro at 7.46.
  t.check(
    "each has a base amount in euros",
    converted.every(
      (item) =>
        Math.abs((item.baseMinor ?? 0) - item.amountMinor / 7.46) <=
        Math.abs(item.amountMinor / 7.46) * 0.02 + 1,
    ),
    converted.map((item) => [item.amountMinor, item.baseMinor]),
  );
  const totals = async (when: string, currencyNow: string) => {
    const [overview, payments, income, spent] = await Promise.all([
      person.overview(),
      person.all(),
      person.category("Income"),
      person.payments({ period: "all" }),
    ]);
    t.same(
      `the overview is in ${currencyNow} ${when}`,
      overview.currency,
      currencyNow,
    );
    t.same(
      `it adds up in ${currencyNow} ${when}`,
      overview.spentMinor,
      spentOf(payments, income.id, overview.period),
    );
    t.same(`nothing is left unconverted ${when}`, spent.unconverted, 0);
    return payments;
  };
  await totals("at first", "EUR");
  t.same(
    "the currency can change",
    (await person.patch(sobraMe, "me", { currency: "DKK" })).currency,
    "DKK",
  );
  await person.settle(t, "in kroner");
  const kroner = await totals("after changing", "DKK");
  t.check(
    "payments in the new currency are worth themselves",
    kroner
      .filter((item) => item.currency === "DKK")
      .every((item) => item.baseMinor === item.amountMinor),
  );
  const market = t.need("euro payment", named(kroner, "Mercado")[0]);
  t.check(
    "and euros are converted into it",
    Math.abs((market.baseMinor ?? 0) + 74_600) <= 1_500,
    market.baseMinor,
  );
  await person.patch(sobraMe, "me", { currency: "EUR" });
  await person.settle(t, "back in euros");
  await totals("after changing back", "EUR");

  t.same(
    "a euro bank connects",
    await person.connect("Practice Bank"),
    "connected",
  );
  await person.settle(t, "with a euro bank");
  for (const next of ["USD", "EUR", "USD", "EUR"]) {
    await person.patch(sobraMe, "me", { currency: next });
  }
  const euros = (await person.settle(t, "after switching quickly")).filter(
    (item) => item.currency === "EUR",
  );
  t.check("there are euro payments to compare", euros.length > 100);
  t.same(
    "switching there and back quickly leaves euros worth themselves",
    euros
      .filter((item) => item.baseMinor !== item.amountMinor)
      .map((item) => [item.date, item.amountMinor, item.baseMinor]),
    [],
  );
  await totals("after switching quickly", "EUR");
}

async function manual(t: Section) {
  const person = await Person.arrive("manual");
  const income = (await person.category("Income")).id;
  const cash = await person.addPayment({
    shop: "Mercado",
    amountMinor: -1_500,
  });
  t.same(
    "one without an account goes to Cash",
    [cash.account.name, cash.manual, cash.pending],
    ["Cash", true, false],
  );
  const again = await person.addPayment({
    shop: "Mercado",
    amountMinor: -1_500,
  });
  t.check(
    "a second, identical one is kept, in the same Cash",
    again.id !== cash.id && again.account.id === cash.account.id,
  );
  const wallet = await person.addAccount("Wallet");
  const own = await person.addPayment({
    shop: "Feira",
    amountMinor: -2_000,
    accountId: wallet.id,
    note: "plums",
  });
  t.same(
    "one with an account goes there",
    [own.account.id, own.note],
    [wallet.id, "plums"],
  );
  await person.addPayment({
    shop: "Loteria",
    amountMinor: 900,
    categoryId: income,
  });
  const edited = await person.patch(sobraPayment, `payments/${own.id}`, {
    shop: "Feira da Ladra",
    note: null,
  });
  t.same(
    "it can be edited",
    [edited.shop, edited.note, edited.amountMinor],
    ["Feira da Ladra", null, -2_000],
  );
  t.same(
    "and reads back the same",
    (await person.get(sobraPayment, `payments/${own.id}`)).shop,
    "Feira da Ladra",
  );
  t.same(
    "it can be deleted",
    (await person.call("DELETE", `payments/${own.id}`)).status,
    204,
  );
  t.same(
    "and is gone",
    (await person.call("GET", `payments/${own.id}`)).status,
    404,
  );
  t.same(
    "and cannot be deleted twice",
    (await person.call("DELETE", `payments/${own.id}`)).status,
    404,
  );
  const { spentMinor, incomeMinor } = await person.overview();
  t.same("the totals follow", [spentMinor, incomeMinor], [3_000, 900]);

  const bankOnly = async () =>
    (await person.all()).filter((item) => !item.manual);
  t.same(
    "a bank connects",
    await person.connect("Practice Nordic"),
    "connected",
  );
  await person.settle(t, "after connecting");
  const banks = await bankOnly();
  t.same("with four payments", banks.length, 4);
  const one = t.need("bank payment", banks[0]);
  t.same(
    "a bank's payment cannot be deleted",
    (await person.call("DELETE", `payments/${one.id}`)).status,
    404,
  );
  t.same(
    "and is still there",
    (await person.call("GET", `payments/${one.id}`)).status,
    200,
  );

  const disconnect = async (forget: "0" | "1") => {
    const { connections } = await person.accounts();
    const connection = t.need("connection", connections[0]);
    const { status } = await person.call(
      "DELETE",
      `connections/${connection.id}?forget=${forget}`,
    );
    t.check(
      `disconnecting with forget=${forget} answers well`,
      status === 200 || status === 204,
      status,
    );
    t.same(
      `and the bank is gone after forget=${forget}`,
      (await person.accounts()).connections,
      [],
    );
  };
  await disconnect("0");
  t.same("disconnecting keeps its payments", ids(await bankOnly()), ids(banks));
  t.same(
    "the bank connects again",
    await person.connect("Practice Nordic"),
    "connected",
  );
  await person.settle(t, "after connecting again");
  t.same("without a payment twice", (await bankOnly()).length, 4);
  await disconnect("1");
  t.same("forgetting removes them", (await bankOnly()).length, 0);
  t.same("but none added by hand", (await person.all()).length, 3);
}

async function deletedCategories(t: Section) {
  const person = await Person.arrive("tidying");
  const [from, to] = [
    await person.addCategory("Old things"),
    await person.addCategory("New things"),
  ];
  const moved = await person.addPayment({
    shop: "Bric-a-brac",
    amountMinor: -400,
    categoryId: from,
  });
  t.same(
    "a category with a home for its payments can go",
    (await person.call("DELETE", `categories/${from}`, { moveTo: to })).status,
    204,
  );
  t.same(
    "and they move there",
    (await person.get(sobraPayment, `payments/${moved.id}`)).category?.id,
    to,
  );
  t.check(
    "and it is gone",
    !(await person.categories()).some((item) => item.id === from),
  );

  const wrong = await person.addCategory("Mistake");
  const milk = await person.addPayment({
    shop: "Pingo Doce",
    amountMinor: -500,
    categoryId: wrong,
  });
  t.same(
    "one without can go too",
    (await person.call("DELETE", `categories/${wrong}`, { moveTo: null }))
      .status,
    204,
  );
  const placedAgain = await eventually(
    async () =>
      (await person.get(sobraPayment, `payments/${milk.id}`)).category?.name ===
      "Groceries",
  );
  t.check(
    "and its payments are placed again",
    placedAgain,
    (await person.get(sobraPayment, `payments/${milk.id}`)).category,
  );

  t.same("a bank connects", await person.connect("Practice Bank"), "connected");
  const [byBank] = named(
    await person.settle(t, "after connecting"),
    "PINGO DOCE LISBOA",
  );
  const hers = t.need("bank payment", byBank);
  const slip = await person.addCategory("Slip");
  await person.patch(sobraPayment, `payments/${hers.id}`, { categoryId: slip });
  await person.call("DELETE", `categories/${slip}`, { moveTo: null });
  await person.call(
    "DELETE",
    `categories/${(await person.category("Shopping")).id}`,
    { moveTo: null },
  );
  await person.sync();
  const tidied = await person.settle(t, "after deleting categories");
  t.same(
    "a bank's payment placed by hand is placed again",
    tidied.find((item) => item.id === hers.id)?.category?.name,
    "Groceries",
  );
  t.same(
    "no payment is left with no category and nobody asked",
    tidied
      .filter(isSilent)
      .map((item) => [item.date, item.shop, item.amountMinor]),
    [],
  );

  const income = await person.category("Income");
  for (const moveTo of [null, to]) {
    t.same(
      `the income category cannot go${moveTo ? ", even with a move" : ""}`,
      (await person.call("DELETE", `categories/${income.id}`, { moveTo }))
        .status,
      409,
    );
  }
  t.same("and is still there", (await person.category("Income")).id, income.id);
}

async function push(t: Section) {
  const [person, other] = await Promise.all([
    Person.arrive("push"),
    Person.arrive("push other"),
  ]);
  const hex = (bytes: number) =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const p256dh = Buffer.from(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  ).toString("base64url");
  const auth = Buffer.from(hex(16), "hex").toString("base64url");
  const web = (endpoint: string) => ({
    platform: "web",
    endpoint,
    keys: { p256dh, auth },
  });
  const ios = { platform: "ios", token: hex(32), environment: "development" };
  const android = { platform: "android", token: `e2e-${hex(40)}` };
  const browser = web(`https://fcm.googleapis.com/fcm/send/e2e-${hex(20)}`);
  const register = async (who: Person, device: unknown) =>
    (await who.call("POST", "push", device)).status;
  const isFine = (status: number) => status >= 200 && status < 300;

  for (const [label, device] of [
    ["an iPhone", ios],
    ["an Android phone", android],
    ["a browser", browser],
  ] as const) {
    const [first, second] = [
      await register(person, device),
      await register(person, device),
    ];
    t.check(`${label} can register`, isFine(first), first);
    t.same(`${label} can register again`, second, first);
  }
  for (const [label, endpoint] of [
    ["an unknown site", "https://evil.example/push"],
    ["a look-alike", "https://fcm.googleapis.com.evil.example/fcm/send/x"],
    ["one hidden in a path", "https://evil.example/fcm.googleapis.com/x"],
    ["one hidden in a login", "https://fcm.googleapis.com@evil.example/x"],
    ["this machine", "https://localhost:3018/api/v1/me"],
    ["an address on the network", "https://192.168.1.1/push"],
    ["no encryption", "http://fcm.googleapis.com/fcm/send/x"],
  ] as const) {
    t.same(
      `a web address of ${label} is refused`,
      await register(person, web(endpoint)),
      400,
    );
  }
  t.same(
    "a malformed iPhone token is refused",
    await register(person, { ...ios, token: "nope" }),
    400,
  );

  const forget = async (who: Person, address: string) =>
    (await who.call("DELETE", "push", { address })).status;
  // Only the codes can be seen: a stranger must learn nothing from them.
  const [strange, unknown] = [
    await forget(other, ios.token),
    await forget(other, hex(32)),
  ];
  t.same(
    "forgetting another's phone looks like forgetting nobody's",
    strange,
    unknown,
  );
  t.check("and does not break", strange < 500, strange);
  t.check("the phone can still register", isFine(await register(person, ios)));
  for (const [label, address] of [
    ["a phone", ios.token],
    ["a browser", browser.endpoint],
  ] as const) {
    const first = await forget(person, address);
    t.check(`${label} can be forgotten`, isFine(first), first);
  }
  await forget(person, android.token);
}

async function bankAccess(t: Section) {
  const SOON_MS = 15_000;
  const requests = z.array(sobraBankAccessRequest);
  const [asker, second, outsider] = [
    await Person.arrive("asker"),
    await Person.arrive("second asker"),
    await Person.arrive("outsider"),
  ];
  const access = (who: Person) => who.get(sobraBankAccess, "bank-access");
  const ask = (who: Person, email: string) =>
    who.post(sobraBankAccess, "bank-access", { email });
  const path = (who: Person) =>
    `bank-access/requests/${encodeURIComponent(who.subject)}`;

  const before = await access(outsider);
  t.same(
    "a new member has not asked",
    [before.step, before.email],
    ["none", null],
  );
  const isOwnerHere = (await outsider.get(sobraFamily, "family")).people.some(
    (item) => item.subject === "practice-ada",
  );
  if (isOwnerHere) {
    t.skip("no owner is named before there is one", "Ada is already a member");
  } else {
    t.same("no owner is named before there is one", before.owner, null);
  }

  const owner = await Person.owner();
  const ada = await owner.get(sobraMe, "me");
  t.same("Ada is the owner", [ada.subject, ada.owner], ["practice-ada", true]);
  t.same("others are not", (await asker.get(sobraMe, "me")).owner, false);
  t.same(
    "a member is told who the owner is",
    (await access(asker)).owner,
    ada.name,
  );
  const ownersOwn = async () => {
    const { step, email } = await access(owner);
    return [step, email];
  };
  t.same("the owner is always ready", await ownersOwn(), ["ready", null]);
  t.same(
    "and has nobody to ask",
    (await owner.call("POST", "bank-access", { email: "ada@example.com" }))
      .status,
    409,
  );
  t.same("which changes nothing", await ownersOwn(), ["ready", null]);

  const mail = (local: string) => `${local}.${RUN}@example.com`;
  const [firstMail, newMail, secondMail] = [
    mail("ana"),
    mail("ana.new"),
    mail("rita"),
  ];
  const list = () => owner.get(requests, "bank-access/requests");
  const entry = async (who: Person) => {
    const found = (await list()).filter((item) => item.subject === who.subject);
    t.check(`${who.name} is listed at most once`, found.length <= 1, found);
    return found[0];
  };
  const share = async (who: Person, shared: boolean) =>
    (await owner.patch(requests, path(who), { shared })).find(
      (item) => item.subject === who.subject,
    );
  const bad = async (who: Person) => {
    const wrong: string[] = [];
    for (const body of [
      { email: "" },
      { email: "nope" },
      { email: "a@" },
      { email: "a b@example.com" },
      { email: `${"a".repeat(200)}@example.com` },
      { email: null },
      {},
    ]) {
      const { status } = await who.call("POST", "bank-access", body);
      if (status !== 400)
        wrong.push(`${JSON.stringify(body).slice(0, 60)} → ${status}`);
    }
    return wrong;
  };
  const requestAlerts = async (who: Person, email: string) =>
    (await who.alerts()).filter(
      (item) => item.kind === "bank_request" && item.body.includes(email),
    );
  const readyAlerts = async (who: Person) =>
    (await who.alerts()).filter((item) => item.kind === "bank_ready");
  const open = (items: Awaited<ReturnType<typeof readyAlerts>>) =>
    items.filter((item) => !item.resolved).length;

  try {
    t.same("an invalid email is refused", await bad(asker), []);
    t.same("and changes nothing", (await access(asker)).step, "none");
    t.same("nor does it reach the owner", await entry(asker), undefined);
    t.same(
      "nobody can be shared with who never asked",
      (await owner.call("PATCH", path(asker), { shared: true })).status,
      404,
    );
    t.same(
      "nor someone who does not exist",
      (
        await owner.call("PATCH", "bank-access/requests/nobody", {
          shared: true,
        })
      ).status,
      404,
    );

    const asked = await ask(asker, `  ${firstMail.toUpperCase()} `);
    t.same("asking waits, with a tidy email", asked, {
      step: "waiting",
      email: firstMail,
      owner: ada.name,
    });
    t.same("and reads back the same", await access(asker), asked);
    const request1 = t.need("request", await entry(asker));
    t.same(
      "the owner sees who asked",
      [request1.name, request1.email, request1.sharedAt],
      [asker.name, firstMail, null],
    );
    t.check(
      "the owner is alerted soon",
      await eventually(
        async () => open(await requestAlerts(owner, firstMail)) === 1,
        SOON_MS,
      ),
      await requestAlerts(owner, firstMail),
    );
    t.same(
      "in the agreed words",
      (await requestAlerts(owner, firstMail)).map((item) => [
        item.title,
        item.body,
        item.href,
      ]),
      [
        [
          `${asker.name} wants to connect a bank`,
          `Share Sobra with ${firstMail}`,
          "/settings",
        ],
      ],
    );
    await Promise.all([
      ask(asker, firstMail),
      ask(asker, firstMail.toUpperCase()),
    ]);
    t.same("asking again changes nothing", await entry(asker), request1);
    t.same("invalid ones are still refused", await bad(asker), []);
    t.same("and still change nothing", await access(asker), asked);

    await ask(second, secondMail);
    const order = await list();
    t.same(
      "requests come oldest first",
      order.map((item) => item.askedAt),
      order
        .map((item) => item.askedAt)
        .toSorted((a, b) => Date.parse(a) - Date.parse(b)),
    );
    t.check(
      "with the later one after",
      order.findIndex((item) => item.subject === asker.subject) <
        order.findIndex((item) => item.subject === second.subject),
    );

    const guarded: [string, string, unknown?][] = [
      ["GET", "bank-access/requests"],
      ["PATCH", path(asker), { shared: true }],
      ["PATCH", path(second), { shared: true }],
    ];
    const statuses = async (who: Person | null) => {
      const found: number[] = [];
      for (const [method, where, body] of guarded) {
        const answer = who
          ? await who.call(method, where, body)
          : await request(method, `/api/v1/${where}`, { body });
        found.push(answer.status);
      }
      return found;
    };
    t.same(
      "a member cannot see or answer requests, even their own",
      await statuses(asker),
      [403, 403, 403],
    );
    t.same("nor can someone signed out", await statuses(null), [401, 401, 401]);
    t.same(
      "nor ask",
      (
        await request("POST", "/api/v1/bank-access", {
          body: { email: firstMail },
        })
      ).status,
      401,
    );
    t.same(
      "and none of it worked",
      [(await access(asker)).step, (await access(second)).step],
      ["waiting", "waiting"],
    );
    t.same(
      "an answer that is not one is refused",
      (await owner.call("PATCH", path(asker), { shared: "yes" })).status,
      400,
    );

    const shared = t.need("shared request", await share(asker, true));
    t.check(
      "sharing answers with the updated list",
      shared.sharedAt !== null,
      shared,
    );
    t.same("the member is ready", await access(asker), {
      ...asked,
      step: "ready",
    });
    t.same("and nobody else", (await access(second)).step, "waiting");
    t.check(
      "the owner's alert resolves",
      await eventually(async () => {
        const found = await requestAlerts(owner, firstMail);
        return found.length === 1 && open(found) === 0;
      }, SOON_MS),
      await requestAlerts(owner, firstMail),
    );
    t.check(
      "but not the one about somebody else",
      await eventually(
        async () => open(await requestAlerts(owner, secondMail)) === 1,
        SOON_MS,
      ),
    );
    t.check(
      "the member is told soon",
      await eventually(
        async () => open(await readyAlerts(asker)) === 1,
        SOON_MS,
      ),
    );
    t.same(
      "and sent to the accounts",
      (await readyAlerts(asker)).map((item) => item.href),
      ["/accounts"],
    );
    t.same(
      "the same email stays ready",
      (await ask(asker, firstMail)).step,
      "ready",
    );
    t.same("and shared since the same moment", await entry(asker), shared);

    await share(asker, false);
    t.same("withdrawing puts them back to waiting", await access(asker), asked);
    t.check(
      "and resolves what they were told",
      await eventually(
        async () => open(await readyAlerts(asker)) === 0,
        SOON_MS,
      ),
    );
    await share(asker, true);
    t.check(
      "sharing again tells them again",
      await eventually(
        async () => open(await readyAlerts(asker)) === 1,
        SOON_MS,
      ),
    );

    t.same("a new email waits again", await ask(asker, newMail), {
      ...asked,
      email: newMail,
    });
    const moved = t.need("changed request", await entry(asker));
    t.same(
      "the owner sees only the new one",
      [moved.email, moved.sharedAt],
      [newMail, null],
    );
    t.check(
      "and is alerted about it",
      await eventually(
        async () => open(await requestAlerts(owner, newMail)) === 1,
        SOON_MS,
      ),
    );
    t.same(
      "not about the old one",
      open(await requestAlerts(owner, firstMail)),
      0,
    );
    t.check(
      "a member who must wait again is no longer told to go on",
      await eventually(
        async () => open(await readyAlerts(asker)) === 0,
        SOON_MS,
      ),
    );
    await ask(second, mail("rita.first"));
    await ask(second, mail("rita.second"));
    t.check(
      "changing an unanswered email replaces its alert",
      await eventually(
        async () =>
          open(await requestAlerts(owner, mail("rita.second"))) === 1 &&
          open(await requestAlerts(owner, mail("rita.first"))) === 0 &&
          open(await requestAlerts(owner, secondMail)) === 0,
        SOON_MS,
      ),
    );

    t.same(
      "a bank connects before anyone asked",
      await outsider.connect("Practice Nordic"),
      "connected",
    );
    t.same(
      "and while waiting",
      await second.connect("Practice Nordic"),
      "connected",
    );
    t.same("which leaves them waiting", (await access(second)).step, "waiting");
    await share(asker, true);
    t.check(
      "a member with no bank is told",
      await eventually(
        async () => open(await readyAlerts(asker)) === 1,
        SOON_MS,
      ),
    );
    t.same(
      "a bank connects once ready",
      await asker.connect("Practice Nordic"),
      "connected",
    );
    t.check(
      "and then there is nothing left to tell",
      await eventually(async () => open(await readyAlerts(asker)) === 0),
    );
    await share(second, true);
    await Bun.sleep(6_000);
    t.same(
      "someone with a bank is not told to connect one",
      open(await readyAlerts(second)),
      0,
    );

    const seen = await Promise.all(
      [
        "me",
        "family",
        "alerts",
        "accounts",
        "overview",
        "bank-access",
        "payments?period=all&flow=all",
      ].map(async (where) => (await outsider.call("GET", where)).text),
    );
    t.check(
      "nobody else can see an email",
      !seen.some((text) => text.toLowerCase().includes(`${RUN}@example.com`)),
    );
    const bankKinds = async (who: Person) =>
      (await who.alerts())
        .map((item) => item.kind)
        .filter((kind) => kind === "bank_request" || kind === "bank_ready");
    t.same("nor gets any of these alerts", await bankKinds(outsider), []);
    t.check(
      "and those who asked get no requests",
      ![...(await bankKinds(asker)), ...(await bankKinds(second))].includes(
        "bank_request",
      ),
    );
  } finally {
    // Leaves the owner with nothing of ours to answer.
    for (const who of [asker, second]) {
      await owner.call("PATCH", path(who), { shared: true });
    }
  }
}

/** What a client that stops polling now would be left showing. */
async function snapshot(person: Person) {
  const [payments, { items }, categories] = await Promise.all([
    person.all(),
    person.recurring(),
    person.categories(),
  ]);
  return { payments, items, categories };
}

const hasRent = ({ items }: Awaited<ReturnType<typeof snapshot>>) =>
  items.some((item) => item.direction === "out" && item.amountMinor === 65_000);

async function syncing(t: Section) {
  const flags = {
    "the accounts list": async (person: Person) =>
      (await person.accounts()).connections.some((item) => item.syncing),
    "the overview": async (person: Person) =>
      (await person.overview()).accounts.syncing,
  };
  await Promise.all(
    Object.entries(flags).map(async ([where, isSyncing], index) => {
      const person = await Person.arrive(`syncing ${index + 1}`);
      t.same(
        `the bank connects, watching ${where}`,
        await person.connect("Practice Bank"),
        "connected",
      );
      t.check(`${where} says syncing straight after`, await isSyncing(person));
      let polls = 0;

      const until = Date.now() + 120_000;
      while (Date.now() < until && (await isSyncing(person))) {
        polls += 1;
        await Bun.sleep(100);
      }
      const first = await snapshot(person);
      const others = await Promise.all(
        Object.values(flags).map((flag) => flag(person)),
      );
      t.check(`${where} stops saying so`, Date.now() < until, `${polls} polls`);
      t.same(`by then both places agree, watching ${where}`, others, [
        false,
        false,
      ]);
      const silent = first.payments.filter(isSilent);
      const halfDone = `${silent.length} of ${first.payments.length} payments neither placed nor asked about`;
      t.check(
        `when ${where} stops, every payment is sorted`,
        first.payments.length > 0 && silent.length === 0,
        halfDone,
      );
      t.check(
        `when ${where} stops, groceries carry their category`,
        named(first.payments, "PINGO DOCE").some(
          (item) => item.category?.name === "Groceries",
        ),
      );
      t.check(
        `when ${where} stops, the rent is listed`,
        hasRent(first),
        first.items.map((item) => [item.name, item.amountMinor]),
      );
      let restarted = false;
      const quiet = Date.now() + 12_000;
      while (Date.now() < quiet) {
        restarted ||= await isSyncing(person);
        await Bun.sleep(400);
      }
      t.check(`${where} does not start again by itself`, !restarted);
      const later = await snapshot(person);
      t.check(
        `nothing changes after ${where} stops`,
        Bun.deepEquals(later, first),
        {
          payments: later.payments
            .filter((item, at) => !Bun.deepEquals(item, first.payments[at]))
            .slice(0, 4)
            .map((item) => [item.shop, item.category?.name, item.bill]),
          recurring: [first.items.length, later.items.length],
          categories: [first.categories.length, later.categories.length],
        },
      );

      for (const [round, shop] of [
        "DECATHLON CASCAIS",
        "WOOK LIVROS",
      ].entries()) {
        await person.pay("current", -4_321 - round, `COMPRA 4821 ${shop}`);
        await person.sync();
        const after = await Promise.all(
          Object.values(flags).map((flag) => flag(person)),
        );
        const now = await snapshot(person);
        t.same(
          `once sync now ${round + 1} returns nothing is syncing, watching ${where}`,
          after,
          [false, false],
        );
        const bought = named(now.payments, shop);
        t.check(
          `and its new payment is there and sorted (${round + 1}, ${where})`,
          bought.length === 1 && !bought.some(isSilent),
          bought.map((item) => [item.shop, item.category, item.toCheck]),
        );
      }
    }),
  );
}

async function crowd(t: Section) {
  const PEOPLE = 15;
  const LIMIT_MS = 5_000;
  const members = await Promise.all(
    Array.from({ length: PEOPLE }, (_, index) =>
      Person.arrive(`crowd ${index + 1}`),
    ),
  );
  const bystander = await Person.arrive("crowd bystander");
  const mark = (person: Person) =>
    `LOJA ${String.fromCharCode(65 + members.indexOf(person)).repeat(6)}`;
  await Promise.all(
    members.map((person) =>
      person.pay("current", -1_717, `COMPRA 4821 ${mark(person)}`),
    ),
  );

  const started = Date.now();
  const until = started + 240_000;
  let working = true;
  const reads: { who: string; at: number; took: number; status: number }[] = [];
  const read = async (person: Person) => {
    const at = Date.now();
    const status = await Promise.race([
      person.call("GET", "me").then(
        (answer) => answer.status,
        () => -1,
      ),
      Bun.sleep(30_000).then(() => 0),
    ]);
    reads.push({
      who: person.name,
      at: at - started,
      took: Date.now() - at,
      status,
    });
  };
  const reading = (async () => {
    const everyone = [bystander, ...members];
    const pending: Promise<void>[] = [];
    for (let turn = 0; working; turn++) {
      const person = everyone[turn % everyone.length] ?? bystander;
      pending.push(read(person));
      await Bun.sleep(250);
    }
    await Promise.all(pending);
  })();

  const outcomes = await Promise.all(
    members.map(async (person) => {
      try {
        const connected = await person.connect("Practice Bank");
        while (Date.now() < until) {
          const { connections } = await person.accounts();
          if (
            connections.length > 0 &&
            !connections.some((item) => item.syncing)
          ) {
            const took = Date.now() - started;
            return { person, connected, took, seen: await snapshot(person) };
          }
          await Bun.sleep(1_000);
        }
        return { person, connected, took: null, seen: null };
      } catch (error) {
        return { person, connected: String(error), took: null, seen: null };
      }
    }),
  );
  working = false;
  await reading;

  t.same(
    `all ${PEOPLE} connect at once`,
    outcomes.map((item) => item.connected),
    members.map(() => "connected"),
  );
  t.check(
    `all ${PEOPLE} finish within 4 minutes`,
    outcomes.every((item) => item.took !== null),
    outcomes.map((item) => item.took),
  );
  const slow = reads.filter(
    (item) => item.took >= LIMIT_MS || item.status !== 200,
  );
  const slowest = Math.max(...reads.map((item) => item.took));
  t.check(
    "a simple read answers within 5 s all the while",
    reads.length > 0 && slow.length === 0,
    {
      slow: slow.length,
      reads: reads.length,
      slowest,
      examples: slow.slice(0, 4),
    },
  );
  const last = Math.max(...outcomes.map((item) => item.took ?? 0));
  console.log(
    `      crowd: ${reads.length} reads, slowest ${slowest} ms; last member done after ${last} ms`,
  );

  const done = outcomes.flatMap((item) =>
    item.seen ? [{ ...item, seen: item.seen }] : [],
  );
  t.same(
    "everyone has payments",
    done.filter((item) => item.seen.payments.length > 100).length,
    PEOPLE,
  );
  t.check(
    "everyone's are sorted once syncing stops",
    done.every(
      (item) => !item.seen.payments.some(isSilent) && hasRent(item.seen),
    ),
    done
      .filter(
        (item) => item.seen.payments.some(isSilent) || !hasRent(item.seen),
      )
      .map((item) => [
        item.person.name,
        item.seen.payments.filter(isSilent).length,
        item.seen.items.length,
      ]),
  );
  t.same(
    "each sees only their own shop",
    done.map(({ seen }) =>
      named(seen.payments, "LOJA ").map(
        (item) => item.detail.match(/LOJA [A-Z]+/)?.[0],
      ),
    ),
    done.map(({ person }) => [mark(person)]),
  );
  const everyId = done.flatMap(({ seen }) => ids(seen.payments));
  t.same(
    "no payment belongs to two of them",
    new Set(everyId).size,
    everyId.length,
  );
  const crossed = await Promise.all(
    done.map(async ({ person }, index) => {
      const next = done[(index + 1) % done.length]?.seen.payments[0]?.id;
      return (await person.call("GET", `payments/${next}`)).status;
    }),
  );
  t.same(
    "nor can one be opened by the next member",
    crossed,
    done.map(() => 404),
  );
  t.same("the bystander has none", (await bystander.all()).length, 0);
  for (const { person, seen } of done) {
    const { accounts } = await person.accounts();
    const own = accounts.filter((item) => item.connectionId);
    t.same(
      `${person.name} has every payment once`,
      own.map(
        (account) =>
          120_000 +
          sum(
            seen.payments
              .filter((item) => item.account.id === account.id)
              .map((item) => item.amountMinor),
          ),
      ),
      own.map((item) => item.balanceMinor),
    );
  }
}

// --- Run -------------------------------------------------------------------

const sections: Record<string, (t: Section) => Promise<void>> = {
  access,
  isolation,
  links,
  dedupe,
  transfers,
  categories,
  recurring,
  "edited bills": editedBills,
  budgets,
  rollover,
  alerts,
  filters,
  currency,
  manual,
  push,
  "bank access": bankAccess,
  "deleted categories": deletedCategories,
  syncing,
};
/** Measured on their own, after everything else. */
const alone: typeof sections = { crowd };

const only = process.argv.slice(2);
const chosen = (from: typeof sections) =>
  Object.entries(from).filter(
    ([title]) => only.length === 0 || only.includes(title),
  );
const started = Date.now();
async function work(queue: [string, (t: Section) => Promise<void>][]) {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [title, run] = next;
    const section = new Section(title);
    try {
      await run(section);
    } catch (error) {
      section.check(
        "runs to its end",
        false,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
const together = chosen(sections);
await Promise.all(Array.from({ length: 4 }, () => work(together)));
await work(chosen(alone));

let leftBehind = 0;
for (const person of created) {
  leftBehind += await person.empty().catch((error: unknown) => {
    console.log(`      ${person.name} was not emptied: ${error}`);
    return 1;
  });
}
console.log(
  `\n${created.length} members emptied, ${leftBehind} payments left behind`,
);

const count = (outcome: string) =>
  results.filter((item) => item.outcome === outcome).length;
const failed = results.filter((item) => item.outcome === "fail");
console.log(
  `\n${count("pass")} passed, ${failed.length} failed, ${count("skip")} skipped in ${Math.round((Date.now() - started) / 1000)} s`,
);
for (const { name } of failed) console.log(`  FAIL  ${name}`);
process.exit(failed.length > 0 || results.length === 0 ? 1 : 0);
