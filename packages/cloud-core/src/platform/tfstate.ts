import { createHash } from "node:crypto";

import {
  groupNameSchema,
  PLATFORM_GROUP,
  type PlatformCaller,
} from "@repo/schemas/platform";
import { and, desc, eq, lt } from "drizzle-orm";

import { tfStateLocks, tfStateVersions } from "../db/platform-schema";
import { NotFoundError } from "../errors";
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

export async function currentLock(
  context: VaultContext,
  workspace: string,
): Promise<HeldLock | null> {
  const [row] = await context.db
    .select()
    .from(tfStateLocks)
    .where(eq(tfStateLocks.workspace, workspace))
    .limit(1);
  return row ? { lockId: row.lockId, info: row.info } : null;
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

export async function writeState(
  context: VaultContext,
  workspace: string,
  body: Buffer,
  caller: PlatformCaller,
): Promise<number> {
  const [latest] = await context.db
    .select({ version: tfStateVersions.version })
    .from(tfStateVersions)
    .where(eq(tfStateVersions.workspace, workspace))
    .orderBy(desc(tfStateVersions.version))
    .limit(1);
  const version = (latest?.version ?? 0) + 1;
  const ciphertext = await vaultOrUnavailable(() =>
    sealUnderVault(
      context,
      PLATFORM_GROUP,
      TFSTATE_VAULT,
      body,
      stateContext(workspace, version),
    ),
  );
  await context.db
    .insert(tfStateVersions)
    .values({ workspace, version, ciphertext, createdBy: caller });
  await context.db
    .delete(tfStateVersions)
    .where(
      and(
        eq(tfStateVersions.workspace, workspace),
        lt(tfStateVersions.version, version - TFSTATE_HISTORY_LIMIT + 1),
      ),
    );
  return version;
}

export async function deleteState(
  context: VaultContext,
  workspace: string,
): Promise<void> {
  await assertStateVault(context);
  await context.db
    .delete(tfStateVersions)
    .where(eq(tfStateVersions.workspace, workspace));
}

/** Returns the lock already held when there is one. */
export async function acquireLock(
  context: VaultContext,
  workspace: string,
  lockId: string,
  info: LockInfo,
): Promise<HeldLock | null> {
  const inserted = await context.db
    .insert(tfStateLocks)
    .values({ workspace, lockId, info })
    .onConflictDoNothing()
    .returning({ workspace: tfStateLocks.workspace });
  if (inserted.length > 0) return null;
  return currentLock(context, workspace);
}

/** A missing `lockId` force-unlocks; a wrong one returns the held lock. */
export async function releaseLock(
  context: VaultContext,
  workspace: string,
  lockId: string | undefined,
): Promise<HeldLock | null> {
  if (lockId) {
    const mismatch = await lockedAgainst(context, workspace, lockId);
    if (mismatch) return mismatch;
  }
  await context.db
    .delete(tfStateLocks)
    .where(eq(tfStateLocks.workspace, workspace));
  return null;
}
