import type {
  Operation,
  OperationListQuery,
  PlatformCaller,
  PlatformErrorDetail,
} from "@repo/schemas/platform";
import { operationSchema } from "@repo/schemas/platform";
import {
  and,
  desc,
  eq,
  inArray,
  like,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import type { Database } from "../db";
import {
  type RmOperationRow,
  rmOperations,
  rmResources,
} from "../db/platform-schema";
import { NotFoundError } from "../errors";
import { cursorTimestamp, decodeTimeCursor, encodeTimeCursor } from "./cursor";
import type { Executor } from "./executor";
import type { Page } from "./registry";

export interface NewOperation {
  target: string;
  group: string | null;
  action: string;
  caller: PlatformCaller;
}

export async function createOperation(
  executor: Executor,
  input: NewOperation,
): Promise<string> {
  const [row] = await executor
    .insert(rmOperations)
    .values({
      target: input.target,
      groupName: input.group,
      action: input.action,
      caller: input.caller,
      status: "Accepted",
    })
    .returning({ id: rmOperations.id });
  if (!row) throw new Error("Failed to record operation");
  return row.id;
}

export async function markOperationRunning(
  executor: Executor,
  id: string,
): Promise<void> {
  await executor
    .update(rmOperations)
    .set({ status: "Running" })
    .where(eq(rmOperations.id, id));
}

export async function settleOperation(
  executor: Executor,
  id: string,
  outcome:
    | { status: "Succeeded" }
    | { status: "Failed"; error: PlatformErrorDetail },
): Promise<void> {
  await executor
    .update(rmOperations)
    .set({
      status: outcome.status,
      error:
        outcome.status === "Failed"
          ? { code: outcome.error.code, message: outcome.error.message }
          : null,
      endedAt: new Date(),
    })
    .where(eq(rmOperations.id, id));
}

function toOperation(row: RmOperationRow): Operation {
  return operationSchema.parse({
    id: row.id,
    status: row.status,
    action: row.action,
    target: row.target,
    group: row.groupName,
    caller: row.caller,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    error: row.error,
  });
}

export async function getOperation(
  db: Database,
  id: string,
): Promise<Operation> {
  const [row] = await db
    .select()
    .from(rmOperations)
    .where(eq(rmOperations.id, id))
    .limit(1);
  if (!row) {
    throw new NotFoundError(`Operation ${id} not found`, "OPERATION_NOT_FOUND");
  }
  return toOperation(row);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Newest first. `target` matches the resource and everything beneath it. */
export async function listOperations(
  db: Database,
  query: OperationListQuery,
): Promise<Page<Operation>> {
  const conditions: (SQL | undefined)[] = [
    query.status ? eq(rmOperations.status, query.status) : undefined,
    query.group ? eq(rmOperations.groupName, query.group) : undefined,
    query.target
      ? or(
          eq(rmOperations.target, query.target),
          like(rmOperations.target, `${escapeLike(query.target)}/%`),
        )
      : undefined,
  ];
  if (query.cursor !== undefined) {
    const { iso, id } = decodeTimeCursor(query.cursor);
    const cursorTs = sql`${iso}::timestamptz`;
    conditions.push(
      or(
        sql`${rmOperations.startedAt} < ${cursorTs}`,
        and(
          sql`${rmOperations.startedAt} = ${cursorTs}`,
          lt(rmOperations.id, id),
        ),
      ),
    );
  }
  const rows = await db
    .select({
      row: rmOperations,
      cursorTs: cursorTimestamp(rmOperations.startedAt),
    })
    .from(rmOperations)
    .where(and(...conditions))
    .orderBy(desc(rmOperations.startedAt), desc(rmOperations.id))
    .limit(query.limit + 1);
  const slice = rows.slice(0, query.limit);
  const last = slice.at(-1);
  return {
    value: slice.map(({ row }) => toOperation(row)),
    nextCursor:
      rows.length > query.limit && last
        ? encodeTimeCursor(last.cursorTs, last.row.id)
        : null,
  };
}

const INTERRUPTED = {
  code: "OPERATION_INTERRUPTED",
  message: "The API restarted before this operation finished",
};

/**
 * Operations run in the API process, so one still open at start-up belongs to
 * a process that is gone. Fails them and the resources they left mid-change,
 * so nothing stays stuck in a transitional state that refuses every write.
 */
export async function recoverInterruptedOperations(
  db: Database,
): Promise<number> {
  return db.transaction(async (tx) => {
    const failed = await tx
      .update(rmOperations)
      .set({ status: "Failed", error: INTERRUPTED, endedAt: new Date() })
      .where(inArray(rmOperations.status, ["Accepted", "Running"]))
      .returning({ id: rmOperations.id });
    await tx
      .update(rmResources)
      .set({ provisioningState: "Failed", provisioningError: INTERRUPTED })
      .where(
        inArray(rmResources.provisioningState, [
          "Creating",
          "Updating",
          "Deleting",
        ]),
      );
    return failed.length;
  });
}
