import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resourceConnections } from "@repo/cloud-core/db/schema";
import { lockSiteSettings } from "@repo/cloud-core/platform";
import { eq, sql } from "drizzle-orm";

import { createDeployHost } from "./deploy-host.test-support";
import {
  createSettingsFixture,
  settingsGithub,
  type TestDatabase,
  type TestSite,
} from "./site-settings.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "conn-locks";
const DEADLINE_MS = 5_000;

describeDb("connecting a resource while a site's settings are locked", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: GROUP,
    github: settingsGithub(),
  });
  const fixture = createSettingsFixture(host, GROUP);
  let first: TestSite;
  let secondTargetId = "";
  let stranger: TestSite;
  let database: TestDatabase;

  beforeAll(async () => {
    await host.setUp();
    first = await fixture.site("first");
    secondTargetId = await host.createSite(
      "second",
      { name: "app" },
      { projectSlug: "p-first" },
    );
    stranger = await fixture.site("stranger");
    database = await fixture.database("postgres", "locked-db");
  });

  afterAll(async () => {
    await host.tearDown();
  });

  const connections = async () =>
    await host.db
      .select()
      .from(resourceConnections)
      .where(eq(resourceConnections.resourceId, database.resourceId));

  const path = () => `/resources/${database.resourceId}/connections`;
  const connect = () =>
    host.forge(path(), {
      method: "POST",
      body: { projectId: first.projectId },
    });

  async function disconnect(): Promise<Response> {
    const [connection] = await connections();
    if (connection === undefined) throw new Error("nothing connected");
    return await host.forge(`${path()}/${connection.id}`, {
      method: "DELETE",
    });
  }

  /**
   * Sends `request` while another transaction holds `targetId`'s settings
   * lock, and tells whether Postgres saw it wait for that transaction.
   */
  async function whileLocked(
    targetId: string,
    request: () => Promise<Response>,
  ) {
    const sent: Promise<Response>[] = [];
    const held = await host.db.transaction(async (tx) => {
      await lockSiteSettings(tx, targetId);
      const [holder] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      if (holder === undefined) throw new Error("no backend");
      let settled = false;
      sent.push(
        request().finally(() => {
          settled = true;
        }),
      );
      const deadline = Date.now() + DEADLINE_MS;
      while (Date.now() < deadline) {
        const [blocked] = await host.db.execute<{ count: number }>(
          sql`SELECT count(*)::int AS count FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))`,
        );
        if (settled || (blocked?.count ?? 0) > 0) break;
        await Bun.sleep(10);
      }
      return { waited: !settled, connected: (await connections()).length };
    });
    const [response] = await Promise.all(sent);
    if (response === undefined) throw new Error("no request was sent");
    return { ...held, ok: response.ok };
  }

  const lockedSites: [string, () => string][] = [
    ["the project's first site", () => first.targetId],
    ["the project's second site", () => secondTargetId],
  ];

  for (const [label, targetId] of lockedSites) {
    test(`connecting waits for ${label}, then connects`, async () => {
      await host.db.delete(resourceConnections);
      expect(await whileLocked(targetId(), connect)).toEqual({
        waited: true,
        connected: 0,
        ok: true,
      });
      expect(await connections()).toHaveLength(1);
    });

    test(`disconnecting waits for ${label}, then disconnects`, async () => {
      await host.db.delete(resourceConnections);
      expect((await connect()).ok).toBe(true);
      expect(await whileLocked(targetId(), disconnect)).toEqual({
        waited: true,
        connected: 1,
        ok: true,
      });
      expect(await connections()).toHaveLength(0);
    });
  }

  test("another project's site holds up neither", async () => {
    await host.db.delete(resourceConnections);
    expect(await whileLocked(stranger.targetId, connect)).toEqual({
      waited: false,
      connected: 1,
      ok: true,
    });
    expect(await whileLocked(stranger.targetId, disconnect)).toEqual({
      waited: false,
      connected: 0,
      ok: true,
    });
  });
});
