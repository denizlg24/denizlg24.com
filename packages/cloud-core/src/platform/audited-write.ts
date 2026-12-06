import {
  formatResourceId,
  type ParsedResourceId,
  type PlatformCaller,
} from "@repo/schemas/platform";

import type { Database } from "../db";
import { recordActivity } from "./activity";
import { assertNotLocked } from "./locks";
import { locateResource } from "./writes";

export interface AuditedWrite {
  id: ParsedResourceId;
  verb: "put" | "patch" | "delete";
  caller: PlatformCaller;
}

async function etagOf(
  db: Database,
  id: ParsedResourceId,
): Promise<number | null> {
  return (await locateResource(db, id)).row?.etag ?? null;
}

/**
 * Locks and the activity log for writes that keep their own implementation
 * (the Key Vault): refuses a locked scope before running, and records the
 * etag on either side afterwards.
 */
export async function auditedWrite<T>(
  db: Database,
  write: AuditedWrite,
  run: () => Promise<T>,
): Promise<T> {
  const { id, verb, caller } = write;
  await assertNotLocked(
    db,
    id.group,
    id,
    verb === "delete" ? "delete" : "write",
  );
  const beforeEtag = await etagOf(db, id);
  const result = await run();
  await recordActivity(db, {
    caller,
    action: `${id.type}/${verb}`,
    resourceId: formatResourceId(id),
    group: id.group,
    beforeEtag,
    afterEtag: await etagOf(db, id),
    operationId: null,
  });
  return result;
}
