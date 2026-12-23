import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { rows, traces } from "./db";
import { bucketStarts, type Window } from "./range";

/** A slice of traces every figure and chart of a page shares. */
export interface Scope {
  keyId?: string;
  modelId?: string;
  promptId?: string;
}

function scoped(scope: Scope, from: number, to: number): SQL {
  const parts = [
    sql`${traces.startedAt} >= ${new Date(from).toISOString()}::timestamptz`,
    sql`${traces.startedAt} <= ${new Date(to).toISOString()}::timestamptz`,
  ];
  if (scope.keyId) parts.push(sql`${traces.keyId} = ${scope.keyId}`);
  if (scope.modelId) parts.push(sql`${traces.modelId} = ${scope.modelId}`);
  if (scope.promptId) parts.push(sql`${traces.promptId} = ${scope.promptId}`);
  return sql.join(parts, sql` and `);
}

const bucketOf = (window: Window) =>
  sql`floor(extract(epoch from ${traces.startedAt}) * 1000 / ${window.bucket}::float8)::float8 * ${window.bucket}::float8`;

export type Totals = {
  requests: number;
  errors: number;
  rejected: number;
  cancelled: number;
  input: number;
  cached: number;
  output: number;
  cost: number;
  ttftP50: number | null;
  ttftP95: number | null;
  durationP50: number | null;
  durationP95: number | null;
  tokensPerSecond: number | null;
  queueP95: number | null;
  acceptance: number | null;
};

const TOTAL_COLUMNS = sql`
  count(*)::float8 as "requests",
  count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
  count(*) filter (where ${traces.status} = 'rejected')::float8 as "rejected",
  count(*) filter (where ${traces.status} = 'cancelled')::float8 as "cancelled",
  coalesce(sum(${traces.promptTokens}), 0)::float8 as "input",
  coalesce(sum(${traces.cachedTokens}), 0)::float8 as "cached",
  coalesce(sum(${traces.completionTokens}), 0)::float8 as "output",
  coalesce(sum(${traces.cost}), 0)::float8 as "cost",
  percentile_cont(0.5) within group (order by ${traces.ttftMs}) as "ttftP50",
  percentile_cont(0.95) within group (order by ${traces.ttftMs}) as "ttftP95",
  percentile_cont(0.5) within group (order by ${traces.durationMs}) filter (where ${traces.status} = 'ok') as "durationP50",
  percentile_cont(0.95) within group (order by ${traces.durationMs}) filter (where ${traces.status} = 'ok') as "durationP95",
  (sum(${traces.completionTokens}) filter (where ${traces.predictedMs} > 0) / nullif(sum(${traces.predictedMs}) filter (where ${traces.completionTokens} > 0), 0) * 1000)::float8 as "tokensPerSecond",
  percentile_cont(0.95) within group (order by ${traces.queueMs}) as "queueP95",
  (sum(${traces.draftAccepted})::float8 / nullif(sum(${traces.draftTokens}), 0))::float8 as "acceptance"`;

const NO_TOTALS: Totals = {
  requests: 0,
  errors: 0,
  rejected: 0,
  cancelled: 0,
  input: 0,
  cached: 0,
  output: 0,
  cost: 0,
  ttftP50: null,
  ttftP95: null,
  durationP50: null,
  durationP95: null,
  tokensPerSecond: null,
  queueP95: null,
  acceptance: null,
};

export async function loadTotals(
  scope: Scope,
  from: number,
  to: number,
): Promise<Totals> {
  const [row] = await rows<Totals>(
    sql`select ${TOTAL_COLUMNS} from ${traces} where ${scoped(scope, from, to)}`,
  );
  return row ?? NO_TOTALS;
}

export type SeriesPoint = {
  at: number;
  ok: number;
  error: number;
  rejected: number;
  cancelled: number;
  /** Input the engine had to process: total minus cached. */
  fresh: number;
  cached: number;
  output: number;
  cost: number;
  ttftP50: number | null;
  ttftP95: number | null;
  durationP50: number | null;
  durationP95: number | null;
  tokensPerSecond: number | null;
};

const emptyPoint = (at: number): SeriesPoint => ({
  at,
  ok: 0,
  error: 0,
  rejected: 0,
  cancelled: 0,
  fresh: 0,
  cached: 0,
  output: 0,
  cost: 0,
  ttftP50: null,
  ttftP95: null,
  durationP50: null,
  durationP95: null,
  tokensPerSecond: null,
});

