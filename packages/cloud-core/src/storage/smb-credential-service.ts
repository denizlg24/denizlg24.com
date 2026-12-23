import { type SmbPlatform, smbPlatformSchema } from "@repo/schemas/cloud";
import { and, count, desc, eq, isNull, type SQL, sql } from "drizzle-orm";

import type { Database } from "../db";
import { authUser } from "../db/auth-schema";
import { smbCredentials, users } from "../db/schema";
import type { SmbSessionsPayload } from "./metadata-protocol";
import {
  deriveSmbPrincipal,
  evaluateSmbAuth,
  generateSmbSecret,
  redactSecret,
  SmbCredentialError,
} from "./smb-credentials";

export interface SafeSmbCredential {
  createdAt: Date;
  deviceName: string;
  platform: SmbPlatform | null;
  expiresAt: Date | null;
  id: string;
  lastAuthenticatedAt: Date | null;
  lastAuthenticatedFrom: string | null;
  /** Whether the host reports a session open right now. Never persisted. */
  connected: boolean;
  principal: string;
}

/**
 * Reads the host's view of SMB sign-ins. Null when it cannot be read, which
 * leaves the persisted columns as they are rather than failing the list.
 */
export type SmbSessionsReader = () => Promise<SmbSessionsPayload | null>;

export interface IssuedSmbCredential extends SafeSmbCredential {
  /** Returned once, at creation. Samba holds the only other copy. */
  secret: string;
}

/**
 * Provisions and revokes the Samba account behind a credential.
 *
 * Samba's passdb is on the host and the API runs in a container, so the
 * credential material cannot be written from here. The API therefore only ever
 * *asks* for provisioning; the privileged host agent performs it.
 */
export interface SmbProvisioner {
  provision(input: {
    accountId: string;
    principal: string;
    secret: string;
  }): Promise<void>;
  revoke(principal: string): Promise<void>;
}

/** Bounds how many devices one account can hold, as DAV credentials did. */
export const SMB_MAX_CREDENTIALS_PER_USER = 10;

