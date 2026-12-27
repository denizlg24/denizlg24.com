import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { credentials } from "@/db/schema";
import { HttpError } from "@/lib/http/route";
import { seal, unseal } from "@/lib/secret";
import {
  type CredentialProvider,
  type CredentialStatus,
  providerInfo,
} from "./providers";

const context = (person: string, provider: CredentialProvider) =>
  `credential:${person}:${provider}`;

/** Requests that prove a key works without spending anything on it. */
const PROBES: Record<
  CredentialProvider,
  (key: string) => { url: string; headers: Record<string, string> }
> = {
  gateway: (key) => ({
    url: "https://ai-gateway.vercel.sh/v1/credits",
    headers: { authorization: `Bearer ${key}` },
  }),
  anthropic: (key) => ({
    url: "https://api.anthropic.com/v1/models?limit=1",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
  }),
  openai: (key) => ({
    url: "https://api.openai.com/v1/models",
    headers: { authorization: `Bearer ${key}` },
  }),
  google: (key) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: { "x-goog-api-key": key },
  }),
  mistral: (key) => ({
    url: "https://api.mistral.ai/v1/models",
    headers: { authorization: `Bearer ${key}` },
  }),
  deepseek: (key) => ({
    url: "https://api.deepseek.com/models",
    headers: { authorization: `Bearer ${key}` },
  }),
};

const creditsSchema = z.object({ balance: z.coerce.number() });

/** Throws with what is wrong in the person's terms; returns a note if any. */
async function probe(
  provider: CredentialProvider,
  key: string,
): Promise<string | null> {
  const { name } = providerInfo(provider);
  const { url, headers } = PROBES[provider](key);
  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(502, `${name} did not answer. Try again in a moment.`);
  }
  if ([400, 401, 403].includes(response.status))
    throw new HttpError(
      422,
      `${name} refused this key. Check that all of it was copied and that it has not been revoked.`,
    );
  // The key is good; the account behind it is busy.
  if (response.status === 429) return null;
  if (!response.ok)
    throw new HttpError(502, `${name} answered ${response.status}. Try again.`);
  if (provider !== "gateway") return null;
  const credits = creditsSchema.safeParse(await response.json());
  return credits.success && credits.data.balance <= 0
    ? "The key works, but its Vercel team has no AI Gateway credits left."
    : null;
}

/**
 * Tested before it is stored, so a bad paste never replaces a working key.
 * Only the last four characters are ever sent back.
 */
export async function saveCredential(
  person: string,
  provider: CredentialProvider,
  key: string,
): Promise<{ note: string | null }> {
  const info = providerInfo(provider);
  if (!info.pattern.test(key))
    throw new HttpError(
      422,
      `That does not look like a key from ${info.name}. Theirs look like ${info.shape}`,
    );
  const note = await probe(provider, key);
  const row = {
    sealed: seal(key, context(person, provider)),
    hint: key.slice(-4),
    checkedAt: new Date(),
    refusal: null,
  };
  await db
    .insert(credentials)
    .values({ personId: person, provider, ...row })
    .onConflictDoUpdate({
      target: [credentials.personId, credentials.provider],
      set: row,
    });
  return { note };
}

export async function removeCredential(
  person: string,
  provider: CredentialProvider,
): Promise<void> {
  await db
    .delete(credentials)
    .where(
      and(eq(credentials.personId, person), eq(credentials.provider, provider)),
    );
}

export async function listCredentials(
  person: string,
): Promise<CredentialStatus[]> {
  const rows = await db
    .select({
      provider: credentials.provider,
      hint: credentials.hint,
      checkedAt: credentials.checkedAt,
      refusal: credentials.refusal,
    })
    .from(credentials)
    .where(eq(credentials.personId, person));
  return rows.map((row) => ({
    ...row,
    checkedAt: row.checkedAt.toISOString(),
  }));
}

export async function markRefused(
  person: string,
  provider: CredentialProvider,
  refusal: string,
): Promise<void> {
  await db
    .update(credentials)
    .set({ refusal })
    .where(
      and(eq(credentials.personId, person), eq(credentials.provider, provider)),
    );
}

export async function openCredential(
  person: string,
  provider: CredentialProvider,
): Promise<string | null> {
  const [row] = await db
    .select({ sealed: credentials.sealed, refusal: credentials.refusal })
    .from(credentials)
    .where(
      and(eq(credentials.personId, person), eq(credentials.provider, provider)),
    );
  return row && !row.refusal
    ? unseal(row.sealed, context(person, provider))
    : null;
}