export async function loadSeries(
  scope: Scope,
  window: Window,
): Promise<SeriesPoint[]> {
  const found = await rows<SeriesPoint>(sql`
    select ${bucketOf(window)} as "at",
      count(*) filter (where ${traces.status} in ('ok', 'queued', 'running'))::float8 as "ok",
      count(*) filter (where ${traces.status} = 'error')::float8 as "error",
      count(*) filter (where ${traces.status} = 'rejected')::float8 as "rejected",
      count(*) filter (where ${traces.status} = 'cancelled')::float8 as "cancelled",
      coalesce(sum(${traces.promptTokens} - coalesce(${traces.cachedTokens}, 0)), 0)::float8 as "fresh",
      coalesce(sum(${traces.cachedTokens}), 0)::float8 as "cached",
      coalesce(sum(${traces.completionTokens}), 0)::float8 as "output",
      coalesce(sum(${traces.cost}), 0)::float8 as "cost",
      percentile_cont(0.5) within group (order by ${traces.ttftMs}) as "ttftP50",
      percentile_cont(0.95) within group (order by ${traces.ttftMs}) as "ttftP95",
      percentile_cont(0.5) within group (order by ${traces.durationMs}) filter (where ${traces.status} = 'ok') as "durationP50",
      percentile_cont(0.95) within group (order by ${traces.durationMs}) filter (where ${traces.status} = 'ok') as "durationP95",
      (sum(${traces.completionTokens}) filter (where ${traces.predictedMs} > 0) / nullif(sum(${traces.predictedMs}) filter (where ${traces.completionTokens} > 0), 0) * 1000)::float8 as "tokensPerSecond"
    from ${traces} where ${scoped(scope, window.from, window.to)} group by 1`);
  const byStart = new Map(found.map((row) => [row.at, row]));
  return bucketStarts(window).map(
    (start) => byStart.get(start) ?? emptyPoint(start),
  );
}

export type Ranked = {
  id: string | null;
  label: string;
  requests: number;
  errors: number;
  tokens: number;
  cost: number;
};

const RANKED = sql`
  count(*)::float8 as "requests",
  count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
  coalesce(sum(coalesce(${traces.promptTokens}, 0) + coalesce(${traces.completionTokens}, 0)), 0)::float8 as "tokens",
  coalesce(sum(${traces.cost}), 0)::float8 as "cost"`;

export function loadTopKeys(scope: Scope, from: number, to: number) {
  return rows<Ranked>(sql`
    select ${traces.keyId}::text as "id", ${traces.keyName} as "label", ${RANKED}
    from ${traces} where ${scoped(scope, from, to)}
    group by 1, 2 order by "tokens" desc, "requests" desc limit 8`);
}

export function loadTopModels(scope: Scope, from: number, to: number) {
  return rows<Ranked>(sql`
    select ${traces.modelId} as "id", ${traces.modelId} as "label", ${RANKED}
    from ${traces} where ${scoped(scope, from, to)}
    group by 1 order by "tokens" desc, "requests" desc limit 8`);
}

export type ErrorGroup = {
  type: string;
  status: "error" | "rejected";
  requests: number;
  last: number;
  message: string | null;
};

export function loadErrors(scope: Scope, from: number, to: number) {
  return rows<ErrorGroup>(sql`
    select coalesce(${traces.errorType}, 'unknown') as "type", ${traces.status} as "status",
      count(*)::float8 as "requests",
      (extract(epoch from max(${traces.startedAt})) * 1000)::float8 as "last",
      (array_agg(left(${traces.errorMessage}, 200) order by ${traces.startedAt} desc))[1] as "message"
    from ${traces} where ${scoped(scope, from, to)} and ${traces.status} in ('error', 'rejected')
    group by 1, 2 order by "requests" desc limit 8`);
}

export type RevisionStats = {
  revision: number;
  requests: number;
  errors: number;
  ttftP50: number | null;
  durationP50: number | null;
  tokensPerSecond: number | null;
};

/** What each saved configuration of a model did over the window. */
export function loadRevisionStats(modelId: string, from: number, to: number) {
  return rows<RevisionStats>(sql`
    select ${traces.modelRevision} as "revision", count(*)::float8 as "requests",
      count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
      percentile_cont(0.5) within group (order by ${traces.ttftMs}) as "ttftP50",
      percentile_cont(0.5) within group (order by ${traces.durationMs}) filter (where ${traces.status} = 'ok') as "durationP50",
      (sum(${traces.completionTokens})::float8 / nullif(sum(${traces.predictedMs}), 0) * 1000)::float8 as "tokensPerSecond"
    from ${traces} where ${scoped({ modelId }, from, to)} and ${traces.modelRevision} is not null
    group by 1 order by 1 desc`);
}
