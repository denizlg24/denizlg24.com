import { and, eq, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  alerts,
  bankAccess,
  connections,
  type MemberRow,
  members,
} from "@/db/schema";
import { type Book, budgetStatuses, openBook } from "@/lib/book";
import { ownerSubject } from "@/lib/config";
import { type AlertDraft, deriveAlerts } from "@/lib/money/alerts";
import { todayIn } from "@/lib/money/dates";
import { deliver } from "@/lib/push/deliver";

/** Bills settled by a payment, with what the one before it cost. */
function paidBills(book: Book) {
  const byRule = Map.groupBy(
    book.occurrences.filter((slot) => slot.rule.direction === "out"),
    (slot) => slot.rule.id,
  );
  return [...byRule.values()].flatMap((slots) => {
    const paid = slots.flatMap((slot) =>
      slot.paid ? [{ rule: slot.rule, payment: slot.paid }] : [],
    );
    const last = paid.at(-1);
    const before = paid.at(-2);
    if (!last || !before) return [];
    if (last.payment.currency !== before.payment.currency) return [];
    return [
      {
        paymentId: last.payment.id,
        recurringId: last.rule.id,
        name: last.rule.name,
        date: last.payment.date,
        amountMinor: Math.abs(last.payment.amountMinor),
        usualMinor: Math.abs(before.payment.amountMinor),
        currency: last.payment.currency,
      },
    ];
  });
}

async function save(subject: string, drafts: AlertDraft[]) {
  for (const draft of drafts) {
    await db
      .insert(alerts)
      .values({ subject, ...draft })
      .onConflictDoUpdate({
        target: [alerts.subject, alerts.key],
        set: {
          kind: draft.kind,
          severity: draft.severity,
          title: draft.title,
          body: draft.body,
          href: draft.href,
          resolvedAt: null,
          // Worse than when it was read: worth seeing again.
          readAt: sql`case when ${draft.severity} > ${alerts.severity} then null else ${alerts.readAt} end`,
          updatedAt: new Date(),
        },
        setWhere: or(
          sql`${alerts.title} <> ${draft.title}`,
          sql`${alerts.body} <> ${draft.body}`,
          sql`${alerts.severity} <> ${draft.severity}`,
          sql`${alerts.resolvedAt} is not null`,
        ),
      });
  }
  const keys = drafts.map((draft) => draft.key);
  await db
    .update(alerts)
    .set({ resolvedAt: new Date() })
    .where(
      and(
        eq(alerts.subject, subject),
        isNull(alerts.resolvedAt),
        keys.length > 0 ? notInArray(alerts.key, keys) : undefined,
      ),
    );
}

/** The owner's list of people to share the bank application with. */
async function accessRequests(member: MemberRow) {
  if (member.subject !== ownerSubject()) return [];
  const rows = await db
    .select({
      subject: bankAccess.subject,
      name: members.name,
      email: bankAccess.email,
      askedAt: bankAccess.askedAt,
    })
    .from(bankAccess)
    .innerJoin(members, eq(members.subject, bankAccess.subject))
    .where(isNull(bankAccess.sharedAt));
  return rows.map((row) => ({ ...row, askedAt: row.askedAt.toISOString() }));
}

export async function refreshAlerts(member: MemberRow) {
  const book = await openBook(member);
  const [banks, access, requests] = await Promise.all([
    db
      .select()
      .from(connections)
      .where(eq(connections.subject, member.subject)),
    db.query.bankAccess.findFirst({
      where: eq(bankAccess.subject, member.subject),
    }),
    accessRequests(member),
  ]);
  await save(
    member.subject,
    deriveAlerts({
      today: book.today,
      currency: member.currency,
      period: book.period,
      budgets: budgetStatuses(book),
      bills: book.bills.map((bill) => ({
        recurringId: bill.recurringId,
        name: bill.name,
        date: bill.date,
        amountMinor: bill.ownMinor,
        currency: bill.currency,
      })),
      paid: paidBills(book),
      banks: banks.map((bank) => ({
        id: bank.id,
        bank: bank.bank,
        accessUntil: bank.accessUntil
          ? todayIn(member.timezone, bank.accessUntil)
          : null,
        expired: bank.status === "expired",
      })),
      bankReady: Boolean(access?.sharedAt) && banks.length === 0,
      requests,
    }),
  );
  await deliver(member);
}

export async function listAlerts(subject: string) {
  return db
    .select()
    .from(alerts)
    .where(eq(alerts.subject, subject))
    .orderBy(sql`${alerts.createdAt} desc`)
    .limit(60);
}

export async function markRead(subject: string, ids: string[] | null) {
  await db
    .update(alerts)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(alerts.subject, subject),
        isNull(alerts.readAt),
        ids ? inArray(alerts.id, ids) : undefined,
      ),
    );
}

/** What it was about is gone, so there is nothing left to open. */
export async function forgetAlerts(subject: string, about: string) {
  await db
    .delete(alerts)
    .where(
      and(
        eq(alerts.subject, subject),
        sql`${alerts.key} like ${`%:${about}:%`}`,
      ),
    );
}

const KEEP_MONTHS = 6;

export async function pruneAlerts() {
  const before = new Date();
  before.setUTCMonth(before.getUTCMonth() - KEEP_MONTHS);
  await db.delete(alerts).where(lt(alerts.updatedAt, before));
}
