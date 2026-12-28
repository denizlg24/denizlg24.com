import type {
  SobraAccountPatch,
  SobraAccounts,
  SobraConnection,
  SobraSyncResult,
} from "@repo/schemas/sobra";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  type ConnectionRow,
  connections,
  type MemberRow,
} from "@/db/schema";
import { type Attended, banksConfigured } from "@/lib/bank/enable-banking";
import { isBusy, whileBusy } from "@/lib/busy";
import { todaysConverter } from "@/lib/ledger/rates";
import { todayIn } from "@/lib/money/dates";
import { settle, syncMember } from "@/lib/refresh";
import { Refusal } from "@/lib/session";

const EXPIRING_DAYS = 14;

export function bankState(row: ConnectionRow): SobraConnection["status"] {
  const left = row.accessUntil
    ? row.accessUntil.getTime() - Date.now()
    : Number.POSITIVE_INFINITY;
  if (row.status === "expired" || left <= 0) return "expired";
  if (left <= EXPIRING_DAYS * 24 * 60 * 60 * 1000) return "expiring";
  return row.status;
}

export async function listAccounts(member: MemberRow): Promise<SobraAccounts> {
  const today = todayIn(member.timezone);
  const [banks, held, convert] = await Promise.all([
    db
      .select()
      .from(connections)
      .where(eq(connections.subject, member.subject))
      .orderBy(connections.createdAt),
    db
      .select()
      .from(accounts)
      .where(eq(accounts.subject, member.subject))
      .orderBy(accounts.createdAt, accounts.id),
    todaysConverter(member.subject, today),
  ]);
  const list = held.map((account) => ({
    id: account.id,
    name: account.name,
    currency: account.currency,
    balanceMinor: account.balanceMinor,
    balanceAt: account.balanceAt?.toISOString() ?? null,
    baseMinor:
      account.balanceMinor === null
        ? null
        : convert(
            account.balanceMinor,
            account.currency,
            member.currency,
            today,
          ),
    connectionId: account.connectionId,
    shared: account.shared,
    hidden: account.hidden,
  }));
  return {
    connections: banks.map((bank) => ({
      id: bank.id,
      bank: bank.bank,
      country: bank.country,
      logoUrl: bank.logoUrl,
      status: bankState(bank),
      accessUntil: bank.accessUntil?.toISOString() ?? null,
      syncedAt: bank.syncedAt?.toISOString() ?? null,
      syncing: bank.syncingSince !== null || isBusy(member.subject),
    })),
    accounts: list,
    totalMinor: list.reduce(
      (total, account) =>
        account.hidden ? total : total + (account.baseMinor ?? 0),
      0,
    ),
    canConnect: banksConfigured(),
  };
}

export async function editAccount(
  subject: string,
  id: string,
  patch: SobraAccountPatch,
) {
  if (Object.keys(patch).length === 0) return;
  const rows = await db
    .update(accounts)
    .set(patch)
    .where(and(eq(accounts.id, id), eq(accounts.subject, subject)))
    .returning({ id: accounts.id });
  if (rows.length === 0) throw new Refusal(404, "not_found");
}

/** Only an account of the member's own making; a bank's goes with its bank. */
export async function removeAccount(subject: string, id: string) {
  const row = await db.query.accounts.findFirst({
    where: and(eq(accounts.id, id), eq(accounts.subject, subject)),
  });
  if (!row) throw new Refusal(404, "not_found");
  if (row.connectionId) throw new Refusal(409, "connected");
  await db.delete(accounts).where(eq(accounts.id, id));
}

export async function syncNow(
  member: MemberRow,
  attended: Attended,
): Promise<SobraSyncResult> {
  const outcomes = await whileBusy(member.subject, async () => {
    const synced = await syncMember(member, attended);
    await settle(member.subject);
    return synced;
  });
  const having = (...statuses: string[]) =>
    outcomes.filter((outcome) => statuses.includes(outcome.status)).length;
  return {
    synced: having("synced"),
    waiting: having("waiting", "busy"),
    failed: having("failed", "expired"),
    added: outcomes.reduce((total, outcome) => total + outcome.added, 0),
  };
}
