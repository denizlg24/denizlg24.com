import type {
  SobraBankAccess,
  SobraBankAccessInput,
  SobraBankAccessRequest,
} from "@repo/schemas/sobra";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { bankAccess, type MemberRow, members } from "@/db/schema";
import { ownerSubject } from "@/lib/config";
import { findMember } from "@/lib/members";
import { Refusal } from "@/lib/session";

/**
 * The bank provider only returns accounts linked to our application there, by
 * their own holder. So each person needs an account at the provider, and the
 * owner shares the application with it, by hand: the provider has no API for it.
 */
export async function bankAccessOf(
  member: MemberRow,
): Promise<SobraBankAccess> {
  const owner = ownerSubject();
  if (member.subject === owner) {
    return { step: "ready", email: null, owner: member.name };
  }
  const [row, keeper] = await Promise.all([
    db.query.bankAccess.findFirst({
      where: eq(bankAccess.subject, member.subject),
    }),
    owner ? findMember(owner) : null,
  ]);
  return {
    step: !row ? "none" : row.sharedAt ? "ready" : "waiting",
    email: row?.email ?? null,
    owner: keeper?.name ?? null,
  };
}

/** Returns whose alerts have changed. */
export async function askForBankAccess(
  member: MemberRow,
  { email }: SobraBankAccessInput,
): Promise<string[]> {
  const owner = ownerSubject();
  if (member.subject === owner) throw new Refusal(409, "owner");
  const held = await db.query.bankAccess.findFirst({
    where: eq(bankAccess.subject, member.subject),
  });
  // The same address again must not take back what is already shared.
  if (held?.email === email) return [];
  const asked = { email, askedAt: new Date(), sharedAt: null };
  await db
    .insert(bankAccess)
    .values({ subject: member.subject, ...asked })
    .onConflictDoUpdate({ target: bankAccess.subject, set: asked });
  return [member.subject, ...(owner ? [owner] : [])];
}

export function requireOwner(member: MemberRow) {
  if (member.subject !== ownerSubject()) throw new Refusal(403, "not_owner");
}

export async function listBankAccess(): Promise<SobraBankAccessRequest[]> {
  const rows = await db
    .select({
      subject: bankAccess.subject,
      name: members.name,
      email: bankAccess.email,
      askedAt: bankAccess.askedAt,
      sharedAt: bankAccess.sharedAt,
    })
    .from(bankAccess)
    .innerJoin(members, eq(members.subject, bankAccess.subject))
    .orderBy(asc(bankAccess.askedAt));
  return rows.map((row) => ({
    ...row,
    askedAt: row.askedAt.toISOString(),
    sharedAt: row.sharedAt?.toISOString() ?? null,
  }));
}

export async function setShared(subject: string, shared: boolean) {
  const rows = await db
    .update(bankAccess)
    .set({ sharedAt: shared ? new Date() : null })
    .where(eq(bankAccess.subject, subject))
    .returning({ subject: bankAccess.subject });
  if (rows.length === 0) throw new Refusal(404, "not_found");
}
