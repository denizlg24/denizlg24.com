import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from "@repo/schemas/cloud";
import type { NotificationMatrix } from "@repo/schemas/platform";
import { sql } from "drizzle-orm";

import { createDb } from "../db";
import { notificationPreferences } from "../db/schema";
import {
  disabledNotificationChannels,
  loadNotificationMatrix,
  updateNotificationMatrix,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the notification preference table is truncated between tests.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

/** Every type x channel enabled, then the given cells overridden. */
function expectedMatrix(
  off: readonly [NotificationType, NotificationChannel][] = [],
): Record<string, Record<string, boolean>> {
  const matrix: Record<string, Record<string, boolean>> = {};
  for (const type of NOTIFICATION_TYPES) {
    const row: Record<string, boolean> = {};
    for (const channel of NOTIFICATION_CHANNELS) row[channel] = true;
    matrix[type] = row;
  }
  for (const [type, channel] of off) {
    const row = matrix[type];
    if (row !== undefined) row[channel] = false;
  }
  return matrix;
}

function asPlain(
  matrix: NotificationMatrix,
): Record<string, Record<string, boolean>> {
  const plain: Record<string, Record<string, boolean>> = {};
  for (const [type, row] of Object.entries(matrix)) plain[type] = { ...row };
  return plain;
}

describeDb("notification preference matrix", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });

  beforeEach(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(sql`TRUNCATE TABLE ${notificationPreferences}`);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("a fresh database enables every type on every channel", async () => {
    expect(asPlain(await loadNotificationMatrix(db))).toEqual(expectedMatrix());
  });

  test("the matrix names every type and every channel exactly", async () => {
    const matrix = await loadNotificationMatrix(db);
    expect(Object.keys(matrix).sort()).toEqual([...NOTIFICATION_TYPES].sort());
    for (const row of Object.values(matrix)) {
      expect(Object.keys(row).sort()).toEqual(
        [...NOTIFICATION_CHANNELS].sort(),
      );
    }
  });

  test("updating one cell returns the full matrix with only that cell changed", async () => {
    const updated = await updateNotificationMatrix(db, {
      deployment_failed: { email: false },
    });
    expect(asPlain(updated)).toEqual(
      expectedMatrix([["deployment_failed", "email"]]),
    );
    expect(asPlain(await loadNotificationMatrix(db))).toEqual(
      expectedMatrix([["deployment_failed", "email"]]),
    );
  });

  test("a later update merges with an earlier one", async () => {
    await updateNotificationMatrix(db, { deployment_failed: { email: false } });
    const updated = await updateNotificationMatrix(db, {
      backup_failed: { webhook: false },
    });
    expect(asPlain(updated)).toEqual(
      expectedMatrix([
        ["deployment_failed", "email"],
        ["backup_failed", "webhook"],
      ]),
    );
  });

  test("a cell turned off can be turned back on", async () => {
    await updateNotificationMatrix(db, { deployment_failed: { email: false } });
    const updated = await updateNotificationMatrix(db, {
      deployment_failed: { email: true },
    });
    expect(asPlain(updated)).toEqual(expectedMatrix());
  });

  test("an empty patch changes nothing", async () => {
    await updateNotificationMatrix(db, { service_down: { mobile: false } });
    const updated = await updateNotificationMatrix(db, {});
    expect(asPlain(updated)).toEqual(
      expectedMatrix([["service_down", "mobile"]]),
    );
  });

  test("disabled channels are reported per type", async () => {
    await updateNotificationMatrix(db, {
      deployment_failed: { email: false, mobile: false },
      production_deployed: { webhook: false },
    });
    expect(
      [...(await disabledNotificationChannels(db, "deployment_failed"))].sort(),
    ).toEqual(["email", "mobile"]);
    expect(
      await disabledNotificationChannels(db, "production_deployed"),
    ).toEqual(["webhook"]);
    expect(await disabledNotificationChannels(db, "backup_failed")).toEqual([]);
  });

  test("a fresh database disables nothing", async () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(await disabledNotificationChannels(db, type)).toEqual([]);
    }
  });
});
