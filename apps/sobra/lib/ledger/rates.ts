import { and, asc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { accounts, members, payments, rates, recurring } from "@/db/schema";
import { reason } from "@/lib/log";
import { addDays } from "@/lib/money/dates";
import { minorDigits } from "@/lib/money/format";

const answerSchema = z.object({
  rates: z.record(z.string(), z.record(z.string(), z.number().positive())),
});

/** The ECB skips weekends and holidays; a rate serves the days after it. */
const RATE_LASTS_DAYS = 7;

async function fetchRates(currencies: string[], from: string, to: string) {
  const query = new URLSearchParams({
    base: "EUR",
    symbols: currencies.join(","),
  });
  const response = await fetch(
    `https://api.frankfurter.dev/v1/${from}..${to}?${query}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  if (!response.ok) throw new Error(`Rates answered ${response.status}`);
  const rows = Object.entries(
    answerSchema.parse(await response.json()).rates,
  ).flatMap(([date, day]) =>
    Object.entries(day).map(([currency, perEuro]) => ({
      date,
      currency,
      perEuro,
    })),
  );
  if (rows.length > 0) {
    await db.insert(rates).values(rows).onConflictDoNothing();
  }
}

export type Convert = (
  amountMinor: number,
  from: string,
  to: string,
  date: string,
) => number | null;

const lastTried = new Map<string, number>();
const RETRY_MS = 60 * 60 * 1000;

/** Loads what is stored and fetches what is missing for the span, at most hourly. */
export async function converter(
  currencies: readonly string[],
  from: string,
  to: string,
): Promise<Convert> {
  const wanted = [...new Set(currencies)].filter((code) => code !== "EUR");
  const start = addDays(from, -RATE_LASTS_DAYS);
  const load = () =>
    wanted.length === 0
      ? Promise.resolve([])
      : db
          .select()
          .from(rates)
          .where(
            and(
              inArray(rates.currency, wanted),
              gte(rates.date, start),
              lte(rates.date, to),
            ),
          )
          .orderBy(asc(rates.date));
  let rows = await load();
  const missing = wanted.filter((code) => {
    const held = rows.filter((row) => row.currency === code);
    const first = held[0]?.date;
    const last = held.at(-1)?.date;
    return (
      !first ||
      !last ||
      first > addDays(start, RATE_LASTS_DAYS) ||
      last < addDays(to, -4)
    );
  });
  const attempt = `${missing.join(",")}:${start}:${to}`;
  if (
    missing.length > 0 &&
    Date.now() - (lastTried.get(attempt) ?? 0) > RETRY_MS
  ) {
    lastTried.set(attempt, Date.now());
    try {
      await fetchRates(missing, start, to);
      rows = await load();
    } catch (error) {
      console.warn("[rates] not refreshed:", reason(error));
    }
  }

  const perEuro = (currency: string, date: string): number | null => {
    if (currency === "EUR") return 1;
    const row = rows.findLast(
      (rate) => rate.currency === currency && rate.date <= date,
    );
    return row && row.date >= addDays(date, -RATE_LASTS_DAYS)
      ? row.perEuro
      : null;
  };
  return (amountMinor, source, target, date) => {
    if (source === target) return amountMinor;
    const out = perEuro(source, date);
    const into = perEuro(target, date);
    if (out === null || into === null) return null;
    const scale = 10 ** (minorDigits(target) - minorDigits(source));
    return Math.round((amountMinor / out) * into * scale);
  };
}

/** Gives every payment still without one its value in the member's currency. */
export async function fillBase(subject: string, today: string) {
  const member = await db.query.members.findFirst({
    where: eq(members.subject, subject),
  });
  if (!member) return;
  await db
    .update(payments)
    .set({ baseMinor: payments.amountMinor })
    .where(
      and(
        eq(payments.subject, subject),
        isNull(payments.baseMinor),
        eq(payments.currency, member.currency),
        sql`exists (select 1 from ${members} where ${members.subject} = ${subject} and ${members.currency} = ${payments.currency})`,
      ),
    );
  const rows = await db
    .select({
      id: payments.id,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
      date: payments.date,
    })
    .from(payments)
    .where(
      and(
        eq(payments.subject, subject),
        isNull(payments.baseMinor),
        ne(payments.currency, member.currency),
      ),
    )
    .orderBy(asc(payments.date));
  const first = rows[0];
  if (!first) return;
  const convert = await converter(
    [member.currency, ...rows.map((row) => row.currency)],
    first.date,
    today,
  );
  await db.transaction(async (tx) => {
    // Held against a change of currency, which would leave these in the old one.
    const [now] = await tx
      .select({ currency: members.currency })
      .from(members)
      .where(eq(members.subject, subject))
      .for("share");
    if (now?.currency !== member.currency) return;
    for (const row of rows) {
      // A pending payment can be dated ahead; today's rate is the nearest there is.
      const baseMinor = convert(
        row.amountMinor,
        row.currency,
        member.currency,
        row.date > today ? today : row.date,
      );
      if (baseMinor === null) continue;
      await tx
        .update(payments)
        .set({ baseMinor })
        .where(
          and(
            eq(payments.id, row.id),
            eq(payments.amountMinor, row.amountMinor),
            eq(payments.date, row.date),
          ),
        );
    }
  });
}

/** Today's rates for balances and bills, which are not tied to a payment. */
export async function todaysConverter(subject: string, today: string) {
  const [held, ruled, member] = await Promise.all([
    db
      .selectDistinct({ currency: accounts.currency })
      .from(accounts)
      .where(eq(accounts.subject, subject)),
    db
      .selectDistinct({ currency: recurring.currency })
      .from(recurring)
      .where(eq(recurring.subject, subject)),
    db.query.members.findFirst({ where: eq(members.subject, subject) }),
  ]);
  return converter(
    [
      member?.currency ?? "EUR",
      ...held.map((row) => row.currency),
      ...ruled.map((row) => row.currency),
    ],
    today,
    today,
  );
}