function toPlatform(value: string | null): SmbPlatform | null {
  const parsed = smbPlatformSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function toSafe(
  record: typeof smbCredentials.$inferSelect,
  connected = false,
): SafeSmbCredential {
  return {
    connected,
    createdAt: record.createdAt,
    deviceName: record.deviceName,
    expiresAt: record.expiresAt,
    platform: toPlatform(record.platform),
    id: record.id,
    lastAuthenticatedAt: record.lastAuthenticatedAt,
    lastAuthenticatedFrom: record.lastAuthenticatedFrom,
    principal: record.principal,
  };
}

/**
 * Lists a user's live device credentials, folding in what the host has seen.
 *
 * `last_authenticated_at` is written here and nowhere else: Samba's audit
 * stream lives on the host, so the API learns of a sign-in only by asking. A
 * newer observation than the stored one is persisted before the list is
 * returned, which is what makes the device page's "waiting for the
 * connection…" poll able to flip. The host answering slowly or not at all
 * degrades to the stored values — the list must not fail because a status
 * column could not be refreshed.
 */
export async function listSmbCredentials(
  db: Database,
  userId: string,
  readSessions?: SmbSessionsReader,
): Promise<SafeSmbCredential[]> {
  const rows = await db
    .select()
    .from(smbCredentials)
    .where(
      and(eq(smbCredentials.userId, userId), isNull(smbCredentials.revokedAt)),
    )
    // Newest first, and ordered at all: an unordered select returns rows in
    // whatever order Postgres finds them, so the list reshuffled between polls.
    .orderBy(desc(smbCredentials.createdAt));
  return foldSessions(db, rows, readSessions);
}

export interface OwnedSmbCredential extends SafeSmbCredential {
  ownerId: string;
  ownerUsername: string;
}

/**
 * Every account's live devices, for the owner: the one person who can sign
 * a family machine into the tailnet needs to see which one never connected.
 */
export async function listAllSmbCredentials(
  db: Database,
  readSessions?: SmbSessionsReader,
): Promise<OwnedSmbCredential[]> {
  const rows = await db
    .select({ credential: smbCredentials, ownerUsername: users.username })
    .from(smbCredentials)
    .innerJoin(users, eq(users.id, smbCredentials.userId))
    .where(isNull(smbCredentials.revokedAt))
    .orderBy(desc(smbCredentials.createdAt));
  const folded = await foldSessions(
    db,
    rows.map((row) => row.credential),
    readSessions,
  );
  return folded.map((safe, index) => ({
    ...safe,
    ownerId: rows[index]?.credential.userId ?? "",
    ownerUsername: rows[index]?.ownerUsername ?? "",
  }));
}

async function foldSessions(
  db: Database,
  rows: (typeof smbCredentials.$inferSelect)[],
  readSessions?: SmbSessionsReader,
): Promise<SafeSmbCredential[]> {
  if (rows.length === 0 || !readSessions) {
    return rows.map((row) => toSafe(row));
  }

  const sessions = await readSessions().catch(() => null);
  if (!sessions) return rows.map((row) => toSafe(row));
  const latest = new Map(
    sessions.connections.map((entry) => [entry.principal, entry]),
  );
  const open = new Set(sessions.open.map((session) => session.principal));

  return Promise.all(
    rows.map(async (row) => {
      const seen = latest.get(row.principal);
      const newer =
        seen &&
        (!row.lastAuthenticatedAt ||
          seen.at > row.lastAuthenticatedAt.getTime());
      if (!newer) return toSafe(row, open.has(row.principal));
      const observedAt = new Date(seen.at);
      await db
        .update(smbCredentials)
        .set({
          lastAuthenticatedAt: observedAt,
          lastAuthenticatedFrom: seen.from.slice(0, 64),
        })
        .where(eq(smbCredentials.id, row.id))
        .catch(console.error);
      return toSafe(
        {
          ...row,
          lastAuthenticatedAt: observedAt,
          lastAuthenticatedFrom: seen.from.slice(0, 64),
        },
        open.has(row.principal),
      );
    }),
  );
}

/**
 * Issues a device credential.
 *
 * Metadata is written before the Samba account exists, per PROVISION_ORDER: a
 * crash then leaves a row that cannot authenticate and is visible for cleanup,
 * where the reverse would leave a working Samba account no row knows about —
 * an unrevocable credential. If provisioning fails the row is rolled back, so
 * a failed issue leaves nothing behind.
 */
export async function issueSmbCredential(
  db: Database,
  provisioner: SmbProvisioner,
  input: {
    userId: string;
    deviceName: string;
    platform?: SmbPlatform | null;
    expiresAt?: Date | null;
  },
): Promise<IssuedSmbCredential> {
  if (/\p{Cc}/u.test(input.deviceName)) {
    throw new SmbCredentialError(
      "A device name cannot contain control characters",
      "INVALID_DEVICE_NAME",
    );
  }
  const principal = deriveSmbPrincipal(input.deviceName);
  const secret = generateSmbSecret();
  // The lock on the owner makes concurrent creates count each other's rows.
  const row = await db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    const [live] = await tx
      .select({ count: count() })
      .from(smbCredentials)
      .where(
        and(
          eq(smbCredentials.userId, input.userId),
          isNull(smbCredentials.revokedAt),
        ),
      );
    if ((live?.count ?? 0) >= SMB_MAX_CREDENTIALS_PER_USER) {
      throw new SmbCredentialError(
        `At most ${SMB_MAX_CREDENTIALS_PER_USER} devices may be live at once`,
        "DEVICE_LIMIT_REACHED",
      );
    }
    const [inserted] = await tx
      .insert(smbCredentials)
      .values({
        deviceName: input.deviceName,
        expiresAt: input.expiresAt ?? null,
        platform: input.platform ?? null,
        principal,
        userId: input.userId,
      })
      .returning();
    return inserted;
  });
  if (!row) throw new Error("Failed to record the SMB credential");

  try {
    await provisioner.provision({
      accountId: input.userId,
      principal,
      secret,
    });
  } catch (error) {
    // The Samba account was never created, so the row describes nothing.
    await db.delete(smbCredentials).where(eq(smbCredentials.id, row.id));
    // No `cause`: the host's own error may quote the secret it was given.
    throw new Error(
      redactSecret(
        error instanceof Error ? error.message : String(error),
        secret,
      ),
    );
  }

  return { ...toSafe(row), secret };
}

