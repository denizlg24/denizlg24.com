import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { deployments, rmResources } from "@repo/cloud-core/db/schema";
import {
  createResourceReader,
  findReferencedResource,
  readSiteSettings,
  readSlotSettings,
  referenceSiteOf,
} from "@repo/cloud-core/platform";
import {
  deploySiteResponseSchema,
  platformErrorResponseSchema,
  type SettingValue,
  settingsSchema,
} from "@repo/schemas/platform";
import { eq, inArray } from "drizzle-orm";

import {
  createDeployHost,
  DATABASE_HOSTS,
  DATABASE_SECRET,
  errorOf,
} from "./deploy-host.test-support";
import {
  createSettingsFixture,
  plain,
  resource,
  secret,
  settingsGithub,
  type TestDatabase,
  type TestSite,
  type TestSlot,
  template,
} from "./site-settings.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 * Database passwords are the ones the engines were told to create.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "site-env";
const OTHER_GROUP = "site-env-other";
const PRODUCTION: TestSlot = { kind: "production" };
const PREVIEW: TestSlot = { kind: "preview" };

describeDb("the environment a site's deployments get", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: GROUP,
    github: settingsGithub(),
  });
  const fixture = createSettingsFixture(host, GROUP);

  beforeAll(async () => {
    await host.setUp();
    await host.write(`/resourceGroups/${OTHER_GROUP}`, {
      method: "PUT",
      body: {},
    });
  });

  afterAll(async () => {
    await host.tearDown();
  });

  describe("slot documents and legacy rows", () => {
    let site: TestSite;
    let staging: TestSlot;

    beforeAll(async () => {
      site = await fixture.site("layers");
      const environmentId = await host.addEnvironment(
        site.targetId,
        "staging",
        "staging",
      );
      staging = { kind: "environment", environmentId };
      const db = await fixture.database("postgres", "layers-db");
      await fixture.connect(db, site);
      await fixture.legacyVars(site, [
        {
          key: "LEGACY_LITERAL",
          source: "literal",
          value: "legacy-literal",
          scope: "all",
        },
        {
          key: "MODE",
          source: "literal",
          value: "legacy-mode",
          scope: "all",
        },
        {
          key: "LEGACY_DB",
          source: "binding",
          reference: "database.postgres.url",
          scope: "all",
        },
        {
          key: "MIXED",
          source: "template",
          template: "${project.slug}@${database.postgres.host}",
          scope: "all",
        },
        {
          key: "PROJECT",
          source: "binding",
          reference: "project.slug",
          scope: "all",
        },
        {
          key: "WHERE",
          source: "template",
          template: "${project.slug}/${deployment.environment}",
          scope: "all",
        },
        {
          key: "PINNED",
          source: "binding",
          reference: "project.name",
          scope: "all",
        },
        {
          key: "PROVIDED_IN_PREVIEW",
          source: "binding",
          reference: "deployment.kind",
          scope: "preview",
        },
        {
          key: "PROVIDED_IN_STAGING",
          source: "binding",
          reference: "deployment.kind",
          scope: "environment",
          environmentId,
        },
      ]);
      await fixture.settings(site, {
        SHARED: plain("shared"),
        MODE: plain("default"),
        PINNED: plain("pinned-by-setting"),
      });
      await fixture.settings(
        site,
        { MODE: plain("production"), PROD_ONLY: plain("p") },
        "production",
      );
      await fixture.settings(
        site,
        { MODE: plain("preview"), PREVIEW_ONLY: plain("v") },
        "preview",
      );
      await fixture.settings(
        site,
        { MODE: plain("staging"), STAGING_ONLY: plain("s") },
        "staging",
      );
    });

    const common = {
      SHARED: "shared",
      PINNED: "pinned-by-setting",
      PROJECT: "p-layers",
    };

    test("production reads default, its own document and the provided rows", async () => {
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site, PRODUCTION)).toEqual({
        ...common,
        MODE: "production",
        PROD_ONLY: "p",
        WHERE: "p-layers/production",
      });
    });

    test("a preview reads default, its own document and the provided rows", async () => {
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site, PREVIEW)).toEqual({
        ...common,
        MODE: "preview",
        PREVIEW_ONLY: "v",
        WHERE: "p-layers/preview",
        PROVIDED_IN_PREVIEW: "preview",
      });
    });

    test("a custom environment reads default, its own document and the provided rows", async () => {
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site, staging)).toEqual({
        ...common,
        MODE: "staging",
        STAGING_ONLY: "s",
        WHERE: "p-layers/staging",
        PROVIDED_IN_STAGING: "environment",
      });
    });

    test("a legacy site ignores every document", async () => {
      await fixture.forceSource(site, "legacy");
      const env = await fixture.env(site, PRODUCTION);
      expect(Object.keys(env).sort()).toEqual([
        "LEGACY_DB",
        "LEGACY_LITERAL",
        "MIXED",
        "MODE",
        "PINNED",
        "PROJECT",
        "WHERE",
      ]);
      expect(env).toMatchObject({
        LEGACY_LITERAL: "legacy-literal",
        MODE: "legacy-mode",
        PINNED: "p-layers",
        MIXED: "p-layers@pg.denizlg24.test",
      });
    });

    test("readSlotSettings overlays the slot's document; readSiteSettings reads one", async () => {
      expect(
        await readSlotSettings(host.db, site.targetId, {
          kind: "environment",
          environmentName: "staging",
        }),
      ).toEqual({
        SHARED: plain("shared"),
        PINNED: plain("pinned-by-setting"),
        MODE: plain("staging"),
        STAGING_ONLY: plain("s"),
      });
      expect(await readSiteSettings(host.db, site.targetId)).toEqual({
        SHARED: plain("shared"),
        MODE: plain("default"),
        PINNED: plain("pinned-by-setting"),
      });
      expect(
        await readSiteSettings(host.db, site.targetId, "production"),
      ).toEqual({ MODE: plain("production"), PROD_ONLY: plain("p") });
      expect(await readSiteSettings(host.db, site.targetId, "qa")).toEqual({});
    });
  });

  test("a key removed from the settings stays absent though a legacy literal has it", async () => {
    const site = await fixture.site("removed");
    await fixture.legacyVars(site, [
      { key: "TOKEN", source: "literal", value: "old", scope: "all" },
    ]);
    await fixture.settings(site, { TOKEN: plain("new"), KEEP: plain("k") });
    await fixture.forceSource(site, "platform");
    expect(await fixture.env(site)).toEqual({ TOKEN: "new", KEEP: "k" });
    await fixture.settings(site, { KEEP: plain("k") });
    expect(await fixture.env(site)).toEqual({ KEEP: "k" });
  });

  describe("resource references", () => {
    const databases: Record<"postgres" | "mongodb" | "redis", string> = {
      postgres: DATABASE_HOSTS.postgresExternal,
      mongodb: DATABASE_HOSTS.mongodbExternal,
      redis: DATABASE_HOSTS.redisExternal,
    };

    for (const [kind, address] of Object.entries(databases)) {
      if (kind !== "postgres" && kind !== "mongodb" && kind !== "redis")
        continue;
      test(`a ${kind} reference gives its external address and credentials`, async () => {
        const db = await fixture.database(kind, `ref-${kind}`);
        const site = await fixture.site(`reads-${kind}`);
        await fixture.settings(site, {
          URL: resource(db.name, "connectionString"),
          HOST: resource(db.name, "host"),
          PORT: resource(db.name, "port"),
          USERNAME: resource(db.name, "username"),
          PASSWORD: resource(db.name, "password"),
          ADDRESS: template(
            `x://\${@resource(${db.name}).host}:\${@resource(${db.name}).port}/end`,
          ),
        });
        await fixture.forceSource(site, "platform");
        const env = await fixture.env(site);
        const [host_, port] = address.split(":");
        expect(env).toMatchObject({
          HOST: host_,
          PORT: port,
          USERNAME: db.username,
          PASSWORD: db.password,
          ADDRESS: `x://${address}/end`,
        });
        const url = new URL(env.URL ?? "");
        expect(url.host).toBe(address);
        expect(decodeURIComponent(url.username)).toBe(db.username);
        expect(decodeURIComponent(url.password)).toBe(db.password);
        if (kind !== "redis") expect(url.pathname).toBe(`/${db.dbName}`);
      });
    }

    test("database is the identifier of a Postgres or Mongo database", async () => {
      const site = await fixture.site("reads-identifiers");
      const postgres = await fixture.database("postgres", "ident-pg");
      const mongo = await fixture.database("mongodb", "ident-mongo");
      await fixture.settings(site, {
        PG: resource(postgres.name, "database"),
        MONGO: resource(mongo.name, "database"),
      });
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site)).toEqual({
        PG: postgres.dbName,
        MONGO: mongo.dbName,
      });
    });

    test("keyPrefix is the Redis identifier without a trailing colon", async () => {
      const site = await fixture.site("reads-prefix");
      const redis = await fixture.database("redis", "ident-redis");
      await fixture.settings(site, {
        PREFIX: resource(redis.name, "keyPrefix"),
      });
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site)).toEqual({ PREFIX: redis.dbName });
      expect(redis.dbName.endsWith(":")).toBe(false);
    });

    test("a database of the site's group wins over a connected one of the same name", async () => {
      const site = await fixture.site("group-first");
      const own = await fixture.database("postgres", "shared-name");
      const connected = await fixture.database(
        "mongodb",
        "shared-name",
        OTHER_GROUP,
      );
      await fixture.connect(connected, site);
      await fixture.settings(site, {
        PASSWORD: resource("shared-name", "password"),
      });
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site)).toEqual({ PASSWORD: own.password });
    });

    test("a connected database of another group resolves", async () => {
      const site = await fixture.site("connected");
      const db = await fixture.database("postgres", "far-db", OTHER_GROUP);
      await fixture.connect(db, site);
      await fixture.settings(site, {
        PASSWORD: resource("far-db", "password"),
      });
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site)).toEqual({ PASSWORD: db.password });
    });

    describe("that cannot resolve", () => {
      let site: TestSite;
      let postgres: TestDatabase;

      beforeAll(async () => {
        site = await fixture.site("unresolvable");
        postgres = await fixture.database("postgres", "good-pg");
        await fixture.database("redis", "good-redis");
        await fixture.database("postgres", "twin");
        await fixture.database("redis", "twin");
        await fixture.database("postgres", "stranger", OTHER_GROUP);
        const gone = await fixture.database("postgres", "deleted-db");
        await host.write(`${gone.id}?confirm=${gone.name}`, {
          method: "DELETE",
        });
      });

      const cases: [string, SettingValue][] = [
        ["a missing database", resource("never-existed", "host")],
        ["a deleted database", resource("deleted-db", "host")],
        [
          "an unconnected database of another group",
          resource("stranger", "host"),
        ],
        ["a name two databases of the group share", resource("twin", "host")],
        ["database on Redis", resource("good-redis", "database")],
        ["keyPrefix on Postgres", resource("good-pg", "keyPrefix")],
        [
          "a template with one bad reference",
          template(
            "${@resource(good-pg).password}@${@resource(never-existed).host}",
          ),
        ],
      ];

      for (const [label, value] of cases) {
        test(`${label}: a platform site refuses to store it`, async () => {
          await fixture.forceSource(site, "platform");
          const response = await fixture.putDocument(site, {
            FINE: resource("good-pg", "password"),
            BROKEN_KEY: value,
          });
          expect(response.status).toBe(400);
          const { error } = platformErrorResponseSchema.parse(
            await response.json(),
          );
          expect(error.code).toBe("SETTING_UNRESOLVABLE");
          expect(error.message).toContain("BROKEN_KEY");
          expect(error.message).not.toContain("FINE");
          expect(JSON.stringify(error)).not.toContain(postgres.password);
        });

        test(`${label}: neither a deploy nor the agent gets an environment`, async () => {
          await fixture.forceSource(site, "legacy");
          await fixture.settings(site, {
            FINE: resource("good-pg", "password"),
            BROKEN_KEY: value,
          });
          await fixture.forceSource(site, "platform");
          const deploy = await host.call(`${host.siteId(site.name)}/deploy`, {
            method: "POST",
            body: {},
          });
          for (const response of [
            deploy,
            await fixture.fetchEnv(site, PRODUCTION),
          ]) {
            const text = await response.text();
            expect(response.status).toBe(400);
            expect(text).toContain("PLATFORM_SETTING_UNRESOLVABLE");
            expect(text).toContain("BROKEN_KEY");
            expect(text).not.toContain("FINE");
            expect(text).not.toContain(postgres.password);
          }
        });
      }
    });

    describe("connection scope", () => {
      let site: TestSite;
      let staging: TestSlot;
      let production: TestDatabase;
      let stagingOnly: TestDatabase;

      beforeAll(async () => {
        site = await fixture.site("scoped");
        const environmentId = await host.addEnvironment(
          site.targetId,
          "staging",
          "staging",
        );
        staging = { kind: "environment", environmentId };
        production = await fixture.database("postgres", "prod-db", OTHER_GROUP);
        await fixture.connect(production, site, "production");
        stagingOnly = await fixture.database("redis", "stage-db", OTHER_GROUP);
        await fixture.connect(stagingOnly, site, "environment", environmentId);
      });

      async function reads(name: string): Promise<void> {
        await fixture.forceSource(site, "legacy");
        await fixture.settings(site, { PASSWORD: resource(name, "password") });
        await fixture.forceSource(site, "platform");
      }

      test("a production-only connection resolves in production alone", async () => {
        await reads("prod-db");
        expect(await fixture.env(site, PRODUCTION)).toEqual({
          PASSWORD: production.password,
        });
        for (const slot of [PREVIEW, staging])
          expect(await errorOf(await fixture.fetchEnv(site, slot))).toContain(
            "PLATFORM_SETTING_UNRESOLVABLE",
          );
      });

      test("being in the site's group does not widen a production-only connection", async () => {
        const own = await fixture.database("postgres", "own-prod-db");
        await fixture.connect(own, site, "production");
        await reads("own-prod-db");
        expect(await fixture.env(site, PRODUCTION)).toEqual({
          PASSWORD: own.password,
        });
        expect(await errorOf(await fixture.fetchEnv(site, PREVIEW))).toContain(
          "PLATFORM_SETTING_UNRESOLVABLE",
        );
      });

      test("an environment's connection resolves in that environment alone", async () => {
        await reads("stage-db");
        expect(await fixture.env(site, staging)).toEqual({
          PASSWORD: stagingOnly.password,
        });
        for (const slot of [PREVIEW, PRODUCTION])
          expect(await errorOf(await fixture.fetchEnv(site, slot))).toContain(
            "PLATFORM_SETTING_UNRESOLVABLE",
          );
      });

      test("a preview deploy that reads a production-only database is refused, a production one is queued", async () => {
        await reads("prod-db");
        await host.setHistory(site.targetId, []);
        const path = `${host.siteId(site.name)}/deploy`;
        const preview = await host.call(path, {
          method: "POST",
          body: { ref: "feature" },
        });
        expect(await preview.text()).toContain("PLATFORM_SETTING_UNRESOLVABLE");
        expect(await host.deploymentsOf(site.targetId)).toEqual([]);
        const queued = await host.call(path, { method: "POST", body: {} });
        expect(queued.status).toBe(200);
        expect(await host.deploymentsOf(site.targetId)).toHaveLength(1);
      });

      test("a slot document decides what a slot needs", async () => {
        await reads("prod-db");
        await fixture.settings(site, { PASSWORD: plain("fake") }, "preview");
        expect(await fixture.env(site, PREVIEW)).toEqual({ PASSWORD: "fake" });
        const response = await host.call(fixture.documentId(site, "preview"), {
          method: "DELETE",
        });
        expect(response.status).toBe(204);
      });

      test("the lookup and the reader answer null outside the scope", async () => {
        const reference = await referenceSiteOf(host.db, site.targetId);
        if (reference === null) throw new Error("site not registered");
        const slot = (deploymentKind: "production" | "preview") => ({
          deploymentKind,
          environmentId: null,
        });
        const found = await findReferencedResource(
          host.db,
          reference,
          "prod-db",
          slot("production"),
        );
        expect(found?.id).toBe(production.resourceId);
        expect(
          await findReferencedResource(
            host.db,
            reference,
            "prod-db",
            slot("preview"),
          ),
        ).toBeNull();
        const reader = (kind: "production" | "preview") =>
          createResourceReader(host.db, {
            ...reference,
            ...slot(kind),
            encryptionSecret: DATABASE_SECRET,
            hosts: DATABASE_HOSTS,
          });
        expect(await reader("production")("prod-db", "password")).toBe(
          production.password,
        );
        expect(await reader("preview")("prod-db", "password")).toBeNull();
        expect(await reader("production")("prod-db", "keyPrefix")).toBeNull();
      });
    });
  });

  describe("a site without a default document", () => {
    const missing: [string, string[]][] = [
      ["no document", []],
      ["only a production document", ["production"]],
      ["only a preview document", ["preview"]],
      ["a document for every slot but no default", ["production", "preview"]],
    ];

    /** `<status> <has the code>` of both deploy routes and the queue after. */
    async function deploys(site: TestSite) {
      await host.setHistory(site.targetId, []);
      const platform = await host.call(`${host.siteId(site.name)}/deploy`, {
        method: "POST",
        body: {},
      });
      const forge = await host.forge(`/targets/${site.targetId}/deployments`, {
        method: "POST",
        body: { ref: "main" },
      });
      return {
        platform: await platform.text(),
        forge: await forge.text(),
        ok: [platform.ok, forge.ok],
        queued: (await host.deploymentsOf(site.targetId)).length,
      };
    }

    for (const [index, [label, documents]] of missing.entries()) {
      test(`${label}: neither deploys nor resolves on platform, and does both on legacy`, async () => {
        const site = await fixture.site(`missing-${index}`);
        await fixture.legacyVars(site, [
          { key: "A", source: "literal", value: "legacy", scope: "all" },
        ]);
        for (const document of documents)
          await fixture.settings(site, { A: plain(document) }, document);

        expect(await fixture.env(site)).toEqual({ A: "legacy" });
        expect((await deploys(site)).ok).toEqual([true, true]);

        await fixture.forceSource(site, "platform");
        const refused = await deploys(site);
        expect(refused.ok).toEqual([false, false]);
        expect(refused.platform).toContain("PLATFORM_SETTINGS_MISSING");
        expect(refused.forge).toContain("PLATFORM_SETTINGS_MISSING");
        expect(refused.queued).toBe(0);
        for (const slot of [PRODUCTION, PREVIEW]) {
          const response = await fixture.fetchEnv(site, slot);
          expect(response.ok).toBe(false);
          expect(await response.text()).toContain("PLATFORM_SETTINGS_MISSING");
        }
      });
    }

    test("an empty default document is enough", async () => {
      const site = await fixture.site("empty-default");
      await fixture.settings(site, {});
      await fixture.forceSource(site, "platform");
      expect(await fixture.env(site)).toEqual({});
      expect((await deploys(site)).platform).not.toContain("error");
      await fixture.settings(site, { A: plain("p") }, "production");
      expect(await fixture.env(site)).toEqual({ A: "p" });
    });

    test("a default document deleted while on legacy counts as none", async () => {
      const site = await fixture.site("deleted-default");
      await fixture.settings(site, { A: plain("1") });
      const deleted = await host.call(fixture.documentId(site), {
        method: "DELETE",
      });
      expect(deleted.status).toBe(204);
      await fixture.forceSource(site, "platform");
      expect(await (await fixture.fetchEnv(site, PRODUCTION)).text()).toContain(
        "PLATFORM_SETTINGS_MISSING",
      );
      expect((await deploys(site)).platform).toContain(
        "PLATFORM_SETTINGS_MISSING",
      );
    });

    test("a site with no registry row fails the same way on platform only", async () => {
      const site = await fixture.site("unregistered");
      await fixture.settings(site, { A: plain("1") });
      const [row] = await host.db
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(eq(rmResources.backingId, site.targetId));
      if (row === undefined) throw new Error("site not registered");
      await host.db.delete(rmResources).where(eq(rmResources.parentId, row.id));
      await host.db
        .delete(rmResources)
        .where(inArray(rmResources.id, [row.id]));

      expect(await fixture.env(site)).toEqual({});
      await fixture.forceSource(site, "platform");
      expect(await (await fixture.fetchEnv(site, PRODUCTION)).text()).toContain(
        "PLATFORM_SETTINGS_MISSING",
      );
      expect((await deploys(site)).forge).toContain(
        "PLATFORM_SETTINGS_MISSING",
      );
    });
  });

  describe("a database of the site's own group", () => {
    let count = 0;

    /** A site with a staging and a qa environment, and an in-group database. */
    async function scene() {
      count += 1;
      const site = await fixture.site(`own-${count}`);
      const environment = async (name: string): Promise<TestSlot> => ({
        kind: "environment",
        environmentId: await host.addEnvironment(site.targetId, name, name),
      });
      const slots = {
        production: PRODUCTION,
        preview: PREVIEW,
        staging: await environment("staging"),
        qa: await environment("qa"),
      };
      const db = await fixture.database("postgres", `own-db-${count}`);
      return { site, slots, db };
    }
    type SlotName = keyof Awaited<ReturnType<typeof scene>>["slots"];

    /** Puts `KEY` in one document, over an otherwise plain default. */
    async function store(
      site: TestSite,
      db: TestDatabase,
      document: string,
    ): Promise<void> {
      await fixture.forceSource(site, "legacy");
      if (document !== "default") await fixture.settings(site, {});
      await fixture.settings(
        site,
        { KEY: resource(db.name, "password") },
        document,
      );
      await fixture.forceSource(site, "platform");
    }

    async function expectRefused(site: TestSite, slot: TestSlot) {
      const response = await fixture.fetchEnv(site, slot);
      const text = await response.text();
      expect(response.ok).toBe(false);
      expect(text).toContain("PLATFORM_SETTING_UNRESOLVABLE");
      expect(text).toContain("KEY");
    }

    const BRANCHES: Record<SlotName, string | null> = {
      production: null,
      preview: "feature",
      staging: "staging",
      qa: null,
    };

    async function deploy(site: TestSite, slot: SlotName): Promise<string> {
      await host.setHistory(site.targetId, []);
      const ref = BRANCHES[slot];
      const response = await host.call(`${host.siteId(site.name)}/deploy`, {
        method: "POST",
        body: ref === null ? {} : { ref },
      });
      return response.ok ? "queued" : await errorOf(response);
    }

    describe("with no connection to the project", () => {
      test("production resolves it from default and from its own document", async () => {
        const { site, db } = await scene();
        await store(site, db, "default");
        expect(await fixture.env(site)).toEqual({ KEY: db.password });
        expect(await deploy(site, "production")).toBe("queued");
        const other = await scene();
        await store(other.site, other.db, "production");
        expect(await fixture.env(other.site)).toEqual({
          KEY: other.db.password,
        });
        expect(await deploy(other.site, "production")).toBe("queued");
      });

      test("a reference in default is refused in a preview and in an environment", async () => {
        const { site, db, slots } = await scene();
        await store(site, db, "default");
        for (const slot of ["preview", "staging"] as const) {
          await expectRefused(site, slots[slot]);
          expect(await deploy(site, slot)).toBe(
            "400 PLATFORM_SETTING_UNRESOLVABLE",
          );
          expect(await host.deploymentsOf(site.targetId)).toEqual([]);
        }
      });

      for (const slot of ["preview", "staging"] as const) {
        test(`${slot} resolves it when its own document names it`, async () => {
          const { site, db, slots } = await scene();
          await store(site, db, slot);
          expect(await fixture.env(site, slots[slot])).toEqual({
            KEY: db.password,
          });
          expect(await deploy(site, slot)).toBe("queued");
        });
      }

      test("its own document's reference wins over the same key in default", async () => {
        const { site, db, slots } = await scene();
        await store(site, db, "default");
        await fixture.settings(
          site,
          { KEY: resource(db.name, "username") },
          "preview",
        );
        expect(await fixture.env(site, slots.preview)).toEqual({
          KEY: db.username,
        });
        expect(await deploy(site, "preview")).toBe("queued");
        await expectRefused(site, slots.staging);
      });

      test("one key named by its own document does not admit another in default", async () => {
        const { site, db, slots } = await scene();
        await store(site, db, "default");
        await fixture.settings(
          site,
          { MINE: resource(db.name, "host") },
          "preview",
        );
        const response = await fixture.fetchEnv(site, slots.preview);
        const text = await response.text();
        expect(text).toContain("PLATFORM_SETTING_UNRESOLVABLE");
        expect(text).toContain("KEY");
        expect(text).not.toContain("MINE");
      });

      test("another environment's document is not its own", async () => {
        const { site, db, slots } = await scene();
        await store(site, db, "staging");
        expect(await fixture.env(site, slots.staging)).toEqual({
          KEY: db.password,
        });
        await fixture.forceSource(site, "legacy");
        await fixture.settings(site, { KEY: resource(db.name, "password") });
        await fixture.forceSource(site, "platform");
        await expectRefused(site, slots.qa);
        await expectRefused(site, slots.preview);
      });

      test("templates follow the same rule as references", async () => {
        const { site, db, slots } = await scene();
        const text = template(`u=\${@resource(${db.name}).username}`);
        await fixture.settings(site, { KEY: text });
        await fixture.forceSource(site, "platform");
        await expectRefused(site, slots.preview);
        await fixture.settings(site, { KEY: text }, "preview");
        expect(await fixture.env(site, slots.preview)).toEqual({
          KEY: `u=${db.username}`,
        });
      });

      test("another project's connection changes nothing", async () => {
        const { site, db, slots } = await scene();
        await fixture.connect(db, await fixture.site(`bystander-${count}`));
        await store(site, db, "default");
        expect(await fixture.env(site)).toEqual({ KEY: db.password });
        await expectRefused(site, slots.preview);
      });
    });

    const covering: [SlotName, "both" | "production" | "preview" | "own"][] = [
      ["production", "both"],
      ["production", "production"],
      ["preview", "both"],
      ["preview", "preview"],
      ["staging", "both"],
      ["staging", "own"],
    ];
    const notCovering: [SlotName, "production" | "preview" | "qa"][] = [
      ["production", "preview"],
      ["production", "qa"],
      ["preview", "production"],
      ["preview", "qa"],
      ["staging", "production"],
      ["staging", "preview"],
      ["staging", "qa"],
    ];

    async function connectFor(
      { site, db, slots }: Awaited<ReturnType<typeof scene>>,
      scope: "both" | "production" | "preview" | "own" | "qa",
    ): Promise<void> {
      if (scope === "own" || scope === "qa")
        await fixture.connect(
          db,
          site,
          "environment",
          slots[scope === "own" ? "staging" : "qa"].environmentId ?? null,
        );
      else await fixture.connect(db, site, scope);
    }

    for (const [slot, scope] of covering) {
      test(`a connection for ${scope} covers ${slot}: resolved from either document`, async () => {
        for (const document of ["default", slot]) {
          const made = await scene();
          await connectFor(made, scope);
          await store(made.site, made.db, document);
          expect(await fixture.env(made.site, made.slots[slot])).toEqual({
            KEY: made.db.password,
          });
          expect(await deploy(made.site, slot)).toBe("queued");
        }
      });
    }

    for (const [slot, scope] of notCovering) {
      test(`a connection for ${scope} alone refuses ${slot}, even from its own document`, async () => {
        for (const document of ["default", slot]) {
          const made = await scene();
          await connectFor(made, scope);
          await store(made.site, made.db, document);
          await expectRefused(made.site, made.slots[slot]);
          expect(await deploy(made.site, slot)).toBe(
            "400 PLATFORM_SETTING_UNRESOLVABLE",
          );
        }
      });
    }

    test("a slot's own document does not reach an unconnected database of another group", async () => {
      const { site, slots } = await scene();
      const far = await fixture.database(
        "postgres",
        `far-own-${count}`,
        OTHER_GROUP,
      );
      await store(site, far, "preview");
      await expectRefused(site, slots.preview);
    });
  });

  describe("a deployment that cannot resolve", () => {
    let site: TestSite;

    beforeAll(async () => {
      site = await fixture.site("survivor");
      // Written while legacy: a platform site would refuse to store it.
      await fixture.settings(site, { DB: resource("vanished-db", "password") });
      await fixture.forceSource(site, "platform");
    });

    async function withLive() {
      const [liveId, buildingId] = await host.setHistory(site.targetId, [
        fixture.seed(PRODUCTION, "ready", 0),
        fixture.seed(PRODUCTION, "building", 60),
      ]);
      if (liveId === undefined || buildingId === undefined)
        throw new Error("no history");
      await host.db
        .update(deployments)
        .set({ containerId: "11fe".repeat(16), port: 41_000 })
        .where(eq(deployments.id, liveId));
      const live = async () =>
        (await host.deploymentsOf(site.targetId)).find(
          (row) => row.id === liveId,
        );
      return { live, buildingId };
    }

    test("a refused deploy queues nothing and leaves the live one and its container alone", async () => {
      await withLive();
      const history = await host.deploymentsOf(site.targetId);
      const target = await host.target(site.name);
      const calls = host.agentCalls.length;
      const response = await host.call(`${host.siteId(site.name)}/deploy`, {
        method: "POST",
        body: {},
      });
      expect(await errorOf(response)).toBe("400 PLATFORM_SETTING_UNRESOLVABLE");
      expect(await host.deploymentsOf(site.targetId)).toEqual(history);
      expect(await host.target(site.name)).toEqual(target);
      expect(host.agentCalls.slice(calls)).toEqual([]);
    });

    test("an environment fetch that fails leaves the live one and its container alone", async () => {
      const { live, buildingId } = await withLive();
      const before = await live();
      const calls = host.agentCalls.length;
      const response = await host.agentEnv(buildingId);
      expect(await response.text()).toContain("PLATFORM_SETTING_UNRESOLVABLE");
      expect(await live()).toEqual(before);
      expect(before?.status).toBe("ready");
      expect(host.agentCalls.slice(calls)).toEqual([]);
    });
  });

  describe("resolved values", () => {
    const VAULT_VALUE = "fake-vault-password-4d1c";
    const spies = [
      spyOn(console, "log"),
      spyOn(console, "info"),
      spyOn(console, "warn"),
      spyOn(console, "error"),
      spyOn(console, "debug"),
    ];

    afterEach(() => {
      for (const spy of spies) spy.mockClear();
    });
    afterAll(() => {
      for (const spy of spies) spy.mockRestore();
    });

    test("appear in no settings read, deployment response, error, log or activity entry", async () => {
      const site = await fixture.site("quiet");
      const db = await fixture.database("postgres", "quiet-db");
      await fixture.vaultSecret("quiet-kv", "token", VAULT_VALUE);
      const values = {
        DB: resource(db.name, "connectionString"),
        PASSWORD: template(`p=\${@resource(${db.name}).password}`),
        TOKEN: secret("quiet-kv", "token"),
      };
      await fixture.settings(site, values);
      await fixture.forceSource(site, "platform");

      const resolved = await fixture.env(site);
      expect(resolved.PASSWORD).toBe(`p=${db.password}`);
      expect(resolved.TOKEN).toBe(VAULT_VALUE);

      const deployed = await host.call(`${host.siteId(site.name)}/deploy`, {
        method: "POST",
        body: {},
      });
      const deployText = await deployed.text();
      const { deploymentId } = deploySiteResponseSchema.parse(
        JSON.parse(deployText),
      );

      const read = await host.call(fixture.documentId(site));
      const readText = await read.text();
      expect(
        settingsSchema.parse(JSON.parse(readText)).properties.values,
      ).toEqual(values);

      const broken = await fixture.putDocument(site, {
        ...values,
        BROKEN: resource("nowhere", "host"),
      });
      expect(broken.status).toBe(400);

      const texts: Record<string, string> = {
        deployText,
        readText,
        broken: await broken.text(),
        site: await (await host.call(host.siteId(site.name))).text(),
        deployment: await (
          await host.forge(`/deployments/${deploymentId}`)
        ).text(),
        feed: await (
          await host.call(`/deployments?group=${GROUP}&site=${site.name}`)
        ).text(),
        activity: await (
          await host.call(`/resourceGroups/${GROUP}/activity`)
        ).text(),
        logs: JSON.stringify(spies.flatMap((spy) => spy.mock.calls)),
      };
      expect(texts.deployment).toContain(deploymentId);
      expect(texts.feed).toContain(deploymentId);
      expect(texts.activity).toContain("Deniz.Web/sites/settings");
      for (const [where, text] of Object.entries(texts)) {
        expect({
          where,
          password: text.includes(db.password),
          vault: text.includes(VAULT_VALUE),
        }).toEqual({ where, password: false, vault: false });
      }
    });
  });

  describe("settings documents", () => {
    let site: TestSite;
    let bare: TestSite;

    beforeAll(async () => {
      site = await fixture.site("documents");
      bare = await fixture.site("documents-bare");
      await host.addEnvironment(site.targetId, "staging", "staging");
      await fixture.settings(site, { A: plain("1") });
      await fixture.settings(bare, { A: plain("1") });
      await fixture.forceSource(site, "platform");
      await fixture.forceSource(bare, "platform");
    });

    for (const name of ["production", "preview", "staging"]) {
      test(`${name} can be written, read and deleted on a platform site`, async () => {
        const created = await fixture.putDocument(
          site,
          { B: plain("2") },
          name,
        );
        expect(created.status).toBe(201);
        const read = await host.call(fixture.documentId(site, name));
        expect(
          settingsSchema.parse(await read.json()).properties.values,
        ).toEqual({ B: plain("2") });
        const deleted = await host.call(fixture.documentId(site, name), {
          method: "DELETE",
        });
        expect(deleted.status).toBe(204);
        expect((await host.call(fixture.documentId(site, name))).status).toBe(
          404,
        );
      });
    }

    test("a name that is no slot and no environment is refused", async () => {
      expect(
        await errorOf(await fixture.putDocument(site, { B: plain("2") }, "qa")),
      ).toBe("400 WRITE_NOT_SUPPORTED");
    });

    test("another site's environment is not a name this site can use", async () => {
      expect(
        await errorOf(
          await fixture.putDocument(bare, { B: plain("2") }, "staging"),
        ),
      ).toBe("400 WRITE_NOT_SUPPORTED");
    });

    test("deleting default on a platform site is 409 SETTINGS_IN_USE and keeps it", async () => {
      const response = await host.call(fixture.documentId(site), {
        method: "DELETE",
      });
      expect(await errorOf(response)).toBe("409 SETTINGS_IN_USE");
      expect(await readSiteSettings(host.db, site.targetId)).toEqual({
        A: plain("1"),
      });
    });

    test("a slot stops reading its document once it is deleted", async () => {
      await fixture.settings(site, { A: plain("prod") }, "production");
      expect(await fixture.env(site)).toEqual({ A: "prod" });
      await host.call(fixture.documentId(site, "production"), {
        method: "DELETE",
      });
      expect(await fixture.env(site)).toEqual({ A: "1" });
    });
  });
});
