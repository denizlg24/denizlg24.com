import "server-only";
import type { SortState } from "@repo/console/sort";
import type {
  Endpoint,
  TraceSource,
  TraceStatus,
} from "@repo/llm-core/contract";
import type { JsonValue } from "@repo/llm-core/schema";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import {
  apiKeys,
  db,
  epochMs,
  models,
  rows,
  scores,
  spans,
  tracePayloads,
  traces,
} from "./db";
import {
  type Cursor,
  decodeCursor,
  encodeCursor,
  exportSort,
  filterWindow,
  parseTraceFilter,
  parseTraceSort,
  type TraceFilter,
  type TraceSort,
} from "./filters";
import { bucketStarts, windowOf } from "./range";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

/** A text[] parameter; drizzle would spread a plain array into a row. */
export function textArray(values: readonly string[]): SQL {
  return sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

function searchCondition(query: string): SQL {
  if (query.startsWith("tr_")) return eq(traces.id, query);
  const pattern = `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
  return sql`(${traces.inputPreview} ilike ${pattern} or ${traces.outputPreview} ilike ${pattern} or ${traces.sessionId} = ${query} or ${traces.errorMessage} ilike ${pattern})`;
}

/** Everything but the time window. */
function filterConditions(filter: TraceFilter): SQL[] {
  const where: SQL[] = [];
  if (filter.q) where.push(searchCondition(filter.q));
  if (filter.keys.length > 0) {
    const ids = filter.keys.filter(isUuid);
    const names = filter.keys.filter((key) => !isUuid(key));
    const parts: SQL[] = [];
    if (ids.length > 0) parts.push(inArray(traces.keyId, ids));
    if (names.length > 0) parts.push(inArray(traces.keyName, names));
    where.push(sql`(${sql.join(parts, sql` or `)})`);
  }
  if (filter.models.length > 0)
    where.push(inArray(traces.modelId, filter.models));
  if (filter.statuses.length > 0)
    where.push(inArray(traces.status, filter.statuses));
  if (filter.endpoints.length > 0)
    where.push(inArray(traces.endpoint, filter.endpoints));
  if (filter.sources.length > 0)
    where.push(inArray(traces.source, filter.sources));
  if (filter.tags.length > 0)
    where.push(sql`${traces.tags} && ${textArray(filter.tags)}`);
  if (filter.tools.length > 0)
    where.push(sql`${traces.toolNames} && ${textArray(filter.tools)}`);
  if (filter.errors.length > 0)
    where.push(inArray(traces.errorType, filter.errors));
  if (filter.session) where.push(eq(traces.sessionId, filter.session));
  if (filter.user) where.push(eq(traces.userId, filter.user));
  if (isUuid(filter.prompt)) where.push(eq(traces.promptId, filter.prompt));
  if (filter.promptVersion !== null)
    where.push(eq(traces.promptVersion, filter.promptVersion));
  if (isUuid(filter.run)) where.push(eq(traces.evalRunId, filter.run));
  return where;
}

const at = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;

function whereOf(filter: TraceFilter, now: number): SQL[] {
  const conditions = filterConditions(filter);
  // An id is the whole answer, whatever the range says.
  if (filter.q.startsWith("tr_")) return conditions;
  const { from, to } = filterWindow(filter, now);
  return [
    sql`${traces.startedAt} >= ${at(from)}`,
    sql`${traces.startedAt} <= ${at(to)}`,
    ...conditions,
  ];
}

interface SortColumn {
  column: SQL;
  /** The column as text and back, exactly. */
  text: SQL<string | null>;
  parse: (value: string) => SQL;
  nullable: boolean;
}

const numeric = (column: SQL, nullable = true): SortColumn => ({
  column,
  text: sql<string | null>`${column}::text`,
  parse: (value) => sql`${value}::float8`,
  nullable,
});

const SORT_COLUMNS: Record<TraceSort, SortColumn> = {
  started: {
    column: sql`${traces.startedAt}`,
    text: sql<string>`to_char(${traces.startedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    parse: (value) => sql`${value}::timestamptz`,
    nullable: false,
  },
  duration: numeric(sql`${traces.durationMs}`),
  ttft: numeric(sql`${traces.ttftMs}`),
  input: numeric(sql`${traces.promptTokens}`),
  output: numeric(sql`${traces.completionTokens}`),
  cost: numeric(sql`${traces.cost}`),
};

export interface TraceRow {
  id: string;
  keyId: string | null;
  keyName: string;
  modelId: string;
  endpoint: Endpoint;
  source: TraceSource;
  status: TraceStatus;
  httpStatus: number | null;
  errorType: string | null;
  stream: boolean;
  startedAt: number;
  queueMs: number | null;
  ttftMs: number | null;
  durationMs: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  cost: number | null;
  sessionId: string | null;
  tags: string[];
  toolNames: string[];
  inputPreview: string;
  outputPreview: string;
}

const ROW_COLUMNS = {
  id: traces.id,
  keyId: traces.keyId,
  keyName: traces.keyName,
  modelId: traces.modelId,
  endpoint: traces.endpoint,
  source: traces.source,
  status: traces.status,
  httpStatus: traces.httpStatus,
  errorType: traces.errorType,
  stream: traces.stream,
  startedAt: epochMs(traces.startedAt),
  queueMs: traces.queueMs,
  ttftMs: traces.ttftMs,
  durationMs: traces.durationMs,
  promptTokens: traces.promptTokens,
  cachedTokens: traces.cachedTokens,
  completionTokens: traces.completionTokens,
  cost: traces.cost,
  sessionId: traces.sessionId,
  tags: traces.tags,
  toolNames: traces.toolNames,
  inputPreview: traces.inputPreview,
  outputPreview: traces.outputPreview,
};

export const TRACE_PAGE = 50;

export interface TracePage {
  rows: TraceRow[];
  /** Cursors for the page after and before this one, when there is one. */
  after: string | null;
  before: string | null;
}

/** Rows past the cursor. Empty values come last in either direction of the sort. */
function keyset(
  sort: SortState<TraceSort>,
  cursor: Cursor,
  forward: boolean,
): SQL {
  const { column, parse, nullable } = SORT_COLUMNS[sort.key];
  const beyond = sort.desc === forward ? sql`<` : sql`>`;
  if (cursor.value === null) {
    const rest = sql`(${column} is null and ${traces.id} ${beyond} ${cursor.id})`;
    return forward ? rest : sql`(${column} is not null or ${rest})`;
  }
  const rest = sql`(${column}, ${traces.id}) ${beyond} (${parse(cursor.value)}, ${cursor.id})`;
  return nullable && forward ? sql`(${rest} or ${column} is null)` : rest;
}

async function readPage(
  filter: TraceFilter,
  sort: SortState<TraceSort>,
  now: number,
  cursor: Cursor | null,
  forward: boolean,
  limit: number,
) {
  const { column, text, nullable } = SORT_COLUMNS[sort.key];
  const where = whereOf(filter, now);
  if (cursor) where.push(keyset(sort, cursor, forward));
  const direction = sort.desc === forward ? sql`desc` : sql`asc`;
  // The index on the start time is only used when no order of nulls is named.
  const nulls = !nullable
    ? sql``
    : forward
      ? sql`nulls last`
      : sql`nulls first`;
  return db()
    .select({ ...ROW_COLUMNS, cursor: text })
    .from(traces)
    .where(and(...where))
    .orderBy(
      sql`${column} ${direction} ${nulls}`,
      sql`${traces.id} ${direction}`,
    )
    .limit(limit);
}

export async function loadTracePage(
  params: URLSearchParams,
  now: number,
  size = TRACE_PAGE,
): Promise<TracePage> {
  const filter = parseTraceFilter(params);
  const sort = parseTraceSort(params);
  const after = decodeCursor(params.get("after"));
  const before = after ? null : decodeCursor(params.get("before"));
  const forward = before === null;
  const found = await readPage(
    filter,
    sort,
    now,
    after ?? before,
    forward,
    size + 1,
  );
  const more = found.length > size;
  const page = found.slice(0, size);
  if (!forward) page.reverse();
  const first = page[0];
  const last = page.at(-1);
  const hasAfter = forward ? more : true;
  const hasBefore = forward ? after !== null : more;
  return {
    rows: page.map(({ cursor: _cursor, ...row }) => row),
    after:
      hasAfter && last
        ? encodeCursor({ value: last.cursor, id: last.id })
        : null,
    before:
      hasBefore && first
        ? encodeCursor({ value: first.cursor, id: first.id })
        : null,
  };
}

/** Batches of the filter in order, for the export. */
export async function* streamTraces(
  params: URLSearchParams,
  now: number,
  batch: number,
): AsyncGenerator<TraceRow[]> {
  const filter = parseTraceFilter(params);
  const sort = exportSort(params);
  let cursor: Cursor | null = null;
  while (true) {
    const found: Awaited<ReturnType<typeof readPage>> = await readPage(
      filter,
      sort,
      now,
      cursor,
      true,
      batch,
    );
    if (found.length > 0) yield found.map(({ cursor: _cursor, ...row }) => row);
    const last = found.at(-1);
    if (!last || found.length < batch) return;
    cursor = { value: last.cursor, id: last.id };
  }
}

export async function loadPayloads(ids: string[]) {
  if (ids.length === 0) return new Map<string, never>();
  const found = await db()
    .select({
      traceId: tracePayloads.traceId,
      request: tracePayloads.request,
      response: tracePayloads.response,
    })
    .from(tracePayloads)
    .where(inArray(tracePayloads.traceId, ids));
  return new Map(found.map((row) => [row.traceId, row]));
}

export interface HistogramPoint {
  at: number;
  ok: number;
  error: number;
  rejected: number;
  cancelled: number;
  live: number;
}

export async function loadTraceHistogram(
  params: URLSearchParams,
  now: number,
): Promise<{ points: HistogramPoint[]; bucket: number; total: number }> {
  const filter = parseTraceFilter(params);
  const { from, to } = filterWindow(filter, now);
  const window = windowOf(from, to, 96);
  const found = await rows<{ at: number; status: TraceStatus; n: number }>(sql`
    select floor(extract(epoch from ${traces.startedAt}) * 1000 / ${window.bucket}::float8)::float8 * ${window.bucket}::float8 as at,
      ${traces.status} as status, count(*)::int as n
    from ${traces} where ${and(...whereOf(filter, now))}
    group by 1, 2`);
  const points = new Map<number, HistogramPoint>(
    bucketStarts(window).map((start) => [
      start,
      { at: start, ok: 0, error: 0, rejected: 0, cancelled: 0, live: 0 },
    ]),
  );
  let total = 0;
  for (const row of found) {
    total += row.n;
    const point = points.get(row.at);
    if (!point) continue;
    if (row.status === "queued" || row.status === "running")
      point.live += row.n;
    else point[row.status] += row.n;
  }
  return { points: [...points.values()], bucket: window.bucket, total };
}

export interface TraceFacets {
  keys: { value: string; label: string; gone: boolean }[];
  models: string[];
  tags: string[];
  tools: string[];
  errors: string[];
}

const RECENT = 20_000;

/** Records give the keys and models; the rest is what recent traces hold. */
export const loadTraceFacets = cache(async (): Promise<TraceFacets> => {
  await connection();
  const [keys, modelRows, recent] = await Promise.all([
    db()
      .select({
        value: apiKeys.id,
        label: apiKeys.name,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .orderBy(asc(apiKeys.name)),
    db().select({ id: models.id }).from(models).orderBy(asc(models.id)),
    rows<{ kind: "tag" | "tool" | "error" | "model"; value: string }>(sql`
      with recent as materialized (
        select ${traces.tags} as tags, ${traces.toolNames} as tools, ${traces.errorType} as error, ${traces.modelId} as model
        from ${traces} order by ${traces.startedAt} desc limit ${RECENT}
      )
      select distinct 'tag' as kind, unnest(tags) as value from recent
      union select distinct 'tool', unnest(tools) from recent
      union select distinct 'error', error from recent where error is not null
      union select distinct 'model', model from recent
      order by 1, 2`),
  ]);
  const of = (kind: string) =>
    recent.filter((row) => row.kind === kind).map((row) => row.value);
  return {
    keys: keys.map((key) => ({
      value: key.value,
      label: key.label,
      gone: key.revokedAt !== null,
    })),
    models: [...new Set([...modelRows.map((row) => row.id), ...of("model")])],
    tags: of("tag"),
    tools: of("tool"),
    errors: of("error"),
  };
});

export interface TraceScore {
  id: string;
  name: string;
  value: number;
  comment: string | null;
  source: "human" | "api" | "evaluator";
  at: number;
}

export interface TraceSpan {
  id: number;
  name: string;
  offsetMs: number;
  durationMs: number;
  attributes: { [key: string]: JsonValue };
}

export interface TraceDetail extends TraceRow {
  modelRevision: number | null;
  errorMessage: string | null;
  finishedAt: number | null;
  promptMs: number | null;
  predictedMs: number | null;
  draftTokens: number | null;
  draftAccepted: number | null;
  finishReason: string | null;
  params: { [key: string]: JsonValue } | null;
  userId: string | null;
  metadata: { [key: string]: JsonValue } | null;
  promptId: string | null;
  promptVersion: number | null;
  evalRunId: string | null;
  userAgent: string | null;
  clientIp: string | null;
}

export const loadTrace = cache(
  async (id: string): Promise<TraceDetail | null> => {
    const [row] = await db()
      .select({
        ...ROW_COLUMNS,
        modelRevision: traces.modelRevision,
        errorMessage: traces.errorMessage,
        finishedAt: sql<
          number | null
        >`(extract(epoch from ${traces.finishedAt}) * 1000)::float8`,
        promptMs: traces.promptMs,
        predictedMs: traces.predictedMs,
        draftTokens: traces.draftTokens,
        draftAccepted: traces.draftAccepted,
        finishReason: traces.finishReason,
        params: traces.params,
        userId: traces.userId,
        metadata: traces.metadata,
        promptId: traces.promptId,
        promptVersion: traces.promptVersion,
        evalRunId: traces.evalRunId,
        userAgent: traces.userAgent,
        clientIp: traces.clientIp,
      })
      .from(traces)
      .where(eq(traces.id, id));
    return row ?? null;
  },
);

export const loadPayload = cache(async (id: string) => {
  const [row] = await db()
    .select()
    .from(tracePayloads)
    .where(eq(tracePayloads.traceId, id));
  return row ?? null;
});

export async function loadSpans(id: string): Promise<TraceSpan[]> {
  return db()
    .select({
      id: spans.id,
      name: spans.name,
      offsetMs: spans.offsetMs,
      durationMs: spans.durationMs,
      attributes: spans.attributes,
    })
    .from(spans)
    .where(eq(spans.traceId, id))
    .orderBy(asc(spans.offsetMs), asc(spans.id));
}

export async function loadScores(id: string): Promise<TraceScore[]> {
  return db()
    .select({
      id: scores.id,
      name: scores.name,
      value: scores.value,
      comment: scores.comment,
      source: scores.source,
      at: epochMs(scores.createdAt),
    })
    .from(scores)
    .where(eq(scores.traceId, id))
    .orderBy(asc(scores.name));
}

export async function loadScoreNames(): Promise<string[]> {
  const found = await rows<{ name: string }>(
    sql`select ${scores.name} as name from ${scores} group by 1 order by count(*) desc limit 50`,
  );
  return found.map((row) => row.name);
}

/** The traces either side of this one in the list it was opened from. */
export async function loadNeighbours(
  id: string,
  params: URLSearchParams,
  now: number,
): Promise<{ previous: string | null; next: string | null }> {
  const filter = parseTraceFilter(params, "30d");
  const sort = parseTraceSort(params);
  const { text } = SORT_COLUMNS[sort.key];
  const [self] = await db()
    .select({ value: text })
    .from(traces)
    .where(eq(traces.id, id));
  if (!self) return { previous: null, next: null };
  const cursor = { value: self.value, id };
  const [previous, next] = await Promise.all([
    readPage(filter, sort, now, cursor, false, 1),
    readPage(filter, sort, now, cursor, true, 1),
  ]);
  return { previous: previous[0]?.id ?? null, next: next[0]?.id ?? null };
}