export interface RevokedSmbCredential {
  deviceName: string;
  principal: string;
  userId: string;
}

/**
 * Revokes a device credential.
 *
 * Marked revoked before Samba is told, per REVOKE_ORDER: a crash after marking
 * leaves something that reads revoked but might still authenticate, which is
 * visible and fixed by re-running. The reverse presents as a broken device and
 * invites someone to re-enable it.
 */
async function revokeMatching(
  db: Database,
  provisioner: SmbProvisioner,
  condition: SQL | undefined,
  reason: string,
  onMarked?: (revoked: RevokedSmbCredential) => void,
): Promise<boolean> {
  const [row] = await db
    .update(smbCredentials)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(condition, isNull(smbCredentials.revokedAt)))
    .returning();
  if (!row) return false;
  onMarked?.({
    deviceName: row.deviceName,
    principal: row.principal,
    userId: row.userId,
  });
  await provisioner.revoke(row.principal);
  return true;
}

export function revokeSmbCredential(
  db: Database,
  provisioner: SmbProvisioner,
  userId: string,
  id: string,
): Promise<boolean> {
  return revokeMatching(
    db,
    provisioner,
    and(eq(smbCredentials.id, id), eq(smbCredentials.userId, userId)),
    "revoked by owner",
  );
}

/**
 * The superuser's revocation of any account's device. `onMarked` runs once the
 * row is revoked, so it is recorded even when the host then fails.
 */
export function revokeAnySmbCredential(
  db: Database,
  provisioner: SmbProvisioner,
  id: string,
  onMarked: (revoked: RevokedSmbCredential) => void,
): Promise<boolean> {
  return revokeMatching(
    db,
    provisioner,
    eq(smbCredentials.id, id),
    "revoked by superuser",
    onMarked,
  );
}

export interface SmbHostAccounts extends Pick<SmbProvisioner, "revoke"> {
  /** Principals the host would currently let authenticate. */
  principals(): Promise<string[]>;
}

/**
 * Makes Samba agree with the database: any principal the host would accept
 * without a live credential of an active, unbanned account is revoked.
 *
 * The host is read first. A row is written before its Samba account exists, so
 * a query made afterwards cannot miss the row behind a listed principal.
 */
export async function reconcileSmbAccess(
  db: Database,
  host: SmbHostAccounts,
  now = new Date(),
): Promise<{ revoked: string[] }> {
  const enabled = await host.principals();
  const rows = await db
    .select({
      banExpires: authUser.banExpires,
      banned: authUser.banned,
      credential: smbCredentials,
      authStatus: authUser.status,
      status: users.status,
    })
    .from(smbCredentials)
    .innerJoin(users, eq(users.id, smbCredentials.userId))
    // Better Auth's ids are text, the cloud's are uuid.
    .leftJoin(authUser, eq(authUser.id, sql`${smbCredentials.userId}::text`))
    .where(isNull(smbCredentials.revokedAt));

  const allowed = new Set<string>();
  for (const row of rows) {
    const banned =
      row.banned === true && (row.banExpires === null || row.banExpires > now);
    const decision = evaluateSmbAuth(
      row.credential,
      {
        disabled:
          banned || row.status !== "active" || row.authStatus === "pending",
      },
      now,
    );
    if (decision.allowed) {
      allowed.add(row.credential.principal);
      continue;
    }
    await db
      .update(smbCredentials)
      .set({ revokedAt: now, revokedReason: decision.reason })
      .where(eq(smbCredentials.id, row.credential.id));
  }

  const revoked: string[] = [];
  const failures: unknown[] = [];
  for (const principal of enabled) {
    if (allowed.has(principal)) continue;
    try {
      await host.revoke(principal);
      revoked.push(principal);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `The host failed to revoke ${failures.length} SMB account(s)`,
    );
  }
  return { revoked };
}

/** The account a device principal writes as, for attributing adopted files. */
export async function smbPrincipalOwner(
  db: Database,
  principal: string,
): Promise<string | null> {
  const [credential] = await db
    .select({ userId: smbCredentials.userId })
    .from(smbCredentials)
    .where(eq(smbCredentials.principal, principal))
    .limit(1);
  return credential?.userId ?? null;
}
