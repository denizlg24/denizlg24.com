"use server";
import { type ModelInput, modelInputSchema } from "@repo/llm-core/contract";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { modelRevisions, models, type Tx } from "@/lib/db";
import { modelConfig } from "@/lib/models";
import { changes, RefusedError, StaleError, write } from "@/lib/write";

const note = z.string().trim().max(500);

/** A request names a model by id or alias, so one name may mean one model only. */
async function refuseTakenNames(tx: Tx, input: ModelInput) {
  const others = await tx
    .select({ id: models.id, aliases: models.aliases })
    .from(models);
  const names = new Set([input.id, ...input.aliases]);
  if (names.size !== input.aliases.length + 1)
    throw new RefusedError("An alias repeats");
  for (const other of others) {
    if (other.id === input.id) continue;
    const taken = [other.id, ...other.aliases].find((name) => names.has(name));
    if (taken) throw new RefusedError(`${taken} already names ${other.id}`);
  }
}

export async function createModel(
  input: ModelInput,
  why: string,
): Promise<ActionResult<{ id: string }>> {
  return write(
    async ({ tx, owner, audit }) => {
      const config = modelInputSchema.parse(input);
      await refuseTakenNames(tx, config);
      const [clash] = await tx
        .select({ id: models.id })
        .from(models)
        .where(eq(models.id, config.id));
      if (clash) throw new RefusedError(`${config.id} already exists`);
      await tx.insert(models).values({ ...config, revision: 1 });
      await tx.insert(modelRevisions).values({
        modelId: config.id,
        revision: 1,
        config,
        note: note.parse(why),
        actor: owner.username,
      });
      await audit("model.create", "model", config.id);
      return { id: config.id };
    },
    { reload: true },
  );
}

async function saveConfig(
  modelId: string,
  why: string,
  action: "model.update" | "model.restore",
  /** What the caller's page showed; null when only one field is set. */
  from: number | null,
  next: (tx: Tx, before: ModelInput) => Promise<ModelInput>,
): Promise<ActionResult<{ revision: number }>> {
  return write(
    async ({ tx, owner, audit }) => {
      const [row] = await tx
        .select()
        .from(models)
        .where(eq(models.id, z.string().parse(modelId)))
        .for("update");
      if (!row) throw new RefusedError("The model is gone");
      if (from !== null && row.revision !== from) throw new StaleError();
      const before = modelConfig(row);
      const config = modelInputSchema.parse(await next(tx, before));
      if (config.id !== row.id)
        throw new RefusedError("The id of a model does not change");
      const detail = changes(before, config);
      if (Object.keys(detail).length === 0) return { revision: row.revision };
      await refuseTakenNames(tx, config);
      const revision = row.revision + 1;
      await tx
        .update(models)
        .set({ ...config, revision, updatedAt: sql`now()` })
        .where(eq(models.id, row.id));
      await tx.insert(modelRevisions).values({
        modelId: row.id,
        revision,
        config,
        note: note.parse(why),
        actor: owner.username,
      });
      await audit(action, "model", row.id, { revision, ...detail });
      return { revision };
    },
    { reload: true },
  );
}

export async function updateModel(
  modelId: string,
  input: ModelInput,
  why: string,
  from: number,
): Promise<ActionResult<{ revision: number }>> {
  return saveConfig(
    modelId,
    why,
    "model.update",
    z.number().int().parse(from),
    async () => input,
  );
}

export async function setModelEnabled(
  modelId: string,
  enabled: boolean,
): Promise<ActionResult<{ revision: number }>> {
  const next = enabled === true;
  return saveConfig(
    modelId,
    next ? "Enabled" : "Disabled",
    "model.update",
    null,
    async (_tx, before) => ({ ...before, enabled: next }),
  );
}

/** An old configuration becomes a new revision; history is never rewritten. */
export async function restoreRevision(
  modelId: string,
  revision: number,
  live: number,
): Promise<ActionResult<{ revision: number }>> {
  const from = z
    .object({ revision: z.number().int(), live: z.number().int() })
    .safeParse({ revision, live });
  if (!from.success) return { ok: false, message: "No such revision" };
  return saveConfig(
    modelId,
    `Restore ${from.data.revision}`,
    "model.restore",
    from.data.live,
    async (tx) => {
      const [row] = await tx
        .select({ config: modelRevisions.config })
        .from(modelRevisions)
        .where(
          and(
            eq(modelRevisions.modelId, modelId),
            eq(modelRevisions.revision, from.data.revision),
          ),
        );
      if (!row) throw new RefusedError("No such revision");
      return row.config;
    },
  );
}

export async function deleteModel(modelId: string): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const [row] = await tx
        .delete(models)
        .where(eq(models.id, z.string().parse(modelId)))
        .returning({ id: models.id });
      if (!row) throw new RefusedError("The model is gone");
      await audit("model.delete", "model", row.id);
      return null;
    },
    { reload: true },
  );
}
