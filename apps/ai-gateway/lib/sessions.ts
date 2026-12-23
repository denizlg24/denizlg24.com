import "server-only";
import { desc, eq, type SQL, sql } from "drizzle-orm";
import { db, epochMs, rows, traces } from "./db";
import { RANGE_MS, type RangeKey } from "./range";
import { SESSION_PAGE, type SessionSort } from "./session-query";
import { isUuid } from "./traces";

export type SessionRow = {
  id: string;
  keyName: string;
  models: string[];
  turns: number;
  errors: number;
  live: number;
  input: number;
  cached: number;
  output: number;
  cost: number;
  first: number;
  last: number;
  preview: string;
};

export interface SessionQuery {
  range: RangeKey;
  q: string;
  keys: string[];
  models: string[];
  sort: { key: SessionSort; desc: boolean };
  page: number;
}

const ORDER: Record<SessionSort, SQL> = {
  last: sql`"last"`,
  turns: sql`"turns"`,
  input: sql`"input"`,
  output: sql`"output"`,
  cost: sql`"cost"`,
  span: sql`"last" - "first"`,
};

/**
 * Sorting a grouped query means grouping the whole window whatever the page,
 * so this pages by offset. The preview is read after, for one page only.
 */
export async function loadSessions(
  query: SessionQuery,
  now: number,
): Promise<{ rows: SessionRow[]; total: number }> {
  const where: SQL[] = [
    sql`${traces.sessionId} is not null`,
    sql`${traces.startedAt} >= ${new Date(now - RANGE_MS[query.range]).toISOString()}::timestamptz`,
  ];
  if (query.keys.length > 0) {
    where.push(
      sql`(${traces.keyId}::text = any(${sql.param(`{${query.keys.filter(isUuid).join(",")}}`)}::text[]))`,
    );
  }
  if (query.models.length > 0)
    where.push(
      sql`${traces.modelId} in (${sql.join(
        query.models.map((model) => sql`${model}`),
        sql`, `,
      )})`,
    );
  if (query.q) {
    const pattern = `%${query.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    where.push(
      sql`(${traces.sessionId} ilike ${pattern} or ${traces.inputPreview} ilike ${pattern})`,
    );
  }
  const found = await rows<Omit<SessionRow, "preview"> & { total: number }>(sql`
    with grouped as (
      select ${traces.sessionId} as "id",
        (array_agg(${traces.keyName}))[1] as "keyName",
        array_agg(distinct ${traces.modelId}) as "models",
        count(*)::float8 as "turns",
        count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
        count(*) filter (where ${traces.status} in ('queued', 'running'))::float8 as "live",
        coalesce(sum(${traces.promptTokens}), 0)::float8 as "input",
        coalesce(sum(${traces.cachedTokens}), 0)::float8 as "cached",
        coalesce(sum(${traces.completionTokens}), 0)::float8 as "output",
        coalesce(sum(${traces.cost}), 0)::float8 as "cost",
        (extract(epoch from min(${traces.startedAt})) * 1000)::float8 as "first",
        (extract(epoch from max(${traces.startedAt})) * 1000)::float8 as "last"
      from ${traces} where ${sql.join(where, sql` and `)}
      group by 1
    )
    select *, count(*) over ()::float8 as "total" from grouped
    order by ${ORDER[query.sort.key]} ${query.sort.desc ? sql`desc` : sql`asc`}, "id"
    limit ${SESSION_PAGE} offset ${query.page * SESSION_PAGE}`);
  if (found.length === 0) return { rows: [], total: 0 };
  const previews = await rows<{ id: string; preview: string }>(sql`
    select distinct on (${traces.sessionId}) ${traces.sessionId} as "id", ${traces.inputPreview} as "preview"
    from ${traces} where ${traces.sessionId} in (${sql.join(
      found.map((row) => sql`${row.id}`),
      sql`, `,
    )})
    order by ${traces.sessionId}, ${traces.startedAt}`);
  const byId = new Map(previews.map((row) => [row.id, row.preview]));
  return {
    total: found[0]?.total ?? 0,
    rows: found.map(({ total: _total, ...row }) => ({
      ...row,
      preview: byId.get(row.id) ?? "",
    })),
  };
}

export const SESSION_TURNS = 500;

export type SessionTotals = {
  turns: number;
  failed: number;
  live: number;
  input: number;
  cached: number;
  output: number;
  cost: number;
  busy: number;
  models: string[];
  first: number;
  last: number;
  end: number;
  toolCalls: number;
  /** The most used ones, with how often. */
  tools: { name: string; n: number }[];
  opening: { keyId: string | null; keyName: string; preview: string };
};

/** Figures of the whole session, however many turns it has. */
export async function loadSessionTotals(
  id: string,
): Promise<SessionTotals | null> {
  const mine = sql`${traces.sessionId} = ${id}`;
  const [found] = await rows<SessionTotals>(sql`
    with tools as (
      select name, count(*)::float8 as n from ${traces}, unnest(${traces.toolNames}) as name
      where ${mine} group by name
    )
    select count(*)::float8 as "turns",
      count(*) filter (where ${traces.status} = 'error')::float8 as "failed",
      count(*) filter (where ${traces.status} in ('queued', 'running'))::float8 as "live",
      coalesce(sum(${traces.promptTokens}), 0)::float8 as "input",
      coalesce(sum(${traces.cachedTokens}), 0)::float8 as "cached",
      coalesce(sum(${traces.completionTokens}), 0)::float8 as "output",
      coalesce(sum(${traces.cost}), 0)::float8 as "cost",
      coalesce(sum(${traces.durationMs}), 0)::float8 as "busy",
      array_agg(distinct ${traces.modelId}) as "models",
      (extract(epoch from min(${traces.startedAt})) * 1000)::float8 as "first",
      (extract(epoch from max(${traces.startedAt})) * 1000)::float8 as "last",
      max(extract(epoch from ${traces.startedAt}) * 1000 + coalesce(${traces.durationMs}, 0))::float8 as "end",
      (select coalesce(sum(n), 0)::float8 from tools) as "toolCalls",
      (select coalesce(json_agg(top), '[]') from (select name, n from tools order by n desc, name limit 2) as top) as "tools",
      (select json_build_object('keyId', ${traces.keyId}, 'keyName', ${traces.keyName}, 'preview', ${traces.inputPreview})
        from ${traces} where ${mine} order by ${traces.startedAt}, ${traces.id} limit 1) as "opening"
    from ${traces} where ${mine}`);
  return found && found.turns > 0 ? found : null;
}

/** The newest turns, oldest of them first. */
export async function loadSession(id: string) {
  const found = await db()
    .select({
      id: traces.id,
      keyId: traces.keyId,
      keyName: traces.keyName,
      modelId: traces.modelId,
      endpoint: traces.endpoint,
      status: traces.status,
      errorType: traces.errorType,
      startedAt: epochMs(traces.startedAt),
      durationMs: traces.durationMs,
      queueMs: traces.queueMs,
      ttftMs: traces.ttftMs,
      promptTokens: traces.promptTokens,
      cachedTokens: traces.cachedTokens,
      completionTokens: traces.completionTokens,
      cost: traces.cost,
      toolNames: traces.toolNames,
      inputPreview: traces.inputPreview,
      outputPreview: traces.outputPreview,
      userAgent: traces.userAgent,
    })
    .from(traces)
    .where(eq(traces.sessionId, id))
    .orderBy(desc(traces.startedAt), desc(traces.id))
    .limit(SESSION_TURNS);
  return found.reverse();
}
export type SessionTurn = Awaited<ReturnType<typeof loadSession>>[number];
