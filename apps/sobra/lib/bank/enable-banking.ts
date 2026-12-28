import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import { toMinor } from "@/lib/money/format";
import type { Incoming } from "@/lib/money/ingest";

const JWT_SECONDS = 300;
const TIMEOUT_MS = 45_000;
const MAX_ACCESS_SECONDS = 180 * 24 * 60 * 60;

// Absent fields arrive as null.
const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || null);

const amount = z.object({
  currency: z.string().transform((value) => value.toUpperCase()),
  amount: z.string(),
});

const party = z.object({ name: text }).nullish();

const bankSchema = z.object({
  name: z.string(),
  country: z.string(),
  logo: text,
  maximum_consent_validity: z.number().int().positive(),
});

const sessionSchema = z.object({
  session_id: z.string(),
  accounts: z.array(
    z.object({
      uid: z.string(),
      identification_hash: z.string(),
      name: text,
      details: text,
      product: text,
      currency: text,
    }),
  ),
});

const transactionSchema = z.object({
  entry_reference: text,
  transaction_id: text,
  transaction_amount: amount,
  credit_debit_indicator: z.enum(["CRDT", "DBIT"]),
  status: z.string(),
  booking_date: text,
  value_date: text,
  transaction_date: text,
  remittance_information: z.array(z.string()).nullish(),
  creditor: party,
  debtor: party,
  bank_transaction_code: z.object({ description: text }).nullish(),
  note: text,
});

export class BankError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "BankError";
  }

  /** The member has to sign in at the bank again. */
  get accessEnded(): boolean {
    // Not a bare 401: that is this server's own key being refused, and nobody
    // should have to sign in at their bank again over it.
    return /(EXPIRED|CLOSED|REVOKED|INVALID)_SESSION|SESSION_(EXPIRED|CLOSED|REVOKED)/.test(
      this.code ?? "",
    );
  }

  get rateLimited(): boolean {
    return this.status === 429;
  }
}

/** Who is in front of the screen; banks allow more while someone is. */
export interface Attended {
  ip: string;
  userAgent: string;
}

function credentials() {
  const applicationId = process.env.ENABLE_BANKING_APPLICATION_ID?.trim();
  const key = process.env.ENABLE_BANKING_PRIVATE_KEY_B64?.trim();
  return applicationId && key
    ? { applicationId, pem: Buffer.from(key, "base64").toString("utf8") }
    : null;
}

export function banksConfigured(): boolean {
  return credentials() !== null;
}

let cached: { token: string; until: number } | null = null;

async function token(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.until - now > 30) return cached.token;
  const held = credentials();
  if (!held) throw new Error("Enable Banking is not configured");
  const signed = await new SignJWT({})
    .setProtectedHeader({ typ: "JWT", alg: "RS256", kid: held.applicationId })
    .setIssuer("enablebanking.com")
    .setAudience("api.enablebanking.com")
    .setIssuedAt(now)
    .setExpirationTime(now + JWT_SECONDS)
    .sign(await importPKCS8(held.pem, "RS256"));
  cached = { token: signed, until: now + JWT_SECONDS };
  return signed;
}

