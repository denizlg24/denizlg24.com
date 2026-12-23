import { createHash } from "node:crypto";

import {
  groupNameSchema,
  PLATFORM_GROUP,
  type PlatformCaller,
} from "@repo/schemas/platform";
import { and, desc, eq, lt, sql } from "drizzle-orm";

import { tfStateLocks, tfStateVersions } from "../db/platform-schema";
import { ConflictError, NotFoundError } from "../errors";
import type { Executor, Transaction } from "./executor";
import { KmsError } from "./kms";
import {
  assertVaultUsable,
  sealUnderVault,
  unsealUnderVault,
  type VaultContext,
} from "./vault";

export const TFSTATE_VAULT = "platform-kv";
export const TFSTATE_HISTORY_LIMIT = 20;
export const TFSTATE_MAX_BYTES = 64 * 1024 * 1024;

export type LockInfo = Record<string, string | number | boolean | null>;

export interface HeldLock {
  lockId: string;
  info: LockInfo;
}

export function parseWorkspace(name: string): string | null {
  const parsed = groupNameSchema.safeParse(name);
  return parsed.success ? parsed.data : null;
}

function stateContext(workspace: string, version: number): string {
  return `deniz-tfstate/v1|${workspace}|${version}`;
}

async function vaultOrUnavailable<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw new KmsError(
        `The ${TFSTATE_VAULT} vault is not provisioned`,
        "TFSTATE_VAULT_UNAVAILABLE",
      );
    }
    throw error;
  }
}

/** Reads and deletes refuse too: "no state" is not knowable without the key. */
function assertStateVault(context: VaultContext): Promise<void> {
  return vaultOrUnavailable(() =>
    assertVaultUsable(context, PLATFORM_GROUP, TFSTATE_VAULT),
  );
}

export function md5Base64(body: Buffer): string {
  return createHash("md5").update(body).digest("base64");
}

export async function readState(
  context: VaultContext,
  workspace: string,
): Promise<Buffer | null> {
  await assertStateVault(context);
  const [row] = await context.db
    .select()
    .from(tfStateVersions)
    .where(eq(tfStateVersions.workspace, workspace))
    .orderBy(desc(tfStateVersions.version))
    .limit(1);
  if (!row) return null;
  return vaultOrUnavailable(() =>
    unsealUnderVault(
      context,
      PLATFORM_GROUP,
      TFSTATE_VAULT,
      row.ciphertext,
      stateContext(workspace, row.version),
    ),
  );
}

async function heldLock(
  executor: Executor,
  workspace: string,
): Promise<HeldLock | null> {
  const [row] = await executor
    .select()
    .from(tfStateLocks)
    .where(eq(tfStateLocks.workspace, workspace))
    .limit(1);
  return row ? { lockId: row.lockId, info: row.info } : null;
}

export function currentLock(
  context: VaultContext,
  workspace: string,
): Promise<HeldLock | null> {
  return heldLock(context.db, workspace);
}

/**
 * Every path that decides on a lock and then acts on that decision runs here,
 * so the lock cannot change hands between the two.
 */
