import type { SobraMe, SobraMePatch } from "@repo/schemas/sobra";
import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  alerts,
  budgets,
  type MemberRow,
  members,
  payments,
} from "@/db/schema";
import { ownerSubject } from "@/lib/config";
import { converter } from "@/lib/ledger/rates";
import { todayIn } from "@/lib/money/dates";
import { Refusal } from "@/lib/session";
import { salaryKnown } from "./recurring";

export async function me(member: MemberRow): Promise<SobraMe> {
  const [[unread], known] = await Promise.all([
    db
      .select({ value: count() })
      .from(alerts)
      .where(
        and(
          eq(alerts.subject, member.subject),
          isNull(alerts.readAt),
          isNull(alerts.resolvedAt),
        ),
      ),
    salaryKnown(member.subject),
  ]);
  return {
    subject: member.subject,
    name: member.name,
    owner: member.subject === ownerSubject(),
    currency: member.currency,
    monthStart: member.monthStart,
    salaryKnown: known,
    shareLeft: member.shareLeft,
    notifications: {
      budgets: member.pushBudgets,
      bills: member.pushBills,
      banks: member.pushBanks,
    },
    unreadAlerts: unread?.value ?? 0,
  };
}

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isCurrency(value: string): boolean {
  return Intl.supportedValuesOf("currency").includes(value);
}

/** Limits mean what they meant: €100 does not become ¥100. */
async function inCurrency(member: MemberRow, currency: string) {
  const today = todayIn(member.timezone);
  const [rows, convert] = await Promise.all([
    db.select().from(budgets).where(eq(budgets.subject, member.subject)),
    converter([member.currency, currency], today, today),
  ]);
  return rows.map((row) => {
    const limitMinor = convert(
      row.limitMinor,
      member.currency,
      currency,
      today,
    );
    const openingMinor = convert(
      row.openingMinor,
      member.currency,
      currency,
      today,
    );
    if (limitMinor === null || openingMinor === null) {
      throw new Refusal(503, "rates_unavailable");
    }
    return { id: row.id, limitMinor: Math.max(1, limitMinor), openingMinor };
  });
}

export async function editMe(member: MemberRow, patch: SobraMePatch) {
  const { notifications, ...plain } = patch;
  if (patch.timezone && !isTimezone(patch.timezone)) {
    throw new Refusal(400, "unknown_timezone");
  }
  if (patch.currency && !isCurrency(patch.currency)) {
    throw new Refusal(400, "unknown_currency");
  }
  const set = {
    ...plain,
    ...(notifications?.budgets !== undefined
      ? { pushBudgets: notifications.budgets }
      : {}),
    ...(notifications?.bills !== undefined
      ? { pushBills: notifications.bills }
      : {}),
    ...(notifications?.banks !== undefined
      ? { pushBanks: notifications.banks }
      : {}),
  };
  if (Object.keys(set).length === 0) return;
  const inNewMoney =
    patch.currency && patch.currency !== member.currency
      ? await inCurrency(member, patch.currency)
      : null;
  await db.transaction(async (tx) => {
    await tx
      .update(members)
      .set(set)
      .where(eq(members.subject, member.subject));
    if (inNewMoney) {
      for (const { id, ...amounts } of inNewMoney) {
        await tx.update(budgets).set(amounts).where(eq(budgets.id, id));
      }
      // Every total is in the old currency; settling works them out again.
      await tx
        .update(payments)
        .set({ baseMinor: null })
        .where(eq(payments.subject, member.subject));
    }
  });
}
