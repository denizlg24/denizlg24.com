"use server";
import {
  promptInputSchema,
  promptVersionInputSchema,
} from "@repo/llm-core/contract";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { evalRuns, prompts, promptVersions, type Tx } from "@/lib/db";
import { promptRemoval } from "@/lib/prompt-removal";
import { changes, RefusedError, StaleError, write } from "@/lib/write";

type PromptInput = z.input<typeof promptInputSchema>;
type VersionInput = z.input<typeof promptVersionInputSchema>;
const id = z.uuid();

async function locked(tx: Tx, promptId: string) {
  const [row] = await tx
    .select()
    .from(prompts)
    .where(eq(prompts.id, id.parse(promptId)))
    .for("update");
  if (!row) throw new RefusedError("The prompt is gone");
  return row;
}

export async function createPrompt(
  input: PromptInput,
): Promise<ActionResult<{ id: string }>> {
  return write(
    async ({ tx, audit }) => {
      const { name, description, ...version } = promptInputSchema.parse(input);
      const [row] = await tx
        .insert(prompts)
        .values({ name, description })
        .returning({ id: prompts.id });
      if (!row) throw new RefusedError("Nothing was written");
      await tx
        .insert(promptVersions)
        .values({ promptId: row.id, version: 1, ...version });
      await audit("prompt.create", "prompt", row.id, { name });
      return { id: row.id };
    },
    { reload: true },
  );
}

export async function savePromptVersion(
  promptId: string,
  input: VersionInput,
  /** The newest version the editor knew of. */
  latest: number,
): Promise<ActionResult<{ version: number }>> {
  return write(
    async ({ tx, audit }) => {
      const values = promptVersionInputSchema.parse(input);
      const row = await locked(tx, promptId);
      if (row.latestVersion !== latest) throw new StaleError();
      const version = row.latestVersion + 1;
      await tx
        .insert(promptVersions)
        .values({ promptId: row.id, version, ...values });
      await tx
        .update(prompts)
        .set({ latestVersion: version, updatedAt: sql`now()` })
        .where(eq(prompts.id, row.id));
      await audit("prompt.version", "prompt", row.id, {
        name: row.name,
        version,
      });
      return { version };
    },
    { reload: true },
  );
}

export async function promotePrompt(
  promptId: string,
  version: number | null,
  /** What was in production when the button was drawn. */
  from: number | null,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const next = z.number().int().positive().nullable().parse(version);
      const row = await locked(tx, promptId);
      if (row.productionVersion !== from) throw new StaleError();
      if (next !== null) {
        const [found] = await tx
          .select({ version: promptVersions.version })
          .from(promptVersions)
          .where(
            and(
              eq(promptVersions.promptId, row.id),
              eq(promptVersions.version, next),
            ),
          );
        if (!found) throw new RefusedError("No such version");
      }
      await tx
        .update(prompts)
        .set({ productionVersion: next, updatedAt: sql`now()` })
        .where(eq(prompts.id, row.id));
      await audit("prompt.promote", "prompt", row.id, {
        name: row.name,
        version: { from: row.productionVersion, to: next },
      });
      return null;
    },
    { reload: true },
  );
}

const detailsSchema = promptInputSchema.pick({ name: true, description: true });

export async function updatePrompt(
  promptId: string,
  patch: Partial<z.input<typeof detailsSchema>>,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, promptId);
      const before = { name: row.name, description: row.description };
      const after = detailsSchema.parse({
        ...before,
        ...detailsSchema.partial().parse(patch),
      });
      await tx
        .update(prompts)
        .set({ ...after, updatedAt: sql`now()` })
        .where(eq(prompts.id, row.id));
      await audit("prompt.update", "prompt", row.id, changes(before, after));
      return null;
    },
    { reload: true },
  );
}

export async function archivePrompt(
  promptId: string,
  archived: boolean,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, promptId);
      await tx
        .update(prompts)
        .set({
          archivedAt: archived === true ? sql`now()` : null,
          updatedAt: sql`now()`,
        })
        .where(eq(prompts.id, row.id));
      await audit(
        archived === true ? "prompt.archive" : "prompt.unarchive",
        "prompt",
        row.id,
        { name: row.name },
      );
      return null;
    },
    { reload: true },
  );
}

export async function deletePrompt(
  promptId: string,
): Promise<ActionResult<{ archived: boolean }>> {
  return write(
    async ({ tx, audit }) => {
      const row = await locked(tx, promptId);
      const runs = await tx
        .selectDistinct({ status: evalRuns.status })
        .from(evalRuns)
        .where(eq(evalRuns.promptId, row.id));
      const removal = promptRemoval(runs.map((run) => run.status));
      if (removal === "refuse") throw new RefusedError("An eval is using it");
      if (removal === "archive") {
        if (row.archivedAt === null) {
          await tx
            .update(prompts)
            .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
            .where(eq(prompts.id, row.id));
          await audit("prompt.archive", "prompt", row.id, { name: row.name });
        }
        return { archived: true };
      }
      await tx.delete(prompts).where(eq(prompts.id, row.id));
      await audit("prompt.delete", "prompt", row.id, { name: row.name });
      return { archived: false };
    },
    { reload: true },
  );
}
