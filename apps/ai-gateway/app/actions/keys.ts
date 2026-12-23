"use server";
import { type ApiKeyInput, apiKeyInputSchema } from "@repo/llm-core/contract";
import { generateKey } from "@repo/llm-core/keys";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { apiKeys, type Tx } from "@/lib/db";
import { keyInput } from "@/lib/keys";
import { changes, RefusedError, write } from "@/lib/write";

const id = z.uuid();

async function locked(tx: Tx, keyId: string) {
  const [row] = await tx
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.id, id.parse(keyId)))
    .for("update");
  if (!row) throw new RefusedError("The key is gone");
  return row;
}

/** The secret exists in this answer only. */
export async function createKey(
  input: ApiKeyInput,
): Promise<ActionResult<{ id: string; secret: string }>> {
  return write(
    async ({ tx, audit }) => {
      const values = apiKeyInputSchema.parse(input);
      const { secret, hash, prefix } = generateKey();
      const [row] = await tx
        .insert(apiKeys)
        .values({ ...values, hash, prefix })
        .returning({ id: apiKeys.id });
      if (!row) throw new RefusedError("Nothing was written");
      await audit("key.create", "key", row.id, { name: values.name, prefix });
      return { id: row.id, secret };
    },
    { reload: true },
  );
}

export async function updateKey(
  keyId: string,
  patch: Partial<ApiKeyInput>,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, keyId);
      const before = keyInput(row);
      const after = apiKeyInputSchema.parse({
        ...before,
        ...apiKeyInputSchema.partial().parse(patch),
      });
      const detail = changes(before, after);
      if (Object.keys(detail).length === 0) return null;
      await tx
        .update(apiKeys)
        .set({ ...after, updatedAt: sql`now()` })
        .where(eq(apiKeys.id, row.id));
      await audit("key.update", "key", row.id, detail);
      return null;
    },
    { reload: true },
  );
}

export async function setKeyEnabled(
  keyId: string,
  enabled: boolean,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const next = z.boolean().parse(enabled);
      const row = await locked(tx, keyId);
      if (row.revokedAt) throw new RefusedError("The key is revoked");
      await tx
        .update(apiKeys)
        .set({ enabled: next, updatedAt: sql`now()` })
        .where(eq(apiKeys.id, row.id));
      await audit(next ? "key.enable" : "key.disable", "key", row.id, {
        name: row.name,
      });
      return null;
    },
    { reload: true },
  );
}

export async function rotateKey(
  keyId: string,
): Promise<ActionResult<{ secret: string }>> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, keyId);
      if (row.revokedAt) throw new RefusedError("The key is revoked");
      const { secret, hash, prefix } = generateKey();
      await tx
        .update(apiKeys)
        .set({ hash, prefix, updatedAt: sql`now()` })
        .where(eq(apiKeys.id, row.id));
      await audit("key.rotate", "key", row.id, {
        name: row.name,
        prefix: { from: row.prefix, to: prefix },
      });
      return { secret };
    },
    { reload: true },
  );
}

export async function revokeKey(keyId: string): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, keyId);
      if (row.revokedAt) return null;
      await tx
        .update(apiKeys)
        .set({ revokedAt: sql`now()`, enabled: false, updatedAt: sql`now()` })
        .where(eq(apiKeys.id, row.id));
      await audit("key.revoke", "key", row.id, { name: row.name });
      return null;
    },
    { reload: true },
  );
}

export async function deleteKey(keyId: string): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, keyId);
      await tx.delete(apiKeys).where(eq(apiKeys.id, row.id));
      await audit("key.delete", "key", row.id, {
        name: row.name,
        prefix: row.prefix,
      });
      return null;
    },
    { reload: true },
  );
}
