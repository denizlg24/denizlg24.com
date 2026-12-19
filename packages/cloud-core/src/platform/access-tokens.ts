import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  ACCESS_TOKEN_LISTED_PREFIX_LENGTH,
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_RANDOM_LENGTH,
  type AccessToken,
  type AccessTokenScope,
  type CreateAccessTokenRequest,
  type CreatedAccessToken,
} from "@repo/schemas/platform";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";

import type { Database } from "../db";
import {
  type PlatformAccessTokenRow,
  platformAccessTokens,
} from "../db/schema";
import { NotFoundError } from "../errors";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
// Largest multiple of 62 that fits a byte; bytes above it are redrawn so the
// alphabet is sampled without modulo bias.
const UNBIASED_LIMIT = 248;
const DAY_MS = 24 * 60 * 60 * 1000;
export const ACCESS_TOKEN_LAST_USED_INTERVAL_MS = 60_000;

function randomBase62(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < UNBIASED_LIMIT && out.length < length) {
        out += BASE62[byte % BASE62.length];
      }
    }
  }
  return out;
}

export function hashAccessToken(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function looksLikeAccessToken(value: string): boolean {
  return value.startsWith(ACCESS_TOKEN_PREFIX);
}

function serialize(row: PlatformAccessTokenRow): AccessToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: row.scope,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

export async function createAccessToken(
  db: Database,
  ownerUserId: string,
  input: CreateAccessTokenRequest,
  now: Date = new Date(),
): Promise<CreatedAccessToken> {
  const token = `${ACCESS_TOKEN_PREFIX}${randomBase62(ACCESS_TOKEN_RANDOM_LENGTH)}`;
  const [row] = await db
    .insert(platformAccessTokens)
    .values({
      ownerUserId,
      name: input.name,
      prefix: token.slice(0, ACCESS_TOKEN_LISTED_PREFIX_LENGTH),
      tokenHash: hashAccessToken(token),
      scope: input.scope,
      createdAt: now,
      expiresAt:
        input.expiresInDays === null
          ? null
          : new Date(now.getTime() + input.expiresInDays * DAY_MS),
    })
    .returning();
  if (!row) throw new Error("Access token insert returned no row");
  return { token, accessToken: serialize(row) };
}

/** The owner's tokens that have not been revoked, newest first. */
export async function listAccessTokens(
  db: Database,
  ownerUserId: string,
): Promise<AccessToken[]> {
  const rows = await db
    .select()
    .from(platformAccessTokens)
    .where(
      and(
        eq(platformAccessTokens.ownerUserId, ownerUserId),
        isNull(platformAccessTokens.revokedAt),
      ),
    )
    .orderBy(desc(platformAccessTokens.createdAt));
  return rows.map(serialize);
}

export async function revokeAccessToken(
  db: Database,
  ownerUserId: string,
  id: string,
  now: Date = new Date(),
): Promise<void> {
  const revoked = await db
    .update(platformAccessTokens)
    .set({ revokedAt: now })
    .where(
      and(
        eq(platformAccessTokens.id, id),
        eq(platformAccessTokens.ownerUserId, ownerUserId),
        isNull(platformAccessTokens.revokedAt),
      ),
    )
    .returning({ id: platformAccessTokens.id });
  if (revoked.length === 0) {
    throw new NotFoundError("No such access token", "ACCESS_TOKEN_NOT_FOUND");
  }
}

export interface ResolvedAccessToken {
  id: string;
  ownerUserId: string;
  scope: AccessTokenScope;
}

function hashesEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Looks candidates up by the listed prefix and compares the full hash in
 * constant time, so no database comparison is ever made against the secret's
 * digest. Null for an unknown, revoked or expired token alike.
 */
export async function resolveAccessToken(
  db: Database,
  secret: string,
  now: Date = new Date(),
): Promise<ResolvedAccessToken | null> {
  const candidates = await db
    .select()
    .from(platformAccessTokens)
    .where(
      eq(
        platformAccessTokens.prefix,
        secret.slice(0, ACCESS_TOKEN_LISTED_PREFIX_LENGTH),
      ),
    );
  const hash = hashAccessToken(secret);
  let match: PlatformAccessTokenRow | null = null;
  for (const candidate of candidates) {
    if (hashesEqual(candidate.tokenHash, hash)) match = candidate;
  }
  if (!match || match.revokedAt) return null;
  if (match.expiresAt && match.expiresAt.getTime() <= now.getTime()) {
    return null;
  }
  return { id: match.id, ownerUserId: match.ownerUserId, scope: match.scope };
}

/** At most one write a minute per token, decided in the statement itself. */
export async function touchAccessToken(
  db: Database,
  id: string,
  now: Date = new Date(),
): Promise<void> {
  const threshold = new Date(
    now.getTime() - ACCESS_TOKEN_LAST_USED_INTERVAL_MS,
  );
  await db
    .update(platformAccessTokens)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(platformAccessTokens.id, id),
        or(
          isNull(platformAccessTokens.lastUsedAt),
          lt(platformAccessTokens.lastUsedAt, threshold),
        ),
      ),
    );
}
