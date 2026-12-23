"use server";
import {
  datasetInputSchema,
  datasetItemInputSchema,
} from "@repo/llm-core/contract";
import { and, eq, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { chatMessages, requestMessages } from "@/lib/conversation";
import { datasetItems, datasets, type Tx } from "@/lib/db";
import { loadRequests } from "@/lib/requests";
import { changes, RefusedError, write } from "@/lib/write";

type DatasetInput = z.input<typeof datasetInputSchema>;
type ItemInput = z.input<typeof datasetItemInputSchema>;
const id = z.uuid();

async function locked(tx: Tx, datasetId: string) {
  const [row] = await tx
    .select()
    .from(datasets)
    .where(eq(datasets.id, id.parse(datasetId)))
    .for("update");
  if (!row) throw new RefusedError("The dataset is gone");
  return row;
}

async function touch(tx: Tx, datasetId: string) {
  await tx
    .update(datasets)
    .set({ updatedAt: sql`now()` })
    .where(eq(datasets.id, datasetId));
}

/**
 * now() is the same for a whole transaction and the list orders by this, so
 * new rows step by a millisecond from here, past the newest there is.
 */
async function nextItemTime(tx: Tx, datasetId: string): Promise<number> {
  const [newest] = await tx
    .select({ at: max(datasetItems.createdAt) })
    .from(datasetItems)
    .where(eq(datasetItems.datasetId, datasetId));
  return Math.max(Date.now(), (newest?.at?.getTime() ?? 0) + 1);
}

export async function createDataset(
  input: DatasetInput,
): Promise<ActionResult<{ id: string }>> {
  return write(async ({ tx, audit }) => {
    const values = datasetInputSchema.parse(input);
    const [row] = await tx
      .insert(datasets)
      .values(values)
      .returning({ id: datasets.id });
    if (!row) throw new RefusedError("Nothing was written");
    await audit("dataset.create", "dataset", row.id, { name: values.name });
    return { id: row.id };
  });
}

export async function updateDataset(
  datasetId: string,
  patch: Partial<DatasetInput>,
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const row = await locked(tx, datasetId);
    const before = { name: row.name, description: row.description };
    const after = datasetInputSchema.parse({
      ...before,
      ...datasetInputSchema.partial().parse(patch),
    });
    await tx
      .update(datasets)
      .set({ ...after, updatedAt: sql`now()` })
      .where(eq(datasets.id, row.id));
    await audit("dataset.update", "dataset", row.id, changes(before, after));
    return null;
  });
}

export async function deleteDataset(datasetId: string): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const row = await locked(tx, datasetId);
    await tx.delete(datasets).where(eq(datasets.id, row.id));
    await audit("dataset.delete", "dataset", row.id, { name: row.name });
    return null;
  });
}

/** Items for one dataset; the console sends an import in chunks of this size. */
const itemsSchema = z
  .array(datasetItemInputSchema.extend({ id: id.optional() }))
  .min(1)
  .max(500);

/** An item that names its id is added once, however often it is sent. */
export async function addItems(
  datasetId: string,
  items: (ItemInput & { id?: string })[],
): Promise<ActionResult<{ added: number }>> {
  return write(async ({ tx, audit }) => {
    const values = itemsSchema.parse(items);
    const row = await locked(tx, datasetId);
    const base = await nextItemTime(tx, row.id);
    const added = await tx
      .insert(datasetItems)
      .values(
        values.map((item, index) => ({
          datasetId: row.id,
          ...item,
          createdAt: new Date(base + index),
        })),
      )
      .onConflictDoNothing({ target: datasetItems.id })
      .returning({ id: datasetItems.id });
    if (added.length === 0) return { added: 0 };
    await touch(tx, row.id);
    await audit("dataset.import", "dataset", row.id, {
      name: row.name,
      items: added.length,
    });
    return { added: added.length };
  });
}

export async function updateItem(
  itemId: string,
  input: ItemInput,
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const values = datasetItemInputSchema.parse(input);
    const [row] = await tx
      .update(datasetItems)
      .set(values)
      .where(eq(datasetItems.id, id.parse(itemId)))
      .returning({ datasetId: datasetItems.datasetId });
    if (!row) throw new RefusedError("The item is gone");
    await touch(tx, row.datasetId);
    const [dataset] = await tx
      .select({ name: datasets.name })
      .from(datasets)
      .where(eq(datasets.id, row.datasetId));
    await audit("dataset.item.update", "dataset", row.datasetId, {
      name: dataset?.name ?? null,
      item: itemId,
    });
    return null;
  });
}

export async function deleteItems(
  datasetId: string,
  itemIds: string[],
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const ids = z.array(id).min(1).max(500).parse(itemIds);
    const row = await locked(tx, datasetId);
    await tx
      .delete(datasetItems)
      .where(
        and(eq(datasetItems.datasetId, row.id), inArray(datasetItems.id, ids)),
      );
    await touch(tx, row.id);
    await audit("dataset.item.delete", "dataset", row.id, {
      name: row.name,
      items: ids.length,
    });
    return null;
  });
}

/** Requests run to megabytes, so few are held at once. */
const TRACE_BATCH = 10;

/** The text turns of each trace, with what it answered as the expected output. */
export async function addTraces(
  datasetId: string,
  traceIds: string[],
): Promise<ActionResult<{ added: number; skipped: number }>> {
  return write(async ({ tx, audit }) => {
    const ids = [
      ...new Set(z.array(z.string().max(80)).min(1).max(200).parse(traceIds)),
    ];
    const row = await locked(tx, datasetId);
    const known = await tx
      .select({ id: datasetItems.sourceTraceId })
      .from(datasetItems)
      .where(
        and(
          eq(datasetItems.datasetId, row.id),
          inArray(datasetItems.sourceTraceId, ids),
        ),
      );
    const seen = new Set(known.map((item) => item.id));
    const wanted = ids.filter((traceId) => !seen.has(traceId));
    const base = await nextItemTime(tx, row.id);
    let added = 0;
    for (let at = 0; at < wanted.length; at += TRACE_BATCH) {
      const stored = await loadRequests(wanted.slice(at, at + TRACE_BATCH), tx);
      const values = stored.flatMap(({ traceId, request, outputText }) => {
        const parsed = datasetItemInputSchema.safeParse({
          messages: chatMessages(requestMessages(request)),
          variables: {},
          expected: outputText || null,
        });
        return parsed.success
          ? [
              {
                datasetId: row.id,
                ...parsed.data,
                sourceTraceId: traceId,
                createdAt: new Date(base + wanted.indexOf(traceId)),
              },
            ]
          : [];
      });
      if (values.length === 0) continue;
      await tx.insert(datasetItems).values(values);
      added += values.length;
    }
    if (added === 0)
      throw new RefusedError(
        seen.size > 0 ? "Already in the dataset" : "No stored text to add",
      );
    await touch(tx, row.id);
    await audit("dataset.import", "dataset", row.id, {
      name: row.name,
      traces: added,
    });
    return { added, skipped: ids.length - added };
  });
}
