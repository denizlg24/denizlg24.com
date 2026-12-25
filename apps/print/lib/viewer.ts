import "server-only";

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { db } from "@/db";
import { type MemberRow, members } from "@/db/schema";
import { auth } from "@/lib/auth";
import { devSubject, ownerSubject, publicUrl } from "@/lib/config";

export interface Viewer {
  subject: string;
  name: string;
  owner: boolean;
}

function asViewer({ subject, name }: MemberRow): Viewer {
  return { subject, name, owner: subject === ownerSubject() };
}

async function findMember(subject: string): Promise<Viewer | null> {
  const row = await db.query.members.findFirst({
    where: eq(members.subject, subject),
  });
  return row ? asViewer(row) : null;
}

export async function requireSubject(returnTo: string): Promise<string> {
  await connection();
  return devSubject() ?? (await auth.requireSession(returnTo)).user.id;
}

/** Signed in and named, or sent to whichever step is missing. */
export async function requireViewer(returnTo: string): Promise<Viewer> {
  const viewer = await findMember(await requireSubject(returnTo));
  if (!viewer) redirect(`/welcome?next=${encodeURIComponent(returnTo)}`);
  return viewer;
}

/** For route handlers, which answer 401 instead of redirecting. */
export async function currentViewer(): Promise<Viewer | null> {
  await connection();
  const subject = devSubject() ?? (await auth.getSession())?.user.id;
  return subject ? findMember(subject) : null;
}

export async function saveName(subject: string, name: string): Promise<void> {
  await db
    .insert(members)
    .values({ subject, name })
    .onConflictDoUpdate({ target: members.subject, set: { name } });
}

/** A route handler has no CSRF check of its own, unlike a server action. */
export async function isSameOrigin(): Promise<boolean> {
  return (await headers()).get("origin") === new URL(publicUrl()).origin;
}