async function call<S extends z.ZodType>(
  path: string,
  schema: S,
  options: {
    body?: object;
    method?: "DELETE";
    attended?: Attended | null;
  } = {},
): Promise<z.infer<S>> {
  const base =
    process.env.ENABLE_BANKING_API_URL ?? "https://api.enablebanking.com";
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      accept: "application/json",
      authorization: `Bearer ${await token()}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.attended
        ? {
            "Psu-Ip-Address": options.attended.ip,
            "Psu-User-Agent": options.attended.userAgent,
          }
        : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const refusal = z
      .object({ message: text, error: text, code: z.unknown() })
      .partial()
      .safeParse(body).data;
    const code = refusal?.error ?? refusal?.code;
    throw new BankError(
      refusal?.message ?? `Enable Banking answered ${response.status}`,
      response.status,
      typeof code === "string" ? code : null,
    );
  }
  return schema.parse(body);
}

export interface Bank {
  name: string;
  country: string;
  logoUrl: string | null;
  accessSeconds: number;
}

export async function listBanks(country: string): Promise<Bank[]> {
  const { aspsps } = await call(
    `/aspsps?country=${encodeURIComponent(country)}&psu_type=personal`,
    z.object({ aspsps: z.array(bankSchema) }),
  );
  return aspsps
    .filter((bank) => bank.country.toUpperCase() === country)
    .map((bank) => ({
      name: bank.name,
      country: bank.country.toUpperCase(),
      logoUrl: bank.logo,
      accessSeconds: Math.min(
        bank.maximum_consent_validity,
        MAX_ACCESS_SECONDS,
      ),
    }));
}

export async function beginLink(input: {
  bank: string;
  country: string;
  accessUntil: Date;
  state: string;
  redirectUrl: string;
}): Promise<string> {
  const { url } = await call("/auth", z.object({ url: z.url() }), {
    body: {
      access: {
        balances: true,
        transactions: true,
        valid_until: input.accessUntil.toISOString(),
      },
      aspsp: { name: input.bank, country: input.country },
      state: input.state,
      redirect_url: input.redirectUrl,
      psu_type: "personal",
    },
  });
  return url;
}

export interface LinkedAccount {
  ref: string;
  identity: string;
  name: string | null;
  currency: string;
}

export async function completeLink(
  code: string,
): Promise<{ session: string; accounts: LinkedAccount[] }> {
  const session = await call("/sessions", sessionSchema, { body: { code } });
  return {
    session: session.session_id,
    accounts: session.accounts.map((account) => ({
      ref: account.uid,
      identity: account.identification_hash,
      name: account.product ?? account.details ?? account.name,
      currency: (account.currency ?? "EUR").toUpperCase(),
    })),
  };
}

export async function endSession(session: string): Promise<void> {
  await call(`/sessions/${encodeURIComponent(session)}`, z.unknown(), {
    method: "DELETE",
  });
}

/** Booked first: what the bank itself calls the balance. */
const BALANCE_ORDER = ["CLBD", "ITBD", "CLAV", "ITAV", "XPCD"];

export async function fetchBalance(
  ref: string,
  attended: Attended | null,
): Promise<{ amountMinor: number; currency: string } | null> {
  const { balances } = await call(
    `/accounts/${encodeURIComponent(ref)}/balances`,
    z.object({
      balances: z.array(
        z.object({ balance_amount: amount, balance_type: z.string() }),
      ),
    }),
    { attended },
  );
  const rank = (type: string) => {
    const index = BALANCE_ORDER.indexOf(type);
    return index < 0 ? BALANCE_ORDER.length : index;
  };
  const best = balances.toSorted(
    (left, right) => rank(left.balance_type) - rank(right.balance_type),
  )[0];
  if (!best) return null;
  const { amount: value, currency } = best.balance_amount;
  return { amountMinor: toMinor(value, currency), currency };
}

function toIncoming(row: z.infer<typeof transactionSchema>): Incoming | null {
  if (row.status === "CNCL" || row.status === "RJCT") return null;
  const date = row.booking_date ?? row.value_date ?? row.transaction_date;
  if (!date) return null;
  const { currency } = row.transaction_amount;
  const size = Math.abs(toMinor(row.transaction_amount.amount, currency));
  const out = row.credit_debit_indicator === "DBIT";
  const named = (out ? row.creditor : row.debtor)?.name ?? null;
  const words = [
    ...(row.remittance_information ?? []).map((line) => line.trim()),
    row.note,
  ].filter((line): line is string => Boolean(line));
  const detail =
    [...new Set(words)].join(" ") ||
    named ||
    row.bank_transaction_code?.description ||
    "Payment";
  return {
    providerId: row.transaction_id ?? row.entry_reference,
    state: row.status === "BOOK" ? "booked" : "pending",
    date,
    amountMinor: out ? -size : size,
    currency,
    party: named,
    detail,
  };
}

const MAX_PAGES = 60;

/** Every page from `from` on, or as far back as the bank goes. */
export async function fetchTransactions(input: {
  ref: string;
  from: string | null;
  attended: Attended | null;
}): Promise<Incoming[]> {
  const rows: Incoming[] = [];
  let next: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams(
      input.from ? { date_from: input.from } : { strategy: "longest" },
    );
    if (next) query.set("continuation_key", next);
    const answer: {
      transactions: z.infer<typeof transactionSchema>[];
      continuation_key: string | null;
    } = await call(
      `/accounts/${encodeURIComponent(input.ref)}/transactions?${query}`,
      z.object({
        transactions: z.array(transactionSchema),
        continuation_key: text,
      }),
      { attended: input.attended },
    );
    rows.push(
      ...answer.transactions.flatMap((row) => {
        const incoming = toIncoming(row);
        return incoming && incoming.amountMinor !== 0 ? [incoming] : [];
      }),
    );
    next = answer.continuation_key;
    if (!next) return rows;
  }
  throw new Error("The bank never stopped paging");
}
