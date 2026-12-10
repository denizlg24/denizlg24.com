import {
  SCHEDULER_SYSTEM_GROUP,
  SCHEDULER_SYSTEM_NAME,
  schedulerProperties,
} from "@repo/schemas/platform";
import { and, eq, isNull } from "drizzle-orm";

import type { Database } from "../../db";
import { rmResourceGroups, rmResources } from "../../db/platform-schema";

const SYSTEM_TYPE = "Deniz.Scheduler/schedulers";

/**
 * The base URL recorded on `platform/Deniz.Scheduler/schedulers/picron`, or
 * null before the backfill has declared it. `PICRON_URL` overrides it.
 */
export async function readSchedulerBaseUrl(
  db: Database,
): Promise<string | null> {
  const [row] = await db
    .select({ properties: rmResources.properties })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .where(
      and(
        eq(rmResourceGroups.name, SCHEDULER_SYSTEM_GROUP),
        eq(rmResources.type, SYSTEM_TYPE),
        eq(rmResources.name, SCHEDULER_SYSTEM_NAME),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  const parsed = row ? schedulerProperties.safeParse(row.properties) : null;
  return parsed?.success ? parsed.data.baseUrl : null;
}
