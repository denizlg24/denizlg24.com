import "server-only";
import type { JsonValue } from "@repo/llm-core/schema";
import { desc, sql } from "drizzle-orm";
import {
  apiKeys,
  auditEvents,
  datasets,
  db,
  epochMs,
  evalRuns,
  models,
  prompts,
  rows,
} from "./db";

export interface AuditRow {
  id: number;
  at: number;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: { [key: string]: JsonValue };
  /** What the record is called now, or was when it went. */
  name: string;
  exists: boolean;
}

export const AUDIT_PAGE = 50;

/** Ids are text here and uuids there, so the lookup casts the uuid side. */
const currentName = sql<string | null>`case ${auditEvents.targetType}
  when 'key' then (select ${apiKeys.name} from ${apiKeys} where ${apiKeys.id}::text = ${auditEvents.targetId})
  when 'prompt' then (select ${prompts.name} from ${prompts} where ${prompts.id}::text = ${auditEvents.targetId})
  when 'dataset' then (select ${datasets.name} from ${datasets} where ${datasets.id}::text = ${auditEvents.targetId})
  when 'eval' then (select ${evalRuns.name} from ${evalRuns} where ${evalRuns.id}::text = ${auditEvents.targetId})
  when 'model' then (select ${models.id} from ${models} where ${models.id} = ${auditEvents.targetId})
  end`;

/** What a record that is gone was called when the event was written. */
function nameThen(event: Pick<AuditRow, "detail" | "targetId" | "targetType">) {
  const { name } = event.detail;
  // A trace has no name; the one in its detail is the score's.
  if (event.targetType === "trace") return event.targetId;
  if (typeof name === "string") return name;
  if (name && typeof name === "object" && !Array.isArray(name)) {
    const { to } = name;
    if (typeof to === "string") return to;
  }
  return event.targetId;
}

export async function loadAudit(query: {
  q: string;
  actions: string[];
  types: string[];
  /** Rows older than this id. */
  before: number | null;
}): Promise<{ rows: AuditRow[]; next: number | null }> {
  const where = [sql`true`];
  if (query.q) {
    const pattern = `%${query.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    where.push(
      sql`(${auditEvents.targetId} ilike ${pattern} or ${auditEvents.action} ilike ${pattern} or ${auditEvents.detail}::text ilike ${pattern})`,
    );
  }
  const among = (values: string[]) =>
    sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    );
  if (query.actions.length > 0)
    where.push(sql`${auditEvents.action} in (${among(query.actions)})`);
  if (query.types.length > 0)
    where.push(sql`${auditEvents.targetType} in (${among(query.types)})`);
  if (query.before !== null)
    where.push(sql`${auditEvents.id} < ${query.before}`);
  const found = await db()
    .select({
      id: auditEvents.id,
      at: epochMs(auditEvents.at),
      actor: auditEvents.actor,
      action: auditEvents.action,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      detail: auditEvents.detail,
      current: currentName,
    })
    .from(auditEvents)
    .where(sql.join(where, sql` and `))
    .orderBy(desc(auditEvents.id))
    .limit(AUDIT_PAGE + 1);
  const page = found.slice(0, AUDIT_PAGE);
  return {
    rows: page.map(({ current, ...event }) => ({
      ...event,
      name: current ?? nameThen(event),
      exists: current !== null || event.targetType === "trace",
    })),
    next: found.length > AUDIT_PAGE ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function loadAuditFacets() {
  const found = await rows<{ action: string; type: string; n: number }>(sql`
    select ${auditEvents.action} as "action", ${auditEvents.targetType} as "type", count(*)::int as "n"
    from ${auditEvents} group by 1, 2 order by 1`);
  const types = new Map<string, number>();
  for (const row of found)
    types.set(row.type, (types.get(row.type) ?? 0) + row.n);
  return {
    actions: found.map((row) => ({ value: row.action, n: row.n })),
    types: [...types].map(([value, n]) => ({ value, n })),
  };
}
