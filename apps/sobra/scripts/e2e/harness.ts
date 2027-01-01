import {
  type SobraAccount,
  type SobraAccounts,
  type SobraCategory,
  type SobraPayment,
  type SobraPayments,
  type SobraRollover,
  sobraAccounts,
  sobraAlert,
  sobraBudgets,
  sobraCategory,
  sobraConnectResult,
  sobraMe,
  sobraOverview,
  sobraPayment,
  sobraPayments,
  sobraRecurringList,
  sobraSyncResult,
} from "@repo/schemas/sobra";
import { z } from "zod";

export const APP = process.env.SOBRA_URL ?? "http://localhost:3018";
export const BANK = process.env.PRACTICE_BANK_URL ?? "http://localhost:3019";
export const RUN = crypto.randomUUID().slice(0, 6);
const PATIENCE_MS = 120_000;

const DAY = 86_400_000;

/** The practice bank and every person here keep UTC days. */
export function day(ago = 0): string {
  return new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);
}

export function daysAgo(date: string): number {
  return Math.round((Date.parse(day()) - Date.parse(date)) / DAY);
}

export function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, each) => total + each, 0);
}

export function ids(items: readonly { id: string }[]): string[] {
  return items.map(({ id }) => id).sort();
}

export interface Answer {
  status: number;
  text: string;
  json: unknown;
}

/** Waits for a server that is starting. Anything sent is never sent twice. */
async function reach(url: string, init: RequestInit): Promise<Response> {
  const until = Date.now() + PATIENCE_MS;
  for (;;) {
    try {
      return await fetch(url, init);
    } catch (error) {
      const refused =
        error instanceof Error &&
        "code" in error &&
        error.code === "ConnectionRefused";
      if (!refused || Date.now() > until) throw error;
      await Bun.sleep(1_000);
    }
  }
}

