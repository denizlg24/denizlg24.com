import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type DeployEnvVarRow,
  deployEnvVars,
  rmResources,
} from "@repo/cloud-core/db/schema";
import {
  type BindingImportPlan,
  findReferencedResource,
  planBindingImport,
  referenceSiteOf,
} from "@repo/cloud-core/platform";
import { formatSettingValue } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import { createDeployHost } from "./deploy-host.test-support";
import {
  createSettingsFixture,
  settingsGithub,
  type TestSite,
} from "./site-settings.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "bindings";
const OTHER_GROUP = "bindings-other";

type Scope = Pick<DeployEnvVarRow, "scope" | "environmentId">;
const ALL: Scope = { scope: "all", environmentId: null };
const PRODUCTION: Scope = { scope: "production", environmentId: null };
const PREVIEW: Scope = { scope: "preview", environmentId: null };

describeDb("planning the import of database bindings", () => {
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

  async function binding(
    { targetId }: TestSite,
    key: string,
    reference: string,
    scope: Scope = ALL,
  ): Promise<void> {
    await host.db
      .insert(deployEnvVars)
      .values({ targetId, key, source: "binding", reference, ...scope });
  }

  async function templated(
    { targetId }: TestSite,
    key: string,
    text: string,
  ): Promise<void> {
    await host.db
      .insert(deployEnvVars)
      .values({ targetId, key, source: "template", template: text });
  }

  const plan = async ({ name, targetId }: TestSite) =>
    await planBindingImport(host.db, [{ targetId, group: GROUP, site: name }]);

  function documents({ references }: BindingImportPlan) {
    const found: Record<string, Record<string, string>> = {};
    for (const { document, key, value } of references)
      found[document] = {
        ...found[document],
        [key]: formatSettingValue(value),
      };
    return found;
  }

  /** The reason reported for `key`, which must be the only one unconverted. */
  function reasonFor(key: string, { unconverted }: BindingImportPlan): string {
    expect(unconverted).toHaveLength(1);
    const [entry] = unconverted;
    expect(entry?.label).toContain(key);
    expect(entry?.reason ?? "").not.toBe("");
    return entry?.reason ?? "";
  }

  const properties = {
    url: "connectionString",
    host: "host",
    port: "port",
    user: "username",
    password: "password",
    database: "database",
  };

  for (const kind of ["postgres", "mongodb"] as const) {
    test(`every ${kind} binding becomes a reference to the connected database`, async () => {
      const site = await fixture.site(`fields-${kind}`);
      await fixture.connect(
        await fixture.database(kind, `fields-${kind}-db`),
        site,
      );
      for (const field of Object.keys(properties))
        await binding(site, field.toUpperCase(), `database.${kind}.${field}`);
      const result = await plan(site);
      expect(documents(result)).toEqual({
        default: Object.fromEntries(
          Object.entries(properties).map(([field, property]) => [
            field.toUpperCase(),
            `@resource(fields-${kind}-db).${property}`,
          ]),
        ),
      });
      expect(result.unconverted).toEqual([]);
    });
  }

  test("a Redis binding becomes a reference to the connected cache", async () => {
    const site = await fixture.site("fields-redis");
    await fixture.connect(
      await fixture.database("redis", "fields-cache"),
      site,
    );
    for (const field of ["url", "host", "port", "user", "password"])
      await binding(site, field.toUpperCase(), `database.redis.${field}`);
    const result = await plan(site);
    expect(documents(result)).toEqual({
      default: {
        URL: "@resource(fields-cache).connectionString",
        HOST: "@resource(fields-cache).host",
        PORT: "@resource(fields-cache).port",
        USER: "@resource(fields-cache).username",
        PASSWORD: "@resource(fields-cache).password",
      },
    });
    expect(result.unconverted).toEqual([]);
  });

  test("each row goes to its scope's document, against that slot's database", async () => {
    const site = await fixture.site("slots");
    const environmentId = await host.addEnvironment(
      site.targetId,
      "staging",
      "staging",
    );
    const live = await fixture.database("postgres", "slots-live");
    const trial = await fixture.database("postgres", "slots-trial");
    const stage = await fixture.database("postgres", "slots-stage");
    await fixture.connect(live, site, "production");
    await fixture.connect(trial, site, "preview");
    await fixture.connect(stage, site, "environment", environmentId);
    await binding(site, "DB", "database.postgres.url", PRODUCTION);
    await binding(site, "DB", "database.postgres.url", PREVIEW);
    await binding(site, "DB", "database.postgres.url", {
      scope: "environment",
      environmentId,
    });
    const result = await plan(site);
    expect(documents(result)).toEqual({
      production: { DB: "@resource(slots-live).connectionString" },
      preview: { DB: "@resource(slots-trial).connectionString" },
      staging: { DB: "@resource(slots-stage).connectionString" },
    });
    expect(result.unconverted).toEqual([]);
  });

  test("a template made only of database values becomes a template setting", async () => {
    const site = await fixture.site("templates");
    await fixture.connect(await fixture.database("postgres", "tpl-db"), site);
    await fixture.connect(await fixture.database("redis", "tpl-cache"), site);
    await templated(
      site,
      "ADDRESS",
      "x://${database.postgres.user}@${database.postgres.host}:${database.redis.port}/end",
    );
    const result = await plan(site);
    expect(result.references.map(({ value }) => value)).toEqual([
      {
        kind: "template",
        template:
          "x://${@resource(tpl-db).username}@${@resource(tpl-db).host}:${@resource(tpl-cache).port}/end",
      },
    ]);
    expect(result.unconverted).toEqual([]);
  });

  test("rows the platform source still reads are left alone and not reported", async () => {
    const site = await fixture.site("provided");
    await binding(site, "URL", "deployment.url");
    await binding(site, "PROJECT", "project.slug");
    await binding(site, "S3", "s3.secretAccessKey");
    await binding(site, "SEARCH", "search.meilisearch.url");
    await templated(site, "WHERE", "${project.slug}/${deployment.environment}");
    expect(await plan(site)).toEqual({ references: [], unconverted: [] });
  });

  test("the four causes are reported by key, each with its own reason", async () => {
    const none = await fixture.site("none");
    await binding(none, "NO_DATABASE", "database.postgres.url");

    const tied = await fixture.site("tied");
    for (const name of ["tied-a", "tied-b"])
      await fixture.connect(await fixture.database("postgres", name), tied);
    await binding(tied, "TIED", "database.postgres.url");

    const shadowed = await fixture.site("shadowed");
    await fixture.database("redis", "shadow");
    await fixture.connect(
      await fixture.database("postgres", "shadow", OTHER_GROUP),
      shadowed,
    );
    await binding(shadowed, "SHADOWED", "database.postgres.url");

    const mixed = await fixture.site("mixed");
    await fixture.connect(
      await fixture.database("postgres", "mixed-db"),
      mixed,
    );
    await templated(
      mixed,
      "MIXED",
      "${project.slug}@${database.postgres.host}",
    );

    const reasons = [
      reasonFor("NO_DATABASE", await plan(none)),
      reasonFor("TIED", await plan(tied)),
      reasonFor("SHADOWED", await plan(shadowed)),
      reasonFor("MIXED", await plan(mixed)),
    ];
    expect(new Set(reasons).size).toBe(4);
    for (const site of [none, tied, shadowed, mixed])
      expect((await plan(site)).references).toEqual([]);
  });

  test("a row for every slot is unconverted when the slots use different databases", async () => {
    const site = await fixture.site("differs");
    const live = await fixture.database("postgres", "differs-live");
    const trial = await fixture.database("postgres", "differs-trial");
    await fixture.connect(live, site, "production");
    await fixture.connect(trial, site, "preview");
    await binding(site, "DIFFERS", "database.postgres.url");
    const result = await plan(site);
    expect(result.references).toEqual([]);
    reasonFor("DIFFERS", result);
  });

  test("a connected database without a registry row converts, since its name still reaches it", async () => {
    const site = await fixture.site("unregistered");
    const db = await fixture.database("postgres", "unregistered-db");
    await fixture.connect(db, site);
    await host.db
      .delete(rmResources)
      .where(eq(rmResources.backingId, db.resourceId));
    await binding(site, "DB", "database.postgres.host");
    const reference = await referenceSiteOf(host.db, site.targetId);
    if (reference === null) throw new Error("site not registered");
    const reached = await findReferencedResource(
      host.db,
      reference,
      "unregistered-db",
      { deploymentKind: "production", environmentId: null },
    );
    expect(reached?.id).toBe(db.resourceId);
    expect(documents(await plan(site))).toEqual({
      default: { DB: "@resource(unregistered-db).host" },
    });
  });

  test("a connected database of another group converts when its name reaches it", async () => {
    const site = await fixture.site("far");
    await fixture.connect(
      await fixture.database("postgres", "far-away", OTHER_GROUP),
      site,
    );
    await binding(site, "DB", "database.postgres.host");
    expect(documents(await plan(site))).toEqual({
      default: { DB: "@resource(far-away).host" },
    });
  });

  test("a plan carries no database password", async () => {
    const site = await fixture.site("quiet");
    const db = await fixture.database("postgres", "quiet-pg");
    await fixture.connect(db, site);
    await binding(site, "PASSWORD", "database.postgres.password");
    await binding(site, "URL", "database.postgres.url");
    expect(JSON.stringify(await plan(site))).not.toContain(db.password);
  });
});
