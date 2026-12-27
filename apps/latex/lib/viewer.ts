import "server-only";

import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { db } from "@/db";
import { people } from "@/db/schema";
import { auth } from "@/lib/auth";
import { practiceSignIn } from "@/lib/config";
import { PRACTICE_COOKIE, practiceSubject } from "@/lib/practice";

export interface Viewer {
  id: string;
  name: string;
}

export const currentSubject = cache(async (): Promise<string | null> => {
  await connection();
  if (practiceSignIn())
    return practiceSubject((await cookies()).get(PRACTICE_COOKIE)?.value);
  return (await auth.getSession())?.user.id ?? null;
});

export const currentViewer = cache(async (): Promise<Viewer | null> => {
  const id = await currentSubject();
  if (!id) return null;
  const [row] = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(eq(people.id, id));
  return row ?? null;
});

export const signInUrl = (returnTo: string): string =>
  practiceSignIn()
    ? `/practice?returnTo=${encodeURIComponent(returnTo)}`
    : auth.loginUrl(returnTo);

export const signOutUrl = (): string =>
  practiceSignIn() ? "/practice?out=1" : auth.logoutUrl();

/** Signed in, and null when they have not said what to be called yet. */
export async function requireViewer(returnTo: string): Promise<Viewer | null> {
  const subject = await currentSubject();
  if (!subject) redirect(signInUrl(returnTo));
  return currentViewer();
}

export async function saveName(id: string, name: string): Promise<void> {
  await db
    .insert(people)
    .values({ id, name })
    .onConflictDoUpdate({ target: people.id, set: { name } });
}