function serialised<T>(
  context: VaultContext,
  workspace: string,
  run: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return context.db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`tfstate:${workspace}`}, 0))`,
    );
    return run(tx);
  });
}

export type LockPredicate = (held: HeldLock) => boolean;

export interface LockClaim {
  lockId: string | undefined;
  /** A further condition a held lock must meet for this caller to act under it. */
  admits?: LockPredicate;
}

function refuses(held: HeldLock, claim: LockClaim): boolean {
  return held.lockId !== claim.lockId || claim.admits?.(held) === false;
}

/** The held lock when it is not the one `lockId` names; null when free or matching. */
export async function lockedAgainst(
  context: VaultContext,
  workspace: string,
  lockId: string | undefined,
): Promise<HeldLock | null> {
  const lock = await currentLock(context, workspace);
  return lock && lock.lockId !== lockId ? lock : null;
}

async function latestVersion(
  executor: Executor,
  workspace: string,
): Promise<number> {
  const [latest] = await executor
    .select({ version: tfStateVersions.version })
    .from(tfStateVersions)
    .where(eq(tfStateVersions.workspace, workspace))
    .orderBy(desc(tfStateVersions.version))
    .limit(1);
  return latest?.version ?? 0;
}

/** Returns the lock that refused the write, or null once it is stored. */
export async function writeState(
  context: VaultContext,
  workspace: string,
  body: Buffer,
  caller: PlatformCaller,
  claim: LockClaim,
): Promise<HeldLock | null> {
  const previous = await latestVersion(context.db, workspace);
  const version = previous + 1;
  const ciphertext = await vaultOrUnavailable(() =>
    sealUnderVault(
      context,
      PLATFORM_GROUP,
      TFSTATE_VAULT,
      body,
      stateContext(workspace, version),
    ),
  );
  return serialised(context, workspace, async (tx) => {
    const held = await heldLock(tx, workspace);
    if (held && refuses(held, claim)) return held;
    if ((await latestVersion(tx, workspace)) !== previous) {
      throw new ConflictError(
        "The state changed while it was being written",
        "TFSTATE_CHANGED",
      );
    }
    await tx
      .insert(tfStateVersions)
      .values({ workspace, version, ciphertext, createdBy: caller });
    await tx
      .delete(tfStateVersions)
      .where(
        and(
          eq(tfStateVersions.workspace, workspace),
          lt(tfStateVersions.version, version - TFSTATE_HISTORY_LIMIT + 1),
        ),
      );
    return null;
  });
}

export async function deleteState(
  context: VaultContext,
  workspace: string,
  claim: LockClaim,
): Promise<HeldLock | null> {
  await assertStateVault(context);
  return serialised(context, workspace, async (tx) => {
    const held = await heldLock(tx, workspace);
    if (held && refuses(held, claim)) return held;
    await tx
      .delete(tfStateVersions)
      .where(eq(tfStateVersions.workspace, workspace));
    return null;
  });
}

async function deleteLockRow(
  tx: Transaction,
  workspace: string,
  lockId: string,
): Promise<void> {
  const deleted = await tx
    .delete(tfStateLocks)
    .where(
      and(
        eq(tfStateLocks.workspace, workspace),
        eq(tfStateLocks.lockId, lockId),
      ),
    )
    .returning({ workspace: tfStateLocks.workspace });
  if (deleted.length === 0) {
    throw new ConflictError("The lock changed hands", "TFSTATE_LOCK_CHANGED");
  }
}

/**
 * Returns the lock already held when there is one, unless `preempts` says this
 * caller may take it over.
 */
export function acquireLock(
  context: VaultContext,
  workspace: string,
  lockId: string,
  info: LockInfo,
  preempts?: LockPredicate,
): Promise<HeldLock | null> {
  return serialised(context, workspace, async (tx) => {
    const held = await heldLock(tx, workspace);
    if (held) {
      if (!preempts?.(held)) return held;
      await deleteLockRow(tx, workspace, held.lockId);
    }
    await tx.insert(tfStateLocks).values({ workspace, lockId, info });
    return null;
  });
}

/**
 * A missing `lockId` force-unlocks; a wrong one, or a lock `admits` rejects,
 * returns the held lock. Releasing a free workspace succeeds.
 */
export function releaseLock(
  context: VaultContext,
  workspace: string,
  claim: LockClaim,
): Promise<HeldLock | null> {
  return serialised(context, workspace, async (tx) => {
    const held = await heldLock(tx, workspace);
    if (!held) return null;
    const lockId = claim.lockId ?? held.lockId;
    if (refuses(held, { ...claim, lockId })) return held;
    await deleteLockRow(tx, workspace, lockId);
    return null;
  });
}
