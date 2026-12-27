import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deployEnvVars, rmResources } from "@repo/cloud-core/db/schema";
import {
  applyChangeSet,
  countChanges,
  diffRegistry,
  loadRootKeyRing,
  planDesiredRegistry,
  readExistingRegistry,
  readLegacySnapshot,
  readSecretValue,
  readSiteSettings,
  readSlotDocuments,
  settingsDocuments,
} from "@repo/cloud-core/platform";
import {
  formatSettingValue,
  groupsManifestSchema,
  type SettingClass,
  settingsSourceResultSchema,
} from "@repo/schemas/platform";
import { and, eq, sql } from "drizzle-orm";

import {
  createDeployHost,
  DATABASE_SECRET,
  ENV_ENCRYPTION_KEY,
  S3_CREDENTIAL_KEY,
} from "../src/platform/deploy-host.test-support";
import {
  createSettingsFixture,
  plain,
  settingsGithub,
  type TestDatabase,
  type TestSite,
  type TestSlot,
} from "../src/platform/site-settings.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 * The script runs as its own process against that database, with a key ring in
 * a temporary directory that the host reads too.
 *
 * The runs are one sequence: dry run, import, import again, then an import
 * after rows were rescoped. Each test reads what its run printed and left.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "importing";
/** In every value the script must not print. */
const MARK = "never-print-";
const value = (name: string) => `${MARK}${name}`;

