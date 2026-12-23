import "server-only";
import type { JsonValue } from "@repo/llm-core/schema";
import { refresh } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "./action-result";
import {
  AccessError,
  type Owner,
  requireOwner,
  requireSameOrigin,
} from "./auth";
import { auditEvents, db, type Tx } from "./db";
import { stableJson } from "./diff";
import { reloadConfig } from "./gateway";

export class RefusedError extends Error {}

/** The record is no longer what the caller started from. */
export class StaleError extends RefusedError {
  constructor() {
    super("Changed elsewhere");
  }
}

export interface WriteContext {
  tx: Tx;
  owner: Owner;
  audit(
    action: string,
    targetType: string,
    targetId: string,
    detail?: { [key: string]: JsonValue },
  ): Promise<void>;
}

function postgresCode(error: unknown): string | null {
  let current: unknown = error;
  while (current instanceof Error) {
    if ("code" in current && typeof current.code === "string")
      return current.code;
    current = current.cause;
  }
  return null;
}

function failure(error: unknown): ActionResult<never> {
  if (error instanceof StaleError)
    return { ok: false, message: error.message, stale: true };
  if (error instanceof AccessError || error instanceof RefusedError)
    return { ok: false, message: error.message };
  if (error instanceof z.ZodError) {
    const [issue] = error.issues;
    const path = issue?.path.join(".");
    return {
      ok: false,
      message: issue
        ? `${path ? `${path}: ` : ""}${issue.message}`
        : "Invalid input",
    };
  }
  const code = postgresCode(error);
  if (code === "23505") return { ok: false, message: "Already exists" };
  if (code === "23503")
    return { ok: false, message: "A linked record is gone" };
  console.error(
    "Console write failed",
    error instanceof Error ? error.name : "unknown",
    code ?? "",
  );
  return { ok: false, message: "Write failed" };
}

/**
 * Every write of the console: owner, origin, one transaction that also holds
 * the audit row, then the gateway's cache when it reads what changed.
 */
export async function write<T>(
  run: (context: WriteContext) => Promise<T>,
  options: { reload?: boolean } = {},
): Promise<ActionResult<T>> {
  try {
    const owner = await requireOwner();
    await requireSameOrigin();
    const data = await db().transaction((tx) =>
      run({
        tx,
        owner,
        audit: async (action, targetType, targetId, detail = {}) => {
          await tx.insert(auditEvents).values({
            actor: owner.username,
            action,
            targetType,
            targetId,
            detail,
          });
        },
      }),
    );
    if (options.reload) await reloadConfig();
    refresh();
    return { ok: true, data };
  } catch (error) {
    return failure(error);
  }
}

const recordSchema = z.record(z.string(), z.json());

/** `{ field: { from, to } }` for the fields that differ, as the audit stores it. */
export function changes(
  before: object,
  after: object,
): { [key: string]: JsonValue } {
  const from = recordSchema.parse(JSON.parse(JSON.stringify(before)));
  const to = recordSchema.parse(JSON.parse(JSON.stringify(after)));
  const detail: { [key: string]: JsonValue } = {};
  for (const [key, value] of Object.entries(to)) {
    const previous = from[key] ?? null;
    if (stableJson([previous]) !== stableJson([value]))
      detail[key] = { from: previous, to: value };
  }
  return detail;
}
