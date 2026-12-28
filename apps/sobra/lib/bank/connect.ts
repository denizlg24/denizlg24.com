import { randomBytes } from "node:crypto";
import type { SobraBankOption, SobraConnectInput } from "@repo/schemas/sobra";
import { and, eq, gt, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, connections, links } from "@/db/schema";
import { publicUrl } from "@/lib/config";
import { reason } from "@/lib/log";
import { addDays } from "@/lib/money/dates";
import { digest, open, seal } from "@/lib/secrets";
import {
  type Bank,
  beginLink,
  completeLink,
  endSession,
  listBanks,
} from "./enable-banking";
import { LOOK_BACK_DAYS } from "./sync";

const LINK_MINUTES = 20;
const LIST_HOURS = 12;
const DAY_SECONDS = 24 * 60 * 60;

const lists = new Map<string, { banks: Bank[]; until: number }>();

async function banksIn(country: string): Promise<Bank[]> {
  const held = lists.get(country);
  if (held && held.until > Date.now()) return held.banks;
  const banks = await listBanks(country);
  lists.set(country, {
    banks,
    until: Date.now() + LIST_HOURS * 60 * 60 * 1000,
  });
  return banks;
}

export async function bankOptions(country: string): Promise<SobraBankOption[]> {
  return (await banksIn(country))
    .map((bank) => ({
      name: bank.name,
      country: bank.country,
      logoUrl: bank.logoUrl,
      accessDays: Math.floor(bank.accessSeconds / DAY_SECONDS),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function callbackUrl(): string {
  return `${publicUrl()}/api/bank/callback`;
}

/** The bank's own sign-in page. Null when it is not on the list. */
export async function startLink(
  subject: string,
  input: SobraConnectInput,
): Promise<string | null> {
  const bank = (await banksIn(input.country)).find(
    (option) => option.name === input.bank,
  );
  if (!bank) return null;
  const state = randomBytes(32).toString("base64url");
  const accessUntil = new Date(Date.now() + bank.accessSeconds * 1000);
  const url = await beginLink({
    bank: bank.name,
    country: bank.country,
    accessUntil,
    state,
    redirectUrl: callbackUrl(),
  });
  await db.delete(links).where(lt(links.expiresAt, new Date()));
  await db.insert(links).values({
    stateHash: digest(state),
    subject,
    bank: bank.name,
    country: bank.country,
    logoUrl: bank.logoUrl,
    accessUntil,
    expiresAt: new Date(Date.now() + LINK_MINUTES * 60 * 1000),
  });
  return url;
}

export async function findLink(state: string) {
  const link = await db.query.links.findFirst({
    where: and(
      eq(links.stateHash, digest(state)),
      gt(links.expiresAt, new Date()),
    ),
  });
  return link ?? null;
}

export async function dropLink(stateHash: string) {
  await db.delete(links).where(eq(links.stateHash, stateHash));
}

export class NoAccountsError extends Error {}

/**
 * Turns the bank's code into a connection. An account already known (by the
 * bank's own hash of it) is moved onto the new session with its history, so
 * renewing access never starts a second copy.
 */
export async function finishLink(
  link: typeof links.$inferSelect,
  code: string,
): Promise<string> {
  const linked = await completeLink(code);
  if (linked.accounts.length === 0) throw new NoAccountsError();

  const lapsed = addDays(
    new Date().toISOString().slice(0, 10),
    -LOOK_BACK_DAYS,
  );
  const { connectionId, replaced } = await db.transaction(async (tx) => {
    // One sign-in, one connection, however often the callback is opened.
    const [taken] = await tx
      .delete(links)
      .where(eq(links.stateHash, link.stateHash))
      .returning();
    if (!taken) throw new Error("link_used");
    const [connection] = await tx
      .insert(connections)
      .values({
        subject: link.subject,
        bank: link.bank,
        country: link.country,
        logoUrl: link.logoUrl,
        session: seal(linked.session),
        accessUntil: link.accessUntil,
      })
      .returning({ id: connections.id });
    if (!connection) throw new Error("connection_missing");

    for (const account of linked.accounts) {
      await tx
        .insert(accounts)
        .values({
          subject: link.subject,
          connectionId: connection.id,
          providerRef: account.ref,
          identity: account.identity,
          name: account.name ?? link.bank,
          currency: account.currency,
        })
        .onConflictDoUpdate({
          target: [accounts.subject, accounts.identity],
          set: {
            connectionId: connection.id,
            providerRef: account.ref,
            // After a long lapse, a sync from where it stopped is refused and
            // one from today leaves a hole: start over instead.
            syncedThrough: sql`case when ${accounts.syncedThrough} < ${lapsed} then null else ${accounts.syncedThrough} end`,
          },
        });
    }

    // Connections left without an account were replaced by this one.
    const mine = await tx
      .select({ id: connections.id, session: connections.session })
      .from(connections)
      .where(eq(connections.subject, link.subject));
    const used = await tx
      .selectDistinct({ id: accounts.connectionId })
      .from(accounts)
      .where(
        and(
          eq(accounts.subject, link.subject),
          isNotNull(accounts.connectionId),
        ),
      );
    const inUse = new Set(used.map((row) => row.id));
    const replaced = mine.filter((row) => !inUse.has(row.id));
    for (const row of replaced) {
      await tx.delete(connections).where(eq(connections.id, row.id));
    }
    return { connectionId: connection.id, replaced };
  });

  await Promise.allSettled(replaced.map((row) => endAtBank(row.session)));
  return connectionId;
}

/** Rejects, never throws: a session sealed with an old secret will not open. */
async function endAtBank(session: string) {
  await endSession(open(session));
}

/** Ends access at the bank. The payments stay unless `forget` says otherwise. */
export async function disconnect(
  subject: string,
  id: string,
  forget: boolean,
): Promise<boolean> {
  const connection = await db.query.connections.findFirst({
    where: and(eq(connections.id, id), eq(connections.subject, subject)),
  });
  if (!connection) return false;
  await db.transaction(async (tx) => {
    if (forget) {
      await tx.delete(accounts).where(eq(accounts.connectionId, id));
    }
    await tx.delete(connections).where(eq(connections.id, id));
  });
  await endAtBank(connection.session).catch((error: unknown) => {
    console.warn("[bank] could not end a session:", reason(error));
  });
  return true;
}
