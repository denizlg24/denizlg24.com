/**
 * A pretend Enable Banking on :3019, close enough that the app runs its real
 * bank client against it: signed requests, a sign-in page, paging, holds that
 * book later, references that change overnight, ended sessions.
 *
 * Anything can be nudged with POST /practice/<what>: see `controls`.
 */
import { createHash } from "node:crypto";

const PORT = Number(process.env.PRACTICE_BANK_PORT ?? 3019);
const PAGE = 60;
const MONTHS = 7;

interface Movement {
  ref: string;
  date: string;
  cents: number;
  who: string | null;
  text: string[];
  pending: boolean;
  currency: string;
}

interface Session {
  id: string;
  bank: string;
  person: string;
  ended: boolean;
}

const BANKS = [
  { name: "Practice Bank", days: 180 },
  { name: "Practice Savings", days: 90 },
  { name: "Practice Nordic", days: 180 },
  { name: "Practice Empty", days: 180 },
];

const codes = new Map<string, { bank: string; person: string }>();
const sessions = new Map<string, Session>();
const extra = new Map<string, Movement[]>();
interface Levers {
  refsChange: boolean;
  booked: boolean;
  limited: boolean;
}
const levers = new Map<string, Levers>();
function leversOf(person: string): Levers {
  const held = levers.get(person) ?? {
    refsChange: false,
    booked: false,
    limited: false,
  };
  levers.set(person, held);
  return held;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** The same person always has the same history. */
function dice(seed: string) {
  let value = Number.parseInt(hash(seed).slice(0, 8), 16);
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

const HABITS: [string, number, number, number][] = [
  // text, chance a day, least and most cents
  ["COMPRA 4821 PINGO DOCE LISBOA CONTACTLESS", 0.24, 850, 4800],
  ["COMPRA 4821 CONTINENTE BOM DIA LISBOA", 0.12, 1200, 6900],
  ["COMPRA 4821 LIDL247LISBOA", 0.1, 900, 4200],
  ["COMPRA 4821 PADARIA PORTUGUESA", 0.22, 180, 650],
  ["COMPRA 4821 UBER *EATS HELP.UBER.COM", 0.08, 1100, 2900],
  ["COMPRA 4821 CERVEJARIA RAMIRO", 0.04, 2400, 6200],
  ["COMPRA 4821 GALP A5 OEIRAS", 0.07, 2500, 6000],
  ["COMPRA 4821 METROPOLITANO LISBOA", 0.1, 180, 1000],
  ["COMPRA 4821 FARMACIA CENTRAL", 0.05, 450, 2600],
  ["COMPRA 4821 ZARA PORTUGAL", 0.03, 1999, 7900],
  ["COMPRA 4821 FNAC CHIADO", 0.02, 1200, 8900],
  ["COMPRA 4821 CINEMAS NOS AMOREIRAS", 0.03, 750, 2200],
];

function currentAccount(person: string): Movement[] {
  const roll = dice(`${person}:current`);
  const { booked } = leversOf(person);
  const rows: Movement[] = [];
  const add = (
    date: string,
    cents: number,
    text: string,
    who: string | null = null,
  ) =>
    rows.push({
      ref: hash(`${person}${date}${cents}${text}${rows.length}`).slice(0, 16),
      date,
      cents,
      who,
      text: [text],
      pending: false,
      currency: "EUR",
    });
  const today = day(0);
  for (let offset = -MONTHS * 30; offset <= 0; offset += 1) {
    const date = day(offset);
    const dayOfMonth = Number(date.slice(8));
    const ago = -offset;
    if (dayOfMonth === 28) {
      const reference = Math.floor(roll() * 1e8);
      add(date, 1_850_00, `TRF IMED DE ACME LDA R${reference}`, "ACME LDA");
    }
    if (dayOfMonth === 1)
      add(date, -650_00, "DD RENDA CASA", "Imobiliária Sol");
    if (dayOfMonth === 3) add(date, -150_00, "TRF PARA CONTA POUPANCA");
    if (dayOfMonth === 5) add(date, -34_90, "DD 88120 VODAFONE PORTUGAL");
    if (dayOfMonth === 8)
      add(date, -Math.round(4600 + roll() * 700), "DD EDP COMERCIAL");
    if (dayOfMonth === 14)
      add(date, ago < 30 ? -15_99 : -12_99, "NETFLIX.COM 4029357733");
    if (dayOfMonth === 20) add(date, -29_90, "DD FITNESS HUT");
    for (const [text, chance, least, most] of HABITS) {
      if (roll() < chance)
        add(date, -Math.round(least + roll() * (most - least)), text);
    }
  }
  add(day(-9), -46_00, "COMPRA 4821 CLINICA VETERINARIA PATAS");
  add(day(-11), -38_70, "COMPRA 4821 ZOOPLUS RACAO CAO");
  add(day(-13), -120_00, "TRF COLEGIO SAO JOAO PROPINA DEZEMBRO");
  add(day(-6), -20_00, "MB WAY JOAO M SILVA");
  add(day(-4), -5_90, "COMPRA 4821 CAFE DA ESQUINA");
  add(day(-4), -5_90, "COMPRA 4821 CAFE DA ESQUINA");
  add(day(-3), 24_95, "DEVOLUCAO 4821 ZARA PORTUGAL");
  // Held at one price, booked at another under a new reference.
  rows.push({
    ref: booked ? "booked-hotel" : "",
    date: booked ? today : day(-1),
    cents: booked ? -92_00 : -85_00,
    who: null,
    text: ["COMPRA 4821 HOTEL BAIXA PORTO"],
    pending: !booked,
    currency: "EUR",
  });
  return rows;
}

function savingsAccount(): Movement[] {
  return Array.from({ length: MONTHS * 30 + 1 }, (_, index) => day(-index))
    .filter((date) => date.endsWith("-03"))
    .map((date) => ({
      ref: `in-${date}`,
      date,
      cents: 150_00,
      who: null,
      text: ["TRF DE CONTA ORDENADO"],
      pending: false,
      currency: "EUR",
    }));
}

function nordicAccount(): Movement[] {
  return [
    [-3, -189_50, "Dankort-køb Føtex Lyngby"],
    [-12, -89_00, "REMA1000 VANLØSE"],
    [-15, -349_00, "DSB.DK REJSE"],
    [-40, 2_000_00, "OVERFØRSEL"],
  ].map(([offset, cents, text]) => ({
    ref: `dk-${offset}`,
    date: day(Number(offset)),
    cents: Number(cents),
    who: null,
    text: [String(text)],
    pending: false,
    currency: "DKK",
  }));
}

function accountsOf(session: Session) {
  const account = (kind: string, name: string, currency: string) => ({
    // Changes with each session, as it does at a real bank.
    uid: `${session.id}.${kind}`,
    identification_hash: hash(`${session.bank}:${session.person}:${kind}`),
    name: session.person.toUpperCase(),
    details: null,
    product: name,
    currency,
  });
  switch (session.bank) {
    case "Practice Bank":
      return [
        account("current", "Conta Ordenado", "EUR"),
        account("savings", "Poupança", "EUR"),
      ];
    case "Practice Savings":
      return [account("savings2", "Aforro", "EUR")];
    case "Practice Nordic":
      return [account("nordic", "Lønkonto", "DKK")];
    default:
      return [];
  }
}

function movements(session: Session, kind: string): Movement[] {
  const base =
    kind === "current"
      ? currentAccount(session.person)
      : kind === "nordic"
        ? nordicAccount()
        : kind === "savings"
          ? savingsAccount()
          : [];
  return [...base, ...(extra.get(`${session.person}:${kind}`) ?? [])].sort(
    (left, right) => right.date.localeCompare(left.date),
  );
}

const decimal = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

function wire(row: Movement, refsChange: boolean) {
  const party = row.who ? { name: row.who } : null;
  return {
    entry_reference: row.ref
      ? refsChange
        ? `${row.ref}-again`
        : row.ref
      : null,
    transaction_id: null,
    transaction_amount: { currency: row.currency, amount: decimal(row.cents) },
    credit_debit_indicator: row.cents < 0 ? "DBIT" : "CRDT",
    status: row.pending ? "PDNG" : "BOOK",
    booking_date: row.pending ? null : row.date,
    value_date: row.date,
    transaction_date: null,
    remittance_information: row.text,
    creditor: row.cents < 0 ? party : null,
    debtor: row.cents < 0 ? null : party,
    bank_transaction_code: null,
    note: null,
  };
}

const refuse = (status: number, error: string) =>
  Response.json({ message: error, error, code: status }, { status });

const escape = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (letter) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[letter] ??
      letter,
  );

function signInPage(bank: string, back: string, ref: string): Response {
  const link = (query: string) => {
    const url = new URL(back);
    for (const [key, value] of new URLSearchParams(query)) {
      url.searchParams.set(key, value);
    }
    url.searchParams.set("state", ref);
    return escape(url.toString());
  };
  const people = ["Ada", "Bruno", "Clara"].map((person) => {
    const code = crypto.randomUUID();
    codes.set(code, { bank, person });
    return `<a href="${link(`code=${code}`)}">Allow as ${person}</a>`;
  });
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>${escape(bank)}</title>
<style>body{font:18px system-ui;margin:12vh auto;max-width:22rem;padding:0 1rem}a{display:block;padding:.9rem 0;border-top:1px solid #ccc;color:#004a9f}</style>
<h1>${escape(bank)}</h1><p>Let Sobra read your accounts?</p>${people.join("")}
<a href="${link("error=access_denied")}">Cancel</a>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** Test levers. Each moves one person's bank: `{person}` in the body. */
const personOf = (body: Record<string, unknown>) =>
  String(body.person ?? "Ada");
const controls: Record<string, (body: Record<string, unknown>) => void> = {
  "book-holds": (body) => {
    leversOf(personOf(body)).booked = true;
  },
  "change-references": (body) => {
    leversOf(personOf(body)).refsChange = true;
  },
  limit: (body) => {
    leversOf(personOf(body)).limited = body.on !== false;
  },
  "end-sessions": (body) => {
    for (const session of sessions.values()) {
      if (session.person === personOf(body)) session.ended = true;
    }
  },
  pay: (body) => {
    const key = `${personOf(body)}:${String(body.kind ?? "current")}`;
    const rows = extra.get(key) ?? [];
    rows.push({
      ref: crypto.randomUUID(),
      date: day(Number(body.daysAgo ?? 0) * -1),
      cents: Number(body.cents),
      who: null,
      text: [String(body.text)],
      pending: false,
      currency: String(body.currency ?? "EUR"),
    });
    extra.set(key, rows);
  },
};

const pendingLinks = new Map<string, { bank: string; back: string }>();

Bun.serve({
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const body: Record<string, unknown> =
      request.method === "POST" ? await request.json().catch(() => ({})) : {};

    if (parts[0] === "practice") {
      const control = controls[parts[1] ?? ""];
      if (!control || request.method !== "POST")
        return refuse(404, "NOT_FOUND");
      control(body);
      return Response.json({ ok: true });
    }
    if (parts[0] === "sign-in") {
      const ref = url.searchParams.get("state") ?? "";
      const link = pendingLinks.get(ref);
      return link
        ? signInPage(link.bank, link.back, ref)
        : new Response("This link has been used", { status: 404 });
    }
    if (parts[0] === "allow") {
      // What clicking Allow does, for a script and for any name.
      const ref = url.searchParams.get("state") ?? "";
      const link = pendingLinks.get(ref);
      if (!link) return refuse(404, "NOT_FOUND");
      const code = crypto.randomUUID();
      codes.set(code, {
        bank: link.bank,
        person: url.searchParams.get("person") ?? "Ada",
      });
      const back = new URL(link.back);
      back.searchParams.set("code", code);
      back.searchParams.set("state", ref);
      return Response.redirect(back.toString(), 302);
    }
    const jwt = request.headers.get("authorization")?.split(".") ?? [];
    if (jwt.length !== 3) return refuse(401, "UNAUTHORIZED");

    if (url.pathname === "/aspsps") {
      return Response.json({
        aspsps: BANKS.map((bank) => ({
          name: bank.name,
          country: url.searchParams.get("country") ?? "PT",
          logo: null,
          maximum_consent_validity: bank.days * 86_400,
        })),
      });
    }
    if (url.pathname === "/auth") {
      const {
        aspsp,
        state: ref,
        redirect_url,
      } = body as {
        aspsp: { name: string };
        state: string;
        redirect_url: string;
      };
      pendingLinks.set(ref, { bank: aspsp.name, back: redirect_url });
      const host = request.headers.get("host") ?? `localhost:${PORT}`;
      return Response.json({
        url: `http://${host}/sign-in?state=${encodeURIComponent(ref)}`,
        authorization_id: crypto.randomUUID(),
      });
    }
    if (parts[0] === "sessions" && request.method === "POST") {
      const code = codes.get(String(body.code));
      if (!code) return refuse(400, "WRONG_AUTHORIZATION_CODE");
      codes.delete(String(body.code));
      const session: Session = {
        id: crypto.randomUUID(),
        ended: false,
        ...code,
      };
      sessions.set(session.id, session);
      return Response.json({
        session_id: session.id,
        accounts: accountsOf(session),
        aspsp: { name: code.bank, country: "PT" },
      });
    }
    if (parts[0] === "sessions" && request.method === "DELETE") {
      const session = sessions.get(parts[1] ?? "");
      if (session) session.ended = true;
      return Response.json({ message: "OK" });
    }
    if (parts[0] === "accounts") {
      const [sessionId = "", kind = ""] = (parts[1] ?? "").split(".");
      const session = sessions.get(sessionId);
      if (!session || session.ended) return refuse(401, "EXPIRED_SESSION");
      if (leversOf(session.person).limited)
        return refuse(429, "ASPSP_RATE_LIMIT_EXCEEDED");
      const all = movements(session, kind);
      if (parts[2] === "balances") {
        const total = all.reduce((sum, row) => sum + row.cents, 1_200_00);
        return Response.json({
          balances: [
            {
              balance_amount: {
                currency: all[0]?.currency ?? "EUR",
                amount: `${total < 0 ? "-" : ""}${decimal(total)}`,
              },
              balance_type: "CLBD",
            },
          ],
        });
      }
      const from = url.searchParams.get("date_from") ?? "0000";
      const start = Number(url.searchParams.get("continuation_key") ?? 0);
      const rows = all.filter((row) => row.date >= from);
      return Response.json({
        transactions: rows
          .slice(start, start + PAGE)
          .map((row) => wire(row, leversOf(session.person).refsChange)),
        continuation_key:
          start + PAGE < rows.length ? String(start + PAGE) : null,
      });
    }
    return refuse(404, "NOT_FOUND");
  },
});

console.log(`Practice bank on :${PORT}`);