export async function request(
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<Answer> {
  const response = await reach(`${APP}${path}`, {
    method,
    redirect: "manual",
    headers: { "content-type": "application/json", ...options.headers },
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not every answer has a JSON body.
  }
  return { status: response.status, text, json };
}

// --- Checks ----------------------------------------------------------------

interface Result {
  name: string;
  outcome: "pass" | "fail" | "skip";
}

export const results: Result[] = [];

export class Section {
  constructor(private readonly title: string) {}

  private record(name: string, outcome: Result["outcome"], detail = "") {
    results.push({ name: `${this.title}: ${name}`, outcome });
    const label = { pass: "pass", fail: "FAIL", skip: "skip" }[outcome];
    const tail = outcome === "pass" || !detail ? "" : `\n       ${detail}`;
    console.log(`${label}  ${this.title}: ${name}${tail}`);
  }

  check(name: string, ok: boolean, detail: unknown = ""): boolean {
    const text = typeof detail === "string" ? detail : JSON.stringify(detail);
    this.record(name, ok ? "pass" : "fail", text.slice(0, 700));
    return ok;
  }

  same(name: string, actual: unknown, expected: unknown): boolean {
    return this.check(
      name,
      Bun.deepEquals(actual, expected),
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }

  skip(name: string, why: string) {
    this.record(name, "skip", why);
  }

  /** The value, or a failure that ends the section. */
  need<T>(name: string, value: T | null | undefined): T {
    if (value === null || value === undefined) throw new Error(`no ${name}`);
    return value;
  }
}

export async function eventually(
  met: () => Promise<boolean>,
  patienceMs = PATIENCE_MS,
): Promise<boolean> {
  const until = Date.now() + patienceMs;
  while (Date.now() < until) {
    if (await met()) return true;
    await Bun.sleep(700);
  }
  return false;
}

// --- People ----------------------------------------------------------------

export type BankName =
  | "Practice Bank"
  | "Practice Savings"
  | "Practice Nordic"
  | "Practice Empty";

/** Everyone this run signed in, and nobody else. */
export const created: Person[] = [];

export class Person {
  subject = "";
  private browser: string | null = null;

  private constructor(
    readonly name: string,
    readonly token: string,
  ) {}

  private static async as(name: string): Promise<Person> {
    const answer = await request("POST", "/api/public/practice", {
      body: { name },
    });
    const { token } = z.object({ token: z.string().min(1) }).parse(answer.json);
    return new Person(name, token);
  }

  /** The server's owner, shared with whoever else is using it: never emptied. */
  static async owner(): Promise<Person> {
    const ada = await Person.as("Ada");
    if ((await ada.call("GET", "me")).status === 409) {
      await ada.post(sobraMe, "me", { name: "Ada" });
    }
    ada.subject = (await ada.get(sobraMe, "me")).subject;
    return ada;
  }

  static async signIn(role: string): Promise<Person> {
    const person = await Person.as(`E2E ${role} ${RUN}`);
    created.push(person);
    return person;
  }

  /** Signed in and named. */
  static async arrive(role: string): Promise<Person> {
    const person = await Person.signIn(role);
    const me = await person.post(sobraMe, "me", {
      name: person.name,
      timezone: "UTC",
    });
    person.subject = me.subject;
    return person;
  }

  call(method: string, path: string, body?: unknown): Promise<Answer> {
    return request(method, `/api/v1/${path}`, {
      headers: { authorization: `Bearer ${this.token}` },
      body,
    });
  }

  private async parsed<S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<z.output<S>> {
    const answer = await this.call(method, path, body);
    if (answer.status !== 200) {
      throw new Error(
        `${method} ${path} ${JSON.stringify(body) ?? ""} answered ${answer.status} ${answer.text.slice(0, 200)}`,
      );
    }
    const result = schema.safeParse(answer.json);
    if (!result.success) {
      throw new Error(
        `${method} ${path} breaks its contract: ${z.prettifyError(result.error)}`,
      );
    }
    return result.data;
  }

  get = <S extends z.ZodType>(schema: S, path: string) =>
    this.parsed(schema, "GET", path);
  post = <S extends z.ZodType>(schema: S, path: string, body?: unknown) =>
    this.parsed(schema, "POST", path, body);
  patch = <S extends z.ZodType>(schema: S, path: string, body: unknown) =>
    this.parsed(schema, "PATCH", path, body);

  accounts = () => this.get(sobraAccounts, "accounts");
  alerts = () => this.get(z.array(sobraAlert), "alerts");
  budgets = () => this.get(sobraBudgets, "budgets");
  categories = () => this.get(z.array(sobraCategory), "categories");
  overview = () => this.get(sobraOverview, "overview");
  recurring = () => this.get(sobraRecurringList, "recurring");
  sync = () => this.post(sobraSyncResult, "accounts/sync");

  payments(
    query: Record<string, string | number> = {},
  ): Promise<SobraPayments> {
    const search = new URLSearchParams(
      Object.entries(query).map(([key, value]) => [key, String(value)]),
    );
    return this.get(sobraPayments, `payments?${search}`);
  }

  /** Every payment a filter covers, page by page. */
  async all(
    query: Record<string, string | number> = { period: "all", flow: "all" },
    limit = 200,
  ): Promise<SobraPayment[]> {
    const found: SobraPayment[] = [];
    for (;;) {
      const page = await this.payments({
        ...query,
        limit,
        offset: found.length,
      });
      found.push(...page.payments);
      if (page.payments.length < limit) return found;
    }
  }

  async category(name: string): Promise<SobraCategory> {
    const found = (await this.categories()).find((item) => item.name === name);
    if (!found) throw new Error(`no category called ${name}`);
    return found;
  }

  async addCategory(name: string): Promise<string> {
    return (await this.post(z.object({ id: z.uuid() }), "categories", { name }))
      .id;
  }

  async addAccount(name: string): Promise<SobraAccount> {
    const { accounts } = await this.post(sobraAccounts, "accounts", { name });
    const found = accounts.find((account) => account.name === name);
    if (!found) throw new Error(`the account ${name} was not added`);
    return found;
  }

  async addBudget(input: {
    name: string;
    limitMinor: number;
    rollover?: SobraRollover;
    categoryIds: string[];
  }) {
    const { budgets } = await this.post(sobraBudgets, "budgets", {
      rollover: "none",
      ...input,
    });
    const found = budgets.find((budget) => budget.name === input.name);
    if (!found) throw new Error(`the budget ${input.name} was not added`);
    return found;
  }

  addPayment(input: {
    shop: string;
    amountMinor: number;
    date?: string;
    accountId?: string;
    categoryId?: string;
    note?: string;
  }): Promise<SobraPayment> {
    return this.post(sobraPayment, "payments", { date: day(), ...input });
  }

  // --- The bank ---

  /** Allows it at the bank and comes back in the browser. */
  async connect(bank: BankName): Promise<string> {
    return comeBack(await this.allow(bank), await this.session());
  }

  /** The cookie of this member's browser. */
  async session(): Promise<string> {
    if (this.browser) return this.browser;
    const response = await reach(
      `${APP}/practice?${new URLSearchParams({ as: this.name })}`,
      { redirect: "manual" },
    );
    const cookie = response.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    if (!cookie) throw new Error(`no session for ${this.name}`);
    this.browser = cookie;
    return cookie;
  }

  /** What clicking Allow does; answers where the bank sends the browser. */
  async allow(bank: BankName): Promise<string> {
    const state = await this.startLink(bank);
    const allowed = await reach(
      `${BANK}/allow?${new URLSearchParams({ state, person: this.name })}`,
      { redirect: "manual" },
    );
    const back = allowed.headers.get("location");
    if (allowed.status !== 302 || !back) {
      throw new Error(`the practice bank answered ${allowed.status}`);
    }
    return back;
  }

  async startLink(bank: BankName): Promise<string> {
    const { url } = await this.post(sobraConnectResult, "connections", {
      bank,
      country: "PT",
    });
    const state = new URL(url).searchParams.get("state");
    if (!state) throw new Error(`no state in ${url}`);
    return state;
  }

  async lever(what: string, body: Record<string, unknown> = {}) {
    const response = await reach(`${BANK}/practice/${what}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ person: this.name, ...body }),
    });
    if (!response.ok) throw new Error(`lever ${what}: ${response.status}`);
  }

  pay(
    kind: "current" | "savings" | "savings2" | "nordic",
    cents: number,
    text: string,
    ago = 0,
  ) {
    return this.lever("pay", { kind, cents, text, daysAgo: ago });
  }

  /** A member cannot be deleted, so this leaves an empty one that shares nothing. */
  async empty(): Promise<number> {
    if ((await this.call("GET", "me")).status !== 200) return 0;
    for (const { id } of (await this.budgets()).budgets) {
      await this.call("DELETE", `budgets/${id}`);
    }
    for (const { id } of (await this.accounts()).connections) {
      await this.call("DELETE", `connections/${id}?forget=1`);
    }
    for (const { id } of (await this.accounts()).accounts) {
      await this.call("DELETE", `accounts/${id}`);
    }
    for (const { id } of (await this.recurring()).items) {
      await this.call("DELETE", `recurring/${id}`);
    }
    await this.call("PATCH", "me", { shareLeft: false });
    return (await this.payments({ period: "all", flow: "all" })).count;
  }

  /** Waits out the work that goes on after a sync has answered. */
  async settle(t: Section, when: string): Promise<SobraPayment[]> {
    let last = "";
    let since = Date.now();
    let repeats = 0;
    let waiting = "";
    let payments: SobraPayment[] = [];
    const settled = await eventually(async () => {
      const accounts: SobraAccounts = await this.accounts();
      payments = await this.all();
      const [recurring, alerts, categories] = await Promise.all([
        this.recurring(),
        this.alerts(),
        this.categories(),
      ]);
      const now = JSON.stringify([payments, recurring, alerts, categories]);
      if (now !== last) {
        since = Date.now();
        repeats = 0;
      }
      last = now;
      repeats += 1;
      const syncing = accounts.connections.some((item) => item.syncing);
      const unplaced = payments.filter(isSilent);
      waiting = syncing
        ? "still syncing"
        : `${unplaced.length} payments with no category that ask nobody: ${unplaced
            .slice(0, 5)
            .map((item) => item.shop)
            .join(", ")}`;
      return (
        !syncing &&
        unplaced.length === 0 &&
        repeats >= 4 &&
        Date.now() - since > 5_000
      );
    });
    t.check(`everything settles ${when}`, settled, waiting);
    return payments;
  }
}

export function callback(query: Record<string, string>): string {
  return `${APP}/api/bank/callback?${new URLSearchParams(query)}`;
}

/** Opens the callback in a browser; answers what the accounts page is told. */
export async function comeBack(url: string, cookie?: string): Promise<string> {
  const response = await reach(url, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
  });
  const location = response.headers.get("location");
  const to = location ? new URL(location, APP) : null;
  const outcome = to?.searchParams.get("bank");
  const isOurs =
    to?.origin === new URL(APP).origin && to.pathname === "/accounts";
  return isOurs && outcome ? outcome : `${response.status} ${location}`;
}

// --- Reference sums --------------------------------------------------------

/** Neither placed nor asked about, so nobody would ever notice it. */
export function isSilent(item: SobraPayment): boolean {
  return !item.category && !item.toCheck && !item.transfer;
}

/** Spending by definition: money out less refunds, no transfers, no income. */
export function spentOf(
  payments: readonly SobraPayment[],
  incomeId: string,
  period?: { start: string; end: string },
): number {
  // JSON encodes an empty sum as zero. Unary negation would create -0.
  return (
    0 -
    sum(
      payments
        .filter(
          (item) =>
            !item.transfer &&
            !item.excluded &&
            item.category?.id !== incomeId &&
            (!period || (item.date >= period.start && item.date <= period.end)),
        )
        .map((item) => item.baseMinor ?? 0),
    )
  );
}
