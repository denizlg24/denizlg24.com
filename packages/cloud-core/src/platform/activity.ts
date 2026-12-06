import {
  type ActivityEntry,
  type ActivityQuery,
  activityEntrySchema,
  formatEtag,
  type GroupActivityQuery,
  type PlatformCaller,
  type ResourceActivityQuery,
} from "@repo/schemas/platform";
import { and, desc, eq, gte, like, lt, or, type SQL, sql } from "drizzle-orm";

import type { Database } from "../db";
import { type RmActivityRow, rmActivity } from "../db/platform-schema";
import { decodeTimeCursor, encodeTimeCursor } from "./cursor";
import type { Executor } from "./executor";
import { escapeLike } from "./like";
import { findGroupRow, type Page } from "./registry";

export interface ActivityEntryInput {
  caller: PlatformCaller;
  action: string;
  resourceId: string | null;
  group: string | null;
  beforeEtag: number | null;
  afterEtag: number | null;
  operationId: string | null;
}

export async function recordActivity(
  executor: Executor,
  entry: ActivityEntryInput,
): Promise<void> {
  await executor.insert(rmActivity).values({
    caller: entry.caller,
    action: entry.action,
    resourceId: entry.resourceId,
    groupName: entry.group,
    beforeEtag: entry.beforeEtag,
    afterEtag: entry.afterEtag,
    operationId: entry.operationId,
  });
}

function toEntry(row: RmActivityRow): ActivityEntry {
  return activityEntrySchema.parse({
    id: row.id,
    ts: row.ts.toISOString(),
    caller: row.caller,
    action: row.action,
    resourceId: row.resourceId,
    group: row.groupName,
    beforeEtag: row.beforeEtag === null ? null : formatEtag(row.beforeEtag),
    afterEtag: row.afterEtag === null ? null : formatEtag(row.afterEtag),
    operationId: row.operationId,
  });
}

// The cursor carries milliseconds while a row written with now() has
// microseconds; comparing raw would skip siblings sharing the cursor row's
// millisecond.
const activityMillis = sql`date_trunc('milliseconds', ${rmActivity.ts})`;

async function page(
  db: Database,
  conditions: (SQL | undefined)[],
  limit: number,
  cursor: string | undefined,
): Promise<Page<ActivityEntry>> {
  if (cursor !== undefined) {
    const { ts, id } = decodeTimeCursor(cursor);
    const cursorTs = sql`${ts.toISOString()}::timestamptz`;
    conditions.push(
      or(
        sql`${activityMillis} < ${cursorTs}`,
        and(sql`${activityMillis} = ${cursorTs}`, lt(rmActivity.id, id)),
      ),
    );
  }
  const rows = await db
    .select()
    .from(rmActivity)
    .where(and(...conditions))
    .orderBy(desc(activityMillis), desc(rmActivity.id))
    .limit(limit + 1);
  const slice = rows.slice(0, limit);
  const last = slice.at(-1);
  return {
    value: slice.map(toEntry),
    nextCursor:
      rows.length > limit && last ? encodeTimeCursor(last.ts, last.id) : null,
  };
}

/** Everything written in a group, newest first; a group that never existed is a 404. */
export async function listGroupActivity(
  db: Database,
  group: string,
  query: GroupActivityQuery,
): Promise<Page<ActivityEntry>> {
  await findGroupRow(db, group);
  return page(
    db,
    [
      eq(rmActivity.groupName, group),
      query.caller ? eq(rmActivity.caller, query.caller) : undefined,
      query.since ? gte(rmActivity.ts, new Date(query.since)) : undefined,
      query.resourceId
        ? or(
            eq(rmActivity.resourceId, query.resourceId),
            like(rmActivity.resourceId, `${escapeLike(query.resourceId)}/%`),
          )
        : undefined,
    ],
    query.limit,
    query.cursor,
  );
}

/** Every write in every group, newest first. */
export async function listAllActivity(
  db: Database,
  query: ActivityQuery,
): Promise<Page<ActivityEntry>> {
  return page(
    db,
    [
      query.group ? eq(rmActivity.groupName, query.group) : undefined,
      query.caller ? eq(rmActivity.caller, query.caller) : undefined,
      query.since ? gte(rmActivity.ts, new Date(query.since)) : undefined,
      query.resourceId
        ? or(
            eq(rmActivity.resourceId, query.resourceId),
            like(rmActivity.resourceId, `${escapeLike(query.resourceId)}/%`),
          )
        : undefined,
    ],
    query.limit,
    query.cursor,
  );
}

/** One resource and everything beneath it. */
export async function listResourceActivity(
  db: Database,
  resourceId: string,
  query: ResourceActivityQuery,
): Promise<Page<ActivityEntry>> {
  return page(
    db,
    [
      or(
        eq(rmActivity.resourceId, resourceId),
        like(rmActivity.resourceId, `${escapeLike(resourceId)}/%`),
      ),
      query.caller ? eq(rmActivity.caller, query.caller) : undefined,
      query.since ? gte(rmActivity.ts, new Date(query.since)) : undefined,
    ],
    query.limit,
    query.cursor,
  );
}