describeDb("platform-vault-import", () => {
  const directory = mkdtempSync(join(tmpdir(), "vault-import-"));
  writeFileSync(join(directory, "root-1.key"), randomBytes(32), {
    mode: 0o600,
  });
  const kms = loadRootKeyRing(directory);
  const classification = join(directory, "classification.yaml");
  const manifestPath = join(directory, "groups.yaml");
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: GROUP,
    github: settingsGithub(),
    kms,
  });
  const fixture = createSettingsFixture(host, GROUP);

  interface Run {
    exitCode: number;
    output: string;
  }

  function run(...args: string[]): Run {
    return runWith({}, ...args);
  }

  function runWith(env: Record<string, string>, ...args: string[]): Run {
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        resolve(import.meta.dir, "platform-vault-import.ts"),
        "--classification",
        classification,
        "--manifest",
        manifestPath,
        ...args,
      ],
      cwd: resolve(import.meta.dir, ".."),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        DATABASE_URL: DATABASE_URL ?? "",
        PLATFORM_KMS_DIR: directory,
        DEPLOY_ENV_ENCRYPTION_KEY: ENV_ENCRYPTION_KEY,
        S3_CREDENTIAL_ENCRYPTION_KEY: S3_CREDENTIAL_KEY,
        DATABASE_CREDENTIAL_ENCRYPTION_KEY: DATABASE_SECRET,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    const stderr = result.stderr.toString();
    if (result.exitCode === null) {
      throw new Error(
        `platform-vault-import.ts was killed (signal: ${result.signalCode ?? "unknown"})\n${stderr}`,
      );
    }
    return {
      exitCode: result.exitCode,
      output: `${result.stdout.toString()}\n${stderr}`,
    };
  }

  /** Every row of every table an import could write, as comparable digests. */
  async function stored() {
    const digest = (table: string) =>
      sql.raw(
        `(SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM ${table} t) AS ${table}`,
      );
    const tables = [
      "rm_resources",
      "rm_references",
      "rm_activity",
      "rm_operations",
      "kv_vaults",
      "kv_secrets",
      "kv_secret_versions",
      "deploy_env_vars",
      "deploy_targets",
      "resources",
      "resource_connections",
    ].map(digest);
    const [row] = await host.db.execute<Record<string, string>>(
      sql`SELECT ${sql.join(tables, sql`, `)}`,
    );
    return row;
  }

  /** The site's documents with every vault reference read back. */
  async function documentsOf({ targetId }: TestSite) {
    const [row] = await host.db
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(
        and(
          eq(rmResources.backingId, targetId),
          eq(rmResources.type, "Deniz.Web/sites"),
        ),
      );
    if (row === undefined) throw new Error("site not registered");
    const found: Record<string, Record<string, string>> = {};
    for (const { name, values } of await settingsDocuments(host.db, row.id)) {
      const read: Record<string, string> = {};
      for (const [key, setting] of Object.entries(values))
        read[key] =
          setting.kind === "vault"
            ? await readSecretValue(
                { db: host.db, kms },
                setting.vault,
                setting.secret,
              )
            : formatSettingValue(setting);
      found[name] = read;
    }
    return found;
  }

  /** The `groups.yaml` that describes every site and resource of the host. */
  async function estateManifest() {
    const snapshot = await readLegacySnapshot(host.db);
    const existing = await readExistingRegistry(host.db);
    const namesByBacking = new Map(
      existing.resources.map(({ backingId, name }) => [backingId, name]),
    );
    return {
      version: 1,
      expected: {
        projects: snapshot.projects.length,
        databaseOnlyProjects: 0,
        targets: snapshot.targets.length,
        pausedTargets: 0,
        resources: snapshot.resources.length,
        activeDomains: 0,
      },
      groups: {
        [GROUP]: {
          sites: snapshot.targets.map(({ name }) => name),
          resources: snapshot.resources.map(({ id, kind, name }) => ({
            kind,
            name,
            as: namesByBacking.get(id),
          })),
        },
      },
    };
  }

  /** What a registry backfill would change now. */
  async function backfillChanges() {
    const existing = await readExistingRegistry(host.db);
    const { desired } = planDesiredRegistry(
      await readLegacySnapshot(host.db),
      groupsManifestSchema.parse(await estateManifest()),
    );
    return { existing, changes: diffRegistry(desired, existing) };
  }

  let shop: TestSite;
  let narrow: TestSite;
  let provided: TestSite;
  let loose: TestSite;
  let mover: TestSite;
  let frozen: TestSite;
  let frozenBare: TestSite;
  let database: TestDatabase;
  let slots: Record<"production" | "preview" | "staging", TestSlot>;

  const literalClasses: Record<string, Record<string, SettingClass>> = {};

  async function literals(
    site: TestSite,
    rows: [
      key: string,
      name: string,
      scope: "all" | "production" | "preview" | "environment",
      environmentId?: string,
    ][],
    setting: SettingClass = "secret",
  ) {
    literalClasses[site.name] = {
      ...literalClasses[site.name],
      ...Object.fromEntries(rows.map(([key]) => [key, setting])),
    };
    await fixture.legacyVars(
      site,
      rows.map(([key, name, scope, environmentId]) => ({
        key,
        source: "literal" as const,
        value: value(name),
        scope,
        ...(environmentId === undefined ? {} : { environmentId }),
      })),
    );
  }

  let before: Awaited<ReturnType<typeof stored>>;
  let afterDry: Awaited<ReturnType<typeof stored>>;
  let afterFirst: Awaited<ReturnType<typeof stored>>;
  let afterSecond: Awaited<ReturnType<typeof stored>>;
  let dry: Run;
  let first: Run;
  let second: Run;
  let firstDocuments: Record<string, Awaited<ReturnType<typeof documentsOf>>>;

  beforeAll(async () => {
    await host.setUp();
    shop = await fixture.site("shop");
    narrow = await fixture.site("narrow");
    provided = await fixture.site("provided");
    loose = await fixture.site("loose");
    mover = await fixture.site("mover");
    frozen = await fixture.site("frozen");
    frozenBare = await fixture.site("frozen-bare");
    const staging = await host.addEnvironment(
      shop.targetId,
      "staging",
      "staging",
    );
    slots = {
      production: { kind: "production" },
      preview: { kind: "preview" },
      staging: { kind: "environment", environmentId: staging },
    };
    database = await fixture.database("postgres", "shop-db");
    const cache = await fixture.database("redis", "shop-cache");
    await fixture.connect(database, shop);
    await fixture.connect(cache, shop);
    await fixture.connect(database, mover);

    await literals(mover, [
      ["MOVED", "moved", "all"],
      ["STAYS", "stays", "all"],
      ["EDITED", "edited", "all"],
    ]);
    await literals(shop, [
      ["TOKEN", "token", "all"],
      ["SPLIT", "split-all", "all"],
      ["SPLIT", "split-production", "production"],
      ["SPLIT", "split-preview", "preview"],
      ["SPLIT", "split-staging", "environment", staging],
      ["LIVE_ONLY", "live-only", "production"],
      ["PREVIEW_ONLY", "preview-only", "preview"],
      ["STAGING_ONLY", "staging-only", "environment", staging],
    ]);
    const bound: (typeof deployEnvVars.$inferInsert)[] = [
      ["DATABASE_URL", "database.postgres.url"],
      ["DB_HOST", "database.postgres.host"],
      ["DB_PORT", "database.postgres.port"],
      ["DB_USER", "database.postgres.user"],
      ["DB_PASSWORD", "database.postgres.password"],
      ["DB_NAME", "database.postgres.database"],
      ["CACHE_URL", "database.redis.url"],
      ["PROJECT", "project.slug"],
    ].map(([key = "", reference = ""]) => ({
      targetId: shop.targetId,
      key,
      source: "binding",
      reference,
    }));
    await host.db.insert(deployEnvVars).values([
      ...bound,
      {
        targetId: shop.targetId,
        key: "LIVE_DB_HOST",
        source: "binding",
        reference: "database.postgres.host",
        scope: "production",
      },
      {
        targetId: shop.targetId,
        key: "ADDRESS",
        source: "template",
        template: "${database.postgres.host}:${database.postgres.port}",
      },
      {
        targetId: provided.targetId,
        key: "WHERE",
        source: "template",
        template: "${project.slug}/${deployment.environment}",
      },
      {
        targetId: loose.targetId,
        key: "NO_DATABASE",
        source: "binding",
        reference: "database.mongodb.url",
      },
      {
        targetId: mover.targetId,
        key: "MOVED_DB",
        source: "binding",
        reference: "database.postgres.url",
      },
    ]);

    await literals(narrow, [["LIVE_ONLY", "narrow", "production"]]);
    const unnamed = await host.addEnvironment(
      loose.targetId,
      "default",
      "default",
    );
    await host.db.insert(deployEnvVars).values({
      targetId: loose.targetId,
      key: "UNSCOPED",
      source: "binding",
      reference: "database.postgres.url",
      scope: "environment",
      environmentId: unnamed,
    });

    await literals(frozen, [["TOKEN", "frozen-legacy", "all"]]);
    await fixture.settings(frozen, { KEPT: plain("kept") });
    await fixture.forceSource(frozen, "platform");
    await literals(frozenBare, [["TOKEN", "frozen-bare-legacy", "all"]]);
    await fixture.forceSource(frozenBare, "platform");

    writeFileSync(
      classification,
      JSON.stringify({ version: 1, groups: { [GROUP]: literalClasses } }),
    );

    writeFileSync(manifestPath, JSON.stringify(await estateManifest()));
    const backfill = await backfillChanges();
    await applyChangeSet(host.db, backfill.changes, backfill.existing);

    before = await stored();
    dry = run();
    afterDry = await stored();
    first = run("--execute");
    afterFirst = await stored();
    firstDocuments = {};
    for (const site of [
      shop,
      narrow,
      provided,
      loose,
      mover,
      frozen,
      frozenBare,
    ])
      firstDocuments[site.name] = await documentsOf(site);
    second = run("--execute");
    afterSecond = await stored();
  }, 120_000);

  afterAll(async () => {
    await host.tearDown();
    rmSync(directory, { recursive: true, force: true });
  });

  test("a run with no mode flag succeeds and writes nothing", () => {
    expect(dry.exitCode).toBe(0);
    expect(afterDry).toEqual(before);
  });

  test("--execute succeeds, platform sites and unconverted rows included", () => {
    expect(`${first.exitCode} ${first.output}`).toStartWith("0 ");
    expect(afterFirst).not.toEqual(before);
  });

  test("each row lands in its scope's document, bindings as references", () => {
    expect(firstDocuments.shop).toEqual({
      default: {
        TOKEN: value("token"),
        SPLIT: value("split-all"),
        DATABASE_URL: "@resource(shop-db).connectionString",
        DB_HOST: "@resource(shop-db).host",
        DB_PORT: "@resource(shop-db).port",
        DB_USER: "@resource(shop-db).username",
        DB_PASSWORD: "@resource(shop-db).password",
        DB_NAME: "@resource(shop-db).database",
        CACHE_URL: "@resource(shop-cache).connectionString",
        ADDRESS: "${@resource(shop-db).host}:${@resource(shop-db).port}",
      },
      production: {
        SPLIT: value("split-production"),
        LIVE_ONLY: value("live-only"),
        LIVE_DB_HOST: "@resource(shop-db).host",
      },
      preview: {
        SPLIT: value("split-preview"),
        PREVIEW_ONLY: value("preview-only"),
      },
      staging: {
        SPLIT: value("split-staging"),
        STAGING_ONLY: value("staging-only"),
      },
    });
  });

  test("a legacy site with nothing for every deployment gets an empty default", () => {
    expect(firstDocuments.narrow).toEqual({
      default: {},
      production: { LIVE_ONLY: value("narrow") },
    });
    expect(firstDocuments.provided).toEqual({ default: {} });
    expect(firstDocuments.loose).toEqual({ default: {} });
  });

  test("a site already on platform is listed and not written", () => {
    expect(firstDocuments.frozen).toEqual({ default: { KEPT: "kept" } });
    expect(firstDocuments["frozen-bare"]).toEqual({});
    for (const { output } of [dry, first]) {
      expect(output).toMatch(/refused/i);
      expect(output).toMatch(/\bfrozen\b(?!-)/);
      expect(output).toContain("frozen-bare");
    }
  });

  test("a row that cannot convert and a row with no document are named", () => {
    for (const { output } of [dry, first]) {
      expect(output).toContain("NO_DATABASE");
      expect(output).toContain("UNSCOPED");
      expect(output).toMatch(/unscoped/);
    }
  });

  test("a second import changes nothing", () => {
    expect(second.exitCode).toBe(0);
    expect(afterSecond).toEqual(afterFirst);
  });

  test("the imported site gets the same environment in every slot, with nothing to accept", async () => {
    const legacy: Record<string, Record<string, string>> = {};
    for (const [name, slot] of Object.entries(slots))
      legacy[name] = await fixture.env(shop, slot);
    expect(legacy.staging).toMatchObject({
      SPLIT: value("split-staging"),
      DB_PASSWORD: database.password,
    });
    const response = await host.call(
      `${host.siteId(shop.name)}/settingsSource`,
      { method: "PUT", body: { source: "platform" } },
    );
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    expect(settingsSourceResultSchema.parse(JSON.parse(text)).changed).toBe(
      true,
    );
    for (const [name, slot] of Object.entries(slots))
      expect({ name, env: await fixture.env(shop, slot) }).toEqual({
        name,
        env: legacy[name] ?? {},
      });
    await fixture.forceSource(shop, "legacy");
  });

  test("a registry backfill after the import plans no change", async () => {
    const { existing, changes } = await backfillChanges();
    const kinds = new Set(existing.references.map(({ kind }) => kind));
    expect([...kinds].sort()).toEqual(["connection", "setting"]);
    expect(changes.deleteReferences).toEqual([]);
    expect(countChanges(changes)).toBe(0);
  });

  describe("after rows were rescoped to production", () => {
    let moved: Run;

    beforeAll(async () => {
      const current = await readSiteSettings(host.db, mover.targetId);
      await fixture.settings(mover, {
        ...current,
        EDITED: plain(value("edited-by-hand")),
      });
      for (const key of ["MOVED", "MOVED_DB", "EDITED"])
        await host.db
          .update(deployEnvVars)
          .set({ scope: "production" })
          .where(
            and(
              eq(deployEnvVars.targetId, mover.targetId),
              eq(deployEnvVars.key, key),
            ),
          );
      const untouched = await stored();
      dry = run();
      expect(await stored()).toEqual(untouched);
      moved = run("--execute");
    }, 60_000);

    test("the first import had put them in default", () => {
      expect(firstDocuments.mover).toEqual({
        default: {
          MOVED: value("moved"),
          STAYS: value("stays"),
          EDITED: value("edited"),
          MOVED_DB: "@resource(shop-db).connectionString",
        },
      });
    });

    test("they move to production, and an edited default value stays and is listed", async () => {
      expect(`${moved.exitCode} ${moved.output}`).toStartWith("0 ");
      const { default: shared, production } = await documentsOf(mover);
      expect(shared).toEqual({
        STAYS: value("stays"),
        EDITED: value("edited-by-hand"),
      });
      expect(production).toMatchObject({
        MOVED: value("moved"),
        MOVED_DB: "@resource(shop-db).connectionString",
      });
      expect(moved.output).toMatch(/kept/i);
      expect(moved.output).toContain("EDITED");
    });

    test("previews no longer read what moved", async () => {
      const { settings } = await readSlotDocuments(host.db, mover.targetId, {
        kind: "preview",
      });
      expect(Object.keys(settings).sort()).toEqual(["EDITED", "STAYS"]);
    });

    test("importing once more changes nothing", async () => {
      const settled = await stored();
      const again = run("--execute");
      expect(again.exitCode).toBe(0);
      expect(await stored()).toEqual(settled);
    });

    test("no run printed a value", () => {
      for (const { output } of [dry, first, second, moved]) {
        expect(output).not.toContain(MARK);
        expect(output).not.toContain(database.password);
      }
    });

    test("neither does one that conflicts with the vault or cannot decrypt a row", async () => {
      await literals(narrow, [["LIVE_ONLY", "narrow-changed", "production"]]);
      const conflicting = run("--execute");
      expect(conflicting.output).toMatch(/conflict/i);
      const undecryptable = runWith({
        DEPLOY_ENV_ENCRYPTION_KEY:
          "another-env-encryption-key-of-32-bytes-or-so",
      });
      expect(undecryptable.exitCode).not.toBe(0);
      for (const { output } of [conflicting, undecryptable]) {
        expect(output).not.toContain(MARK);
        expect(output).not.toContain(database.password);
      }
    });
  });
});
