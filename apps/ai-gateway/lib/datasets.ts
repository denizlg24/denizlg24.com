import "server-only";
import type { ChatMessage } from "@repo/llm-core/contract";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import { datasetItems, datasets, db, epochMs, evalRuns } from "./db";

export interface DatasetRow {
  id: string;
  name: string;
  description: string;
  items: number;
  expected: number;
  runs: number;
  createdAt: number;
  updatedAt: number;
}

export const loadDatasets = cache(async (): Promise<DatasetRow[]> => {
  await connection();
  const [found, items, runs] = await Promise.all([
    db()
      .select({
        id: datasets.id,
        name: datasets.name,
        description: datasets.description,
        createdAt: epochMs(datasets.createdAt),
        updatedAt: epochMs(datasets.updatedAt),
      })
      .from(datasets)
      .orderBy(asc(datasets.name)),
    db()
      .select({
        id: datasetItems.datasetId,
        n: count(),
        expected: count(datasetItems.expected),
      })
      .from(datasetItems)
      .groupBy(datasetItems.datasetId),
    db()
      .select({ id: evalRuns.datasetId, n: count() })
      .from(evalRuns)
      .groupBy(evalRuns.datasetId),
  ]);
  return found.map((dataset) => {
    const item = items.find((row) => row.id === dataset.id);
    return {
      ...dataset,
      items: item?.n ?? 0,
      expected: item?.expected ?? 0,
      runs: runs.find((row) => row.id === dataset.id)?.n ?? 0,
    };
  });
});

export async function loadDataset(id: string): Promise<DatasetRow | null> {
  return (await loadDatasets()).find((dataset) => dataset.id === id) ?? null;
}

export interface DatasetItem {
  id: string;
  messages: ChatMessage[];
  variables: Record<string, string>;
  expected: string | null;
  sourceTraceId: string | null;
  at: number;
}

const ITEM_COLUMNS = {
  id: datasetItems.id,
  messages: datasetItems.messages,
  variables: datasetItems.variables,
  expected: datasetItems.expected,
  sourceTraceId: datasetItems.sourceTraceId,
  at: epochMs(datasetItems.createdAt),
};

export const ITEM_PAGE = 50;

export async function loadItems(
  datasetId: string,
  options: { q: string; expected: "yes" | "no" | null; page: number },
): Promise<{ items: DatasetItem[]; total: number }> {
  const where = [sql`${datasetItems.datasetId} = ${datasetId}`];
  if (options.q) {
    const pattern = `%${options.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    where.push(
      sql`(${datasetItems.messages}::text ilike ${pattern} or ${datasetItems.expected} ilike ${pattern} or ${datasetItems.sourceTraceId} = ${options.q})`,
    );
  }
  if (options.expected === "yes")
    where.push(sql`${datasetItems.expected} is not null`);
  if (options.expected === "no")
    where.push(sql`${datasetItems.expected} is null`);
  const condition = sql.join(where, sql` and `);
  const [items, totals] = await Promise.all([
    db()
      .select(ITEM_COLUMNS)
      .from(datasetItems)
      .where(condition)
      .orderBy(asc(datasetItems.createdAt), asc(datasetItems.id))
      .limit(ITEM_PAGE)
      .offset(options.page * ITEM_PAGE),
    db().select({ n: count() }).from(datasetItems).where(condition),
  ]);
  return { items, total: totals[0]?.n ?? 0 };
}

/** Every item in the list's order, a batch at a time. */
export async function* streamItems(datasetId: string, batch: number) {
  let after: { at: string; id: string } | null = null;
  while (true) {
    const found: {
      id: string;
      at: string;
      messages: ChatMessage[];
      variables: Record<string, string>;
      expected: string | null;
    }[] = await db()
      .select({
        id: datasetItems.id,
        at: sql<string>`${datasetItems.createdAt}::text`,
        messages: datasetItems.messages,
        variables: datasetItems.variables,
        expected: datasetItems.expected,
      })
      .from(datasetItems)
      .where(
        and(
          eq(datasetItems.datasetId, datasetId),
          after
            ? sql`(${datasetItems.createdAt}, ${datasetItems.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(datasetItems.createdAt), asc(datasetItems.id))
      .limit(batch);
    if (found.length > 0) yield found;
    const last = found.at(-1);
    if (!last || found.length < batch) return;
    after = { at: last.at, id: last.id };
  }
}

/** The datasets a trace is already an item of. */
export async function datasetsOf(traceId: string): Promise<Set<string>> {
  const found = await db()
    .selectDistinct({ id: datasetItems.datasetId })
    .from(datasetItems)
    .where(eq(datasetItems.sourceTraceId, traceId));
  return new Set(found.map((row) => row.id));
}
