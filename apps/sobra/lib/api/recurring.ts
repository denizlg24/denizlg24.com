import type {
  SobraRecurringInput,
  SobraRecurringList,
  SobraRecurringPatch,
} from "@repo/schemas/sobra";
import { and, eq, isNull, max, ne } from "drizzle-orm";
import { db } from "@/db";
import { categories, type MemberRow, payments, recurring } from "@/db/schema";
import { forgetAlerts } from "@/lib/alerts";
import { monthBills, openBook } from "@/lib/book";
import { todaysConverter } from "@/lib/ledger/rates";
import { addDays, todayIn } from "@/lib/money/dates";
import { schedule } from "@/lib/money/plan";
import { nextDate, TIMES_A_YEAR } from "@/lib/money/recurring";
import { Refusal } from "@/lib/session";
import { ownAccount, ownCategory } from "./payments";

export async function listRecurring(
  member: MemberRow,
): Promise<SobraRecurringList> {
  const today = todayIn(member.timezone);
  const [rows, paid, convert, book] = await Promise.all([
    db
      .select({ rule: recurring, category: categories })
      .from(recurring)
      .leftJoin(categories, eq(categories.id, recurring.categoryId))
      .where(
        and(
          eq(recurring.subject, member.subject),
          ne(recurring.status, "dismissed"),
        ),
      ),
    db
      .select({ id: payments.recurringId, date: max(payments.date) })
      .from(payments)
      .where(
        and(eq(payments.subject, member.subject), ne(payments.state, "void")),
      )
      .groupBy(payments.recurringId),
    todaysConverter(member.subject, today),
    openBook(member, 90),
  ]);
  const calendar = schedule(book.occurrences, book.period.start, today);
  const nextOpen = new Map<string, string>();
  for (const slot of calendar) {
    if (slot.date > today && !slot.paymentId && !nextOpen.has(slot.id))
      nextOpen.set(slot.id, slot.date);
  }
  const lastPaid = new Map(paid.map((row) => [row.id, row.date]));
  const items = rows
    .flatMap(({ rule, category }) =>
      rule.status === "dismissed"
        ? []
        : [
            {
              id: rule.id,
              name: rule.name,
              direction: rule.direction,
              amountMinor: rule.amountMinor,
              currency: rule.currency,
              baseMinor: convert(
                rule.amountMinor,
                rule.currency,
                member.currency,
                today,
              ),
              cadence: rule.cadence,
              anchorDate: rule.anchorDate,
              endDate: rule.endDate,
              nextDate:
                rule.status === "active"
                  ? (nextOpen.get(rule.id) ??
                    nextDate(rule, addDays(today, 90)))
                  : null,
              lastPaidDate: lastPaid.get(rule.id) ?? null,
              status: rule.status,
              found: rule.found,
              salary: rule.salary,
              category: category
                ? { id: category.id, name: category.name }
                : null,
              accountId: rule.accountId,
            },
          ],
    )
    .sort(
      (left, right) =>
        (left.nextDate ?? "9999").localeCompare(right.nextDate ?? "9999") ||
        left.name.localeCompare(right.name),
    );
  const monthly = (direction: "out" | "in") =>
    Math.round(
      items.reduce(
        (total, item) =>
          item.status === "active" &&
          (!item.endDate || item.endDate >= today) &&
          item.direction === direction
            ? total + ((item.baseMinor ?? 0) * TIMES_A_YEAR[item.cadence]) / 12
            : total,
        0,
      ),
    );
  return {
    items,
    through: addDays(today, 90),
    schedule: calendar,
    endsOn: book.period.end,
    dueOutMinor: monthBills(book).reduce((sum, b) => sum + b.amountMinor, 0),
    dueInMinor: book.expectedIncomeMinor,
    unconverted: items.filter(
      (item) => item.status === "active" && item.baseMinor === null,
    ).length,
    monthlyOutMinor: monthly("out"),
    monthlyInMinor: monthly("in"),
  };
}

async function checkOwned(
  subject: string,
  input: Pick<SobraRecurringPatch, "accountId" | "categoryId">,
) {
  if (input.accountId) await ownAccount(subject, input.accountId);
  if (input.categoryId) await ownCategory(subject, input.categoryId);
}

export async function addRecurring(
  member: MemberRow,
  input: SobraRecurringInput,
) {
  await checkOwned(member.subject, input);
  await db.insert(recurring).values({
    ...input,
    pricedOn: todayIn(member.timezone),
    subject: member.subject,
    currency: input.currency ?? member.currency,
    status: "active",
  });
}

export async function editRecurring(
  member: MemberRow,
  id: string,
  patch: SobraRecurringPatch,
) {
  const { subject } = member;
  await checkOwned(subject, patch);
  if (Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    // A budget month can only start with one salary.
    if (patch.salary) {
      await tx
        .update(recurring)
        .set({ salary: false })
        .where(eq(recurring.subject, subject));
    }
    const rows = await tx
      .update(recurring)
      .set({
        ...patch,
        ...(patch.status === "dismissed" ? { salary: false } : {}),
        ...(patch.amountMinor === undefined
          ? {}
          : { pricedOn: todayIn(member.timezone) }),
      })
      .where(and(eq(recurring.id, id), eq(recurring.subject, subject)))
      .returning({ id: recurring.id });
    if (rows.length === 0) throw new Refusal(404, "not_found");
  });
}

/** One that was found is only dismissed, or the next sync finds it again. */
export async function removeRecurring(subject: string, id: string) {
  const row = await db.query.recurring.findFirst({
    where: and(eq(recurring.id, id), eq(recurring.subject, subject)),
  });
  if (!row) throw new Refusal(404, "not_found");
  if (row.found || row.shopKey) {
    await db
      .update(recurring)
      .set({ status: "dismissed", salary: false })
      .where(eq(recurring.id, id));
    await db
      .update(payments)
      .set({ recurringId: null })
      .where(eq(payments.recurringId, id));
  } else {
    await db.delete(recurring).where(eq(recurring.id, id));
  }
  await forgetAlerts(subject, id);
}

export async function salaryKnown(subject: string): Promise<boolean> {
  const row = await db.query.recurring.findFirst({
    where: and(
      eq(recurring.subject, subject),
      eq(recurring.salary, true),
      ne(recurring.status, "suggested"),
      isNull(recurring.endDate),
    ),
  });
  return row !== undefined;
}
