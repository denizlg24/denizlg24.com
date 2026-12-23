"use server";
import { type EvalRunInput, evalRunInputSchema } from "@repo/llm-core/contract";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import {
  datasetItems,
  datasets,
  evalRuns,
  models,
  prompts,
  promptVersions,
} from "@/lib/db";
import { wakeRun } from "@/lib/gateway";
import { RefusedError, write } from "@/lib/write";

const id = z.uuid();

export async function createRun(
  input: EvalRunInput,
): Promise<ActionResult<{ id: string }>> {
  const result = await write(async ({ tx, audit }) => {
    const values = evalRunInputSchema.parse(input);
    const judges = values.scorers.flatMap((scorer) =>
      scorer.kind === "judge" ? [scorer.modelId] : [],
    );
    const needed = [...new Set([values.modelId, ...judges])];
    const found = await tx
      .select({
        id: models.id,
        enabled: models.enabled,
        revision: models.revision,
      })
      .from(models)
      .where(inArray(models.id, needed));
    for (const modelId of needed) {
      const model = found.find((row) => row.id === modelId);
      if (!model) throw new RefusedError(`${modelId} does not exist`);
      if (!model.enabled) throw new RefusedError(`${modelId} is disabled`);
    }
    const [dataset] = await tx
      .select({ name: datasets.name })
      .from(datasets)
      .where(eq(datasets.id, values.datasetId));
    if (!dataset) throw new RefusedError("The dataset is gone");
    const [items] = await tx
      .select({ n: count() })
      .from(datasetItems)
      .where(eq(datasetItems.datasetId, values.datasetId));
    if (!items?.n) throw new RefusedError("The dataset is empty");
    let version = values.promptVersion;
    if (values.promptId) {
      const [prompt] = await tx
        .select({
          latest: prompts.latestVersion,
          production: prompts.productionVersion,
        })
        .from(prompts)
        .where(eq(prompts.id, values.promptId))
        // Deleting the prompt waits for this run, then finds it.
        .for("key share");
      if (!prompt) throw new RefusedError("The prompt is gone");
      version ??= prompt.production ?? prompt.latest;
      const [exists] = await tx
        .select({ version: promptVersions.version })
        .from(promptVersions)
        .where(
          and(
            eq(promptVersions.promptId, values.promptId),
            eq(promptVersions.version, version),
          ),
        );
      if (!exists) throw new RefusedError("No such prompt version");
    } else version = null;
    const [row] = await tx
      .insert(evalRuns)
      .values({
        ...values,
        promptVersion: version,
        modelRevision:
          found.find((model) => model.id === values.modelId)?.revision ?? null,
        total: items.n,
      })
      .returning({ id: evalRuns.id });
    if (!row) throw new RefusedError("Nothing was written");
    await audit("eval.create", "eval", row.id, {
      name: values.name,
      dataset: dataset.name,
      model: values.modelId,
      items: items.n,
    });
    return { id: row.id };
  });
  if (result.ok) await wakeRun(result.data.id);
  return result;
}

export async function cancelRun(runId: string): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const [row] = await tx
      .update(evalRuns)
      .set({ status: "cancelled", finishedAt: sql`now()` })
      .where(
        and(
          eq(evalRuns.id, id.parse(runId)),
          inArray(evalRuns.status, ["queued", "running"]),
        ),
      )
      .returning({ id: evalRuns.id, name: evalRuns.name });
    if (!row) throw new RefusedError("The run has already ended");
    await audit("eval.cancel", "eval", row.id, { name: row.name });
    return null;
  });
}

export async function renameRun(
  runId: string,
  name: string,
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const next = evalRunInputSchema.shape.name.parse(name);
    const [row] = await tx
      .update(evalRuns)
      .set({ name: next })
      .where(eq(evalRuns.id, id.parse(runId)))
      .returning({ id: evalRuns.id });
    if (!row) throw new RefusedError("The run is gone");
    await audit("eval.update", "eval", row.id, { name: next });
    return null;
  });
}

export async function deleteRun(runId: string): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const [row] = await tx
      .delete(evalRuns)
      .where(eq(evalRuns.id, id.parse(runId)))
      .returning({
        id: evalRuns.id,
        name: evalRuns.name,
      });
    if (!row) throw new RefusedError("The run is gone");
    await audit("eval.delete", "eval", row.id, { name: row.name });
    return null;
  });
}
