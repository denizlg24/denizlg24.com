import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createDb, type Database } from "@repo/cloud-core";
import {
  type DeploymentRow,
  deployments,
  deployTargets,
  projects,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  type DeploymentStatusWrite,
  recordDeploymentStatusWrite,
} from "@repo/cloud-core/deploy";
import type {
  DeploymentKind,
  DeploymentStatus,
  DeploymentStatusUpdate,
  NotificationPayload,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";

import {
  DeploymentStatusEffects,
  type DeploymentStatusEffectsOptions,
} from "./status-effects";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the deploy, project, registry and user tables are truncated.
 *
 * The database is real because the effects read the target and its site from
 * it and supersede rows in it. Everything they call out to — routes, DNS
 * release, notifications, GitHub, screenshots — is a recording fake.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const OWNER = "5e990000-0000-4000-8000-0000000000ff";
const PROJECT = "5e990000-0000-4000-8000-000000000001";
const SITE_TARGET = "5e990000-0000-4000-8000-000000000002";
const BARE_TARGET = "5e990000-0000-4000-8000-000000000003";
const NO_SITE_ROLE = "status_effects_no_site";
const NO_SITE_PASSWORD = "status-effects-no-site";

const SITE_PROPERTIES = {
  projectSlug: "effects",
  repository: { owner: "denizlg24", name: "effects", productionBranch: "main" },
  rootDirectory: null,
  framework: null,
  builder: "auto",
  runtime: null,
  runtimeVersion: null,
  healthPath: "/",
  healthTimeoutMs: 90_000,
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
  autoDeploy: true,
  previewDeploys: true,
  pausedAt: null,
};

const BASE = Date.parse("2026-12-01T12:00:00.000Z");

function hex(length: number): string {
  let out = "";
  while (out.length < length) out += crypto.randomUUID().replaceAll("-", "");
  return out.slice(0, length);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Recorder {
  events: string[];
  payloads: NotificationPayload[];
  superseded: string[][];
}

interface Hooks {
  releaseSuperseded?: (rows: readonly DeploymentRow[]) => Promise<void>;
  publishRoutes?: (row: DeploymentRow) => Promise<boolean>;
  releaseDeployment?: (row: DeploymentRow) => Promise<void>;
  dispatch?: (payload: NotificationPayload) => Promise<void>;
  notifications?: boolean;
  github?: boolean;
}

function effectsFor(db: Database, hooks: Hooks = {}) {
  const recorder: Recorder = { events: [], payloads: [], superseded: [] };
  const { events } = recorder;
  const options: DeploymentStatusEffectsOptions = {
    db,
    forge: {
      releaseSuperseded: async (rows) => {
        events.push(`supersede-release:${rows.length}`);
        recorder.superseded.push(rows.map((row) => row.id).sort());
        await hooks.releaseSuperseded?.(rows);
      },
      publishRoutes: async (row) => {
        events.push(`publish:${row.id}`);
        return hooks.publishRoutes ? await hooks.publishRoutes(row) : true;
      },
      releaseDeployment: async (row) => {
        events.push(`release:${row.id}`);
        await hooks.releaseDeployment?.(row);
      },
    },
    github:
      hooks.github === false
        ? null
        : {
            surfaces: {
              onFinished: async (row, target) => {
                events.push(`github:${row.id}:${row.status}:${target.id}`);
              },
            },
          },
    screenshots: {
      captureInBackground: (deployment) => {
        events.push(`screenshot:${deployment.id}`);
      },
    },
    consoleUrl: "https://cloud.denizlg24.test",
  };
  if (hooks.notifications !== false) {
    options.notifications = {
      dispatch: async (payload) => {
        events.push(`notify:${payload.type}`);
        recorder.payloads.push(payload);
        await hooks.dispatch?.(payload);
        return { suppressed: false, deliveries: [] };
      },
    };
  }
  return { effects: new DeploymentStatusEffects(options), ...recorder };
}

describeDb("DeploymentStatusEffects", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });

  async function seed(
    targetId: string,
    status: DeploymentStatus,
    options: { kind?: DeploymentKind; at?: number } = {},
  ): Promise<string> {
    const id = crypto.randomUUID();
    const kind = options.kind ?? "production";
    await db.insert(deployments).values({
      id,
      targetId,
      kind,
      status,
      gitRef: kind === "preview" ? "refs/heads/feature" : "refs/heads/main",
      gitSha: hex(40),
      hostname: `d-${hex(12)}.forge.test`,
      port: 24_000,
      containerId: `c-${hex(12)}`,
      memoryReservationMb: 256,
      memoryCeilingMb: 1_024,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      readyAt: status === "ready" ? new Date(BASE) : null,
      createdAt: new Date(BASE + (options.at ?? 0) * 1_000),
    });
    return id;
  }

  async function statusOf(id: string): Promise<DeploymentStatus | undefined> {
    const [row] = await db
      .select({ status: deployments.status })
      .from(deployments)
      .where(eq(deployments.id, id));
    return row?.status;
  }

  async function write(
    id: string,
    update: DeploymentStatusUpdate,
    on: Database = db,
  ): Promise<DeploymentStatusWrite> {
    const result = await recordDeploymentStatusWrite(on, id, update);
    if (result === null) throw new Error(`no deployment ${id}`);
    return result;
  }

  const ready: DeploymentStatusUpdate = {
    status: "ready",
    phase: "backing-up",
    port: 24_000,
    containerId: "c-live",
  };
  const failed: DeploymentStatusUpdate = {
    status: "failed",
    error: "health check timed out",
  };

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployTargets}, ${projects}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      username: "status-effects-owner",
      role: "superuser",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Effects",
      slug: "effects",
      ownerId: OWNER,
    });
    for (const [id, name] of [
      [SITE_TARGET, "effects-web"],
      [BARE_TARGET, "effects-bare"],
    ] as const) {
      await db.insert(deployTargets).values({
        id,
        projectId: PROJECT,
        name,
        repoOwner: "denizlg24",
        repoName: "effects",
      });
    }
    const groupId = crypto.randomUUID();
    const now = new Date();
    await db.insert(rmResourceGroups).values({
      id: groupId,
      name: "effects-grp",
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    await db.insert(rmResources).values({
      id: crypto.randomUUID(),
      groupId,
      type: "Deniz.Web/sites",
      name: "effects-web",
      properties: SITE_PROPERTIES,
      tags: {},
      provisioningState: "Succeeded",
      backingType: "deploy_target",
      backingId: SITE_TARGET,
      createdAt: now,
      createdBy: "portal",
      lastModifiedAt: now,
      lastModifiedBy: "portal",
    });
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE ${deployments} CASCADE`);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("scheduling", () => {
    test("schedule returns before the effects have run", async () => {
      const gate = deferred();
      const { effects, events } = effectsFor(db, {
        releaseSuperseded: () => gate.promise,
      });
      const id = await seed(SITE_TARGET, "deploying");
      const transition = await write(id, ready);

      effects.schedule(transition);
      const returned = [...events];
      gate.resolve();
      await effects.idle();

      expect(returned).not.toContain("notify:production_deployed");
      expect(events).toContain("notify:production_deployed");
    });

    test("schedule never throws, even when a step throws synchronously", async () => {
      const { effects, events } = effectsFor(db, {
        publishRoutes: () => {
          throw new Error("caddy is down");
        },
      });
      const id = await seed(SITE_TARGET, "deploying");
      const transition = await write(id, ready);

      expect(() => effects.schedule(transition)).not.toThrow();
      await effects.idle();

      // A failed step is logged and the ones after it still run.
      expect(events).toContain(`screenshot:${id}`);
      expect(events).toContain("notify:production_deployed");
    });

    test("a route publish that rejects does not stop the capture or the announcement", async () => {
      const { effects, events } = effectsFor(db, {
        publishRoutes: async () => {
          throw new Error("caddy is down");
        },
      });
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).toContain(`screenshot:${id}`);
      expect(events).toContain("notify:production_deployed");
    });

    test("a failing step does not stop the later ones", async () => {
      const { effects, events } = effectsFor(db, {
        releaseSuperseded: async () => {
          throw new Error("cloudflare timed out");
        },
      });
      await seed(SITE_TARGET, "ready", { at: -60 });
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).toContain(`publish:${id}`);
      expect(events).toContain(`screenshot:${id}`);
      expect(events).toContain("notify:production_deployed");
    });

    test("one deployment's effects run in arrival order", async () => {
      const gate = deferred();
      const { effects, events } = effectsFor(db, {
        releaseSuperseded: () => gate.promise,
      });
      const id = await seed(SITE_TARGET, "deploying");
      const first = await write(id, ready);
      const second = await write(id, failed);

      effects.schedule(first);
      effects.schedule(second);
      await Bun.sleep(50);
      expect(events).not.toContain(`release:${id}`);
      gate.resolve();
      await effects.idle();

      expect(events.indexOf(`publish:${id}`)).toBeGreaterThan(-1);
      expect(events.indexOf(`release:${id}`)).toBeGreaterThan(
        events.indexOf(`publish:${id}`),
      );
    });

    test("another deployment's effects do not wait behind a slow one", async () => {
      const gate = deferred();
      const { effects, events } = effectsFor(db, {
        releaseSuperseded: () => gate.promise,
      });
      const slow = await seed(SITE_TARGET, "deploying");
      const quick = await seed(BARE_TARGET, "building");

      effects.schedule(await write(slow, ready));
      effects.schedule(await write(quick, failed));
      const deadline = Date.now() + 2_000;
      while (!events.includes(`release:${quick}`) && Date.now() < deadline) {
        await Bun.sleep(10);
      }

      expect(events).toContain(`release:${quick}`);
      expect(events).not.toContain(`publish:${slow}`);
      gate.resolve();
      await effects.idle();
    });
  });

  describe("nothing owed", () => {
    test("a repeated ready supersedes, publishes, captures, notifies and reports nothing", async () => {
      const { effects, events } = effectsFor(db);
      const older = await seed(SITE_TARGET, "ready", { at: -60 });
      const id = await seed(SITE_TARGET, "ready");

      const repeat = await write(id, ready);
      expect(repeat.previousStatus).toBe("ready");
      effects.schedule(repeat);
      await effects.idle();

      expect(events).toEqual([]);
      expect(await statusOf(older)).toBe("ready");
    });

    test("a write that was not applied has no effects", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "superseded");

      const late = await write(id, ready);
      expect(late.applied).toBe(false);
      effects.schedule(late);
      await effects.idle();

      expect(events).toEqual([]);
    });

    test("a non-terminal transition has no effects", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "building");

      effects.schedule(
        await write(id, { status: "deploying", phase: "starting" }),
      );
      await effects.idle();

      expect(events).toEqual([]);
    });
  });

  describe("transition into ready", () => {
    test("supersedes and releases older rows, publishes, captures, then announces", async () => {
      const { effects, events, superseded } = effectsFor(db);
      const older = await seed(SITE_TARGET, "ready", { at: -60 });
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(await statusOf(older)).toBe("superseded");
      expect(superseded).toEqual([[older]]);
      const at = (prefix: string) =>
        events.findIndex((event) => event.startsWith(prefix));
      expect(at("supersede-release:")).toBeGreaterThan(-1);
      expect(at(`publish:${id}`)).toBeGreaterThan(at("supersede-release:"));
      expect(at(`screenshot:${id}`)).toBeGreaterThan(at(`publish:${id}`));
      expect(at("notify:")).toBeGreaterThan(at(`screenshot:${id}`));
    });

    test("never supersedes a newer queued row", async () => {
      const { effects } = effectsFor(db);
      const id = await seed(SITE_TARGET, "deploying", { at: -60 });
      const newer = await seed(SITE_TARGET, "queued", { at: -30 });

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(await statusOf(newer)).toBe("queued");
    });

    test("a preview going ready publishes no routes but is still captured", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "deploying", { kind: "preview" });

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).not.toContain(`publish:${id}`);
      expect(events).toContain(`screenshot:${id}`);
    });

    test("a site's production going ready announces production_deployed", async () => {
      const { effects, payloads } = effectsFor(db);
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(payloads.map((payload) => payload.type)).toEqual([
        "production_deployed",
      ]);
    });

    test("a site's preview going ready announces nothing", async () => {
      const { effects, payloads } = effectsFor(db);
      const id = await seed(SITE_TARGET, "deploying", { kind: "preview" });

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(payloads).toEqual([]);
    });

    test("a target without a site announces nothing on ready", async () => {
      const { effects, payloads } = effectsFor(db);
      const id = await seed(BARE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(payloads).toEqual([]);
    });

    test("reports the finished deployment to GitHub", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).toContain(`github:${id}:ready:${SITE_TARGET}`);
    });

    test("runs every other effect when notifications and GitHub are not configured", async () => {
      const { effects, events } = effectsFor(db, {
        notifications: false,
        github: false,
      });
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).toContain(`publish:${id}`);
      expect(events).toContain(`screenshot:${id}`);
      expect(events.filter((event) => event.startsWith("notify:"))).toEqual([]);
      expect(events.filter((event) => event.startsWith("github:"))).toEqual([]);
    });
  });

  describe("transition into another terminal status", () => {
    test("a failure releases the deployment, then announces deployment_failed for a site", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "building");

      effects.schedule(await write(id, failed));
      await effects.idle();

      const release = events.indexOf(`release:${id}`);
      const notify = events.indexOf("notify:deployment_failed");
      expect(release).toBeGreaterThan(-1);
      expect(notify).toBeGreaterThan(release);
      expect(events).not.toContain(`publish:${id}`);
      expect(events).not.toContain(`screenshot:${id}`);
    });

    test("a failure of a target without a site announces forge_deploy_failed", async () => {
      const { effects, payloads } = effectsFor(db);
      const id = await seed(BARE_TARGET, "building");

      effects.schedule(await write(id, failed));
      await effects.idle();

      expect(payloads.map((payload) => payload.type)).toEqual([
        "forge_deploy_failed",
      ]);
    });

    for (const status of ["cancelled", "superseded", "interrupted"] as const) {
      test(`${status} releases the deployment, reports to GitHub and announces nothing`, async () => {
        const { effects, events, payloads } = effectsFor(db);
        const id = await seed(SITE_TARGET, "building");

        effects.schedule(await write(id, { status }));
        await effects.idle();

        expect(events).toContain(`release:${id}`);
        expect(events).toContain(`github:${id}:${status}:${SITE_TARGET}`);
        expect(payloads).toEqual([]);
      });
    }

    test("a failure after ready releases and announces it", async () => {
      const { effects, events } = effectsFor(db);
      const id = await seed(SITE_TARGET, "ready");

      effects.schedule(await write(id, failed));
      await effects.idle();

      expect(events).toContain(`release:${id}`);
      expect(events).toContain("notify:deployment_failed");
      expect(events).toContain(`github:${id}:failed:${SITE_TARGET}`);
    });

    test("a dispatch that throws is swallowed", async () => {
      const { effects, events } = effectsFor(db, {
        dispatch: async () => {
          throw new Error("webhook refused");
        },
      });
      const id = await seed(SITE_TARGET, "building");

      effects.schedule(await write(id, failed));
      await effects.idle();

      expect(events).toContain(`release:${id}`);
      expect(events).toContain("notify:deployment_failed");
    });
  });

  describe("a site lookup that fails", () => {
    let restricted: Database | null = null;

    beforeAll(async () => {
      // A login that can read deployments and targets but not the registry,
      // so only the site lookup fails.
      await db.execute(
        sql.raw(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${NO_SITE_ROLE}') THEN
            CREATE ROLE ${NO_SITE_ROLE} LOGIN PASSWORD '${NO_SITE_PASSWORD}';
          END IF;
        END $$`),
      );
      await db.execute(
        sql.raw(`GRANT USAGE ON SCHEMA public TO ${NO_SITE_ROLE}`),
      );
      await db.execute(
        sql.raw(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${NO_SITE_ROLE}`,
        ),
      );
      await db.execute(
        sql.raw(
          `REVOKE ALL ON rm_resources, rm_resource_groups FROM ${NO_SITE_ROLE}`,
        ),
      );
      const url = new URL(DATABASE_URL ?? "");
      url.username = NO_SITE_ROLE;
      url.password = NO_SITE_PASSWORD;
      restricted = createDb(url.toString(), { max: 2 });
    });

    afterAll(async () => {
      await restricted?.$client.end({ timeout: 5 });
    });

    test("counts as no site: a site's failure announces forge_deploy_failed", async () => {
      if (restricted === null) throw new Error("no restricted connection");
      const { effects, payloads, events } = effectsFor(restricted);
      const id = await seed(SITE_TARGET, "building");

      effects.schedule(await write(id, failed));
      await effects.idle();

      expect(events).toContain(`release:${id}`);
      expect(payloads.map((payload) => payload.type)).toEqual([
        "forge_deploy_failed",
      ]);
    });

    test("counts as no site: a site's production ready announces nothing", async () => {
      if (restricted === null) throw new Error("no restricted connection");
      const { effects, payloads, events } = effectsFor(restricted);
      const id = await seed(SITE_TARGET, "deploying");

      effects.schedule(await write(id, ready));
      await effects.idle();

      expect(events).toContain(`publish:${id}`);
      expect(payloads).toEqual([]);
    });
  });
});
