import "server-only";
import type { ModelParams, Scorer } from "@repo/llm-core/contract";
import { and, desc, eq, gt, inArray, ne, type SQL, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import {
  datasetItems,
  datasets,
  db,
  epochMs,
  evalResults,
  evalRuns,
  prompts,
  rows,
} from "./db";
import { timeLeft } from "./eval-progress";
import {
  type CompareQuery,
  RESULT_PAGE,
  type ResultQuery,
  type ResultShow,
} from "./eval-query";
import { isLive } from "./labels";
import { isUuid } from "./traces";

const RUN_COLUMNS = {
  id: evalRuns.id,
  name: evalRuns.name,
  datasetId: evalRuns.datasetId,
  datasetName: datasets.name,
  modelId: evalRuns.modelId,
  modelRevision: evalRuns.modelRevision,
  promptId: evalRuns.promptId,
  promptVersion: evalRuns.promptVersion,
  promptName: prompts.name,
  params: evalRuns.params,
  scorers: evalRuns.scorers,
  status: evalRuns.status,
  total: evalRuns.total,
  completed: evalRuns.completed,
  failed: evalRuns.failed,
  summary: evalRuns.summary,
  error: evalRuns.error,
  createdAt: epochMs(evalRuns.createdAt),
  startedAt: sql<number | null>`${epochMs(evalRuns.startedAt)}`,
  finishedAt: sql<number | null>`${epochMs(evalRuns.finishedAt)}`,
};

export interface RunRow {
  id: string;
  name: string;
  datasetId: string;
  datasetName: string;
  modelId: string;
  modelRevision: number | null;
  promptId: string | null;
  promptVersion: number | null;
  promptName: string | null;
  params: ModelParams;
  scorers: Scorer[];
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  total: number;
  completed: number;
  failed: number;
  summary: Record<string, number>;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

const selectRuns = () =>
  db()
    .select(RUN_COLUMNS)
    .from(evalRuns)
    .innerJoin(datasets, eq(datasets.id, evalRuns.datasetId))
    .leftJoin(prompts, eq(prompts.id, evalRuns.promptId));

export const loadRuns = cache(async (): Promise<RunRow[]> => {
  await connection();
  return selectRuns().orderBy(desc(evalRuns.createdAt)).limit(500);
});

/** By id, in the order asked for; the list above stops at the newest. */
export async function loadRunsById(ids: readonly string[]): Promise<RunRow[]> {
  await connection();
  const wanted = [...new Set(ids)].filter(isUuid);
  if (wanted.length === 0) return [];
  const found = await selectRuns().where(inArray(evalRuns.id, wanted));
  return wanted.flatMap((id) => found.find((run) => run.id === id) ?? []);
}

export const loadRun = cache(async (id: string): Promise<RunRow | null> => {
  return (await loadRunsById([id]))[0] ?? null;
});

/** The newest other run of the same dataset that has scores to compare with. */
export async function loadCounterpart(run: RunRow): Promise<string | null> {
  const [found] = await db()
    .select({ id: evalRuns.id })
    .from(evalRuns)
    .where(
      and(
        eq(evalRuns.datasetId, run.datasetId),
        ne(evalRuns.id, run.id),
        gt(evalRuns.completed, 0),
      ),
    )
    .orderBy(desc(evalRuns.createdAt))
    .limit(1);
  return found?.id ?? null;
}

export interface RunProgress {
  status: RunRow["status"];
  total: number;
  completed: number;
  failed: number;
  summary: Record<string, number>;
  startedAt: number | null;
  finishedAt: number | null;
  median: number | null;
  leftMs: number | null;
}

/** All of a run that moves while it goes, without its results. */
export async function loadProgress(id: string): Promise<RunProgress | null> {
  if (!isUuid(id)) return null;
  const [row] = await db()
    .select({
      status: evalRuns.status,
      total: evalRuns.total,
      completed: evalRuns.completed,
      failed: evalRuns.failed,
      summary: evalRuns.summary,
      startedAt: RUN_COLUMNS.startedAt,
      finishedAt: RUN_COLUMNS.finishedAt,
      median: sql<
        number | null
      >`(select percentile_cont(0.5) within group (order by r.duration_ms) from ${evalResults} r where r.run_id = ${id})`,
    })
    .from(evalRuns)
    .where(eq(evalRuns.id, id));
  if (!row) return null;
  return {
    ...row,
    leftMs: isLive(row.status) ? timeLeft(row, Date.now()) : null,
  };
}

/** The question of an item, read out of its turns in the database. */
const inputText = sql`coalesce(
  (select turn->>'content' from jsonb_array_elements(i.messages) with ordinality as turns(turn, n)
    where turn->>'role' = 'user' order by n desc limit 1),
  i.messages->-1->>'content', '')`;

/** Enough for a row; opening one reads the rest. */
const ROW_CHARS = 300;
const COMPARE_CHARS = 600;
const DETAIL_CHARS = 50_000;

const like = (query: string) =>
  `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;

export type ResultRow = {
  itemId: string;
  /** Its place in the dataset, whatever the list is sorted by. */
  number: number;
  input: string;
  output: string;
  error: string | null;
  scores: Record<string, number>;
  durationMs: number | null;
};

const LOW = sql`exists (select 1 from jsonb_each_text(r.scores) as s(name, value) where s.value::float8 < 0.5)`;
const SHOW: Record<ResultShow, SQL> = {
  low: LOW,
  error: sql`r.error is not null`,
  good: sql`(r.error is null and not ${LOW})`,
};

/** One page of a run's results. The texts are read for that page only. */
export async function loadResults(
  runId: string,
  query: ResultQuery,
): Promise<{ rows: ResultRow[]; total: number }> {
  const where: SQL[] = [];
  if (query.show.length > 0)
    where.push(
      sql`(${sql.join(
        query.show.map((show) => SHOW[show]),
        sql` or `,
      )})`,
    );
  if (query.q) {
    const pattern = like(query.q);
    where.push(
      sql`(r.output ilike ${pattern} or r.error ilike ${pattern} or i.expected ilike ${pattern} or r.comments::text ilike ${pattern} or ${inputText} ilike ${pattern})`,
    );
  }
  const direction = query.sort.desc ? sql`desc` : sql`asc`;
  const by =
    query.sort.key === "item"
      ? sql`n.number`
      : query.sort.key === "time"
        ? sql`r.duration_ms`
        : sql`(r.scores->>${query.sort.key})::float8`;
  const found = await rows<ResultRow & { matches: number }>(sql`
    with numbered as (
      select r.item_id, row_number() over (order by i.created_at, i.id) as number
      from ${evalResults} r join ${datasetItems} i on i.id = r.item_id
      where r.run_id = ${runId}
    ), page as materialized (
      select n.item_id, n.number,
        row_number() over (order by ${by} ${direction} nulls last, n.number) as place,
        count(*) over () as matches
      from numbered n
      join ${evalResults} r on r.run_id = ${runId} and r.item_id = n.item_id
      join ${datasetItems} i on i.id = n.item_id
      where ${where.length > 0 ? sql.join(where, sql` and `) : sql`true`}
      order by place limit ${RESULT_PAGE} offset ${query.page * RESULT_PAGE}
    )
    select p.item_id::text as "itemId", p.number::float8 as "number", p.matches::float8 as "matches",
      left(${inputText}, ${ROW_CHARS}) as "input", left(r.output, ${ROW_CHARS}) as "output",
      left(r.error, ${ROW_CHARS}) as "error", r.scores as "scores", r.duration_ms as "durationMs"
    from page p
    join ${evalResults} r on r.run_id = ${runId} and r.item_id = p.item_id
    join ${datasetItems} i on i.id = p.item_id
    order by p.place`);
  return {
    total: found[0]?.matches ?? 0,
    rows: found.map(({ matches: _matches, ...row }) => row),
  };
}

export type ResultDetail = {
  input: string;
  output: string;
  expected: string | null;
  error: string | null;
  comments: Record<string, string>;
  traceId: string | null;
  /** Some text was longer than this shows; the trace has all of it. */
  clipped: boolean;
};

export async function loadResult(
  runId: string,
  itemId: string,
): Promise<ResultDetail | null> {
  if (!isUuid(runId) || !isUuid(itemId)) return null;
  const [found] = await rows<ResultDetail>(sql`
    select left(input, ${DETAIL_CHARS}) as "input", left(output, ${DETAIL_CHARS}) as "output",
      left(expected, ${DETAIL_CHARS}) as "expected", left(error, ${DETAIL_CHARS}) as "error",
      comments, trace_id as "traceId",
      greatest(length(input), length(output), length(expected), length(error)) > ${DETAIL_CHARS} as "clipped"
    from (
      select ${inputText} as input, r.output, i.expected, r.error, r.comments, r.trace_id
      from ${evalResults} r join ${datasetItems} i on i.id = r.item_id
      where r.run_id = ${runId} and r.item_id = ${itemId}
    ) as found`);
  return found ?? null;
}

export type ComparedResult = {
  output: string;
  error: string | null;
  scores: Record<string, number>;
  durationMs: number | null;
  traceId: string | null;
};

export interface ComparedItem {
  itemId: string;
  input: string;
  expected: string | null;
  results: Record<string, ComparedResult>;
}

/** One page of the items some runs share, held against the first of the runs. */
export async function loadComparison(
  runIds: readonly string[],
  query: CompareQuery,
): Promise<{ items: ComparedItem[]; matches: number; total: number }> {
  const [base] = runIds;
  if (base === undefined) return { items: [], matches: 0, total: 0 };
  const ids = sql.join(
    runIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const show: Record<CompareQuery["show"][number], SQL> = {
    worse: sql`least_other < base - 0.005`,
    better: sql`most_other > base + 0.005`,
    differs: sql`(answers > 1 or runs < ${runIds.length})`,
  };
  const where: SQL[] = [];
  if (query.show.length > 0)
    where.push(
      sql`(${sql.join(
        query.show.map((key) => show[key]),
        sql` or `,
      )})`,
    );
  if (query.q) where.push(sql`found`);
  const pattern = like(query.q);
  const page = await rows<{
    itemId: string | null;
    matches: number;
    total: number;
  }>(sql`
    with items as materialized (
      select r.item_id, min(i.created_at) as created_at, count(*) as runs,
        count(distinct md5(r.output)) as answers,
        max(m.mean) filter (where r.run_id = ${base}::uuid) as base,
        min(m.mean) filter (where r.run_id <> ${base}::uuid) as least_other,
        max(m.mean) filter (where r.run_id <> ${base}::uuid) as most_other,
        ${
          query.q
            ? sql`bool_or(r.output ilike ${pattern} or i.expected ilike ${pattern} or ${inputText} ilike ${pattern})`
            : sql`true`
        } as found
      from ${evalResults} r join ${datasetItems} i on i.id = r.item_id
      cross join lateral (select avg(s.value::float8) as mean from jsonb_each_text(r.scores) as s(name, value)) as m
      where r.run_id in (${ids}) group by r.item_id
    ), matched as (
      select item_id, created_at from items where ${where.length > 0 ? sql.join(where, sql` and `) : sql`true`}
    )
    select p.item_id::text as "itemId",
      (select count(*) from matched)::float8 as "matches", (select count(*) from items)::float8 as "total"
    from (select 1) as one left join (
      select * from matched order by created_at, item_id
      limit ${RESULT_PAGE} offset ${query.page * RESULT_PAGE}
    ) as p on true
    order by p.created_at, p.item_id`);
  const totals = { matches: page[0]?.matches ?? 0, total: page[0]?.total ?? 0 };
  const shown = page.flatMap((row) => (row.itemId ? [row.itemId] : []));
  if (shown.length === 0) return { items: [], ...totals };
  const found = await rows<
    ComparedResult & {
      runId: string;
      itemId: string;
      input: string;
      expected: string | null;
    }
  >(sql`
    select r.run_id::text as "runId", r.item_id::text as "itemId",
      left(${inputText}, ${COMPARE_CHARS}) as "input", left(i.expected, ${COMPARE_CHARS}) as "expected",
      left(r.output, ${COMPARE_CHARS}) as "output", left(r.error, ${COMPARE_CHARS}) as "error",
      r.scores as "scores", r.duration_ms as "durationMs", r.trace_id as "traceId"
    from ${evalResults} r join ${datasetItems} i on i.id = r.item_id
    where r.run_id in (${ids}) and r.item_id in (${sql.join(
      shown.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return {
    ...totals,
    items: shown.flatMap((itemId): ComparedItem[] => {
      const results = found.filter((row) => row.itemId === itemId);
      const [first] = results;
      if (!first) return [];
      return [
        {
          itemId,
          input: first.input,
          expected: first.expected,
          results: Object.fromEntries(
            results.map(
              ({ runId, output, error, scores, durationMs, traceId }) => [
                runId,
                { output, error, scores, durationMs, traceId },
              ],
            ),
          ),
        },
      ];
    }),
  };
}
