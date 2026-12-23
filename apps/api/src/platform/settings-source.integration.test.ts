import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  deployEnvVars,
  deployTargets,
  kvVaults,
  resources,
  rmActivity,
  rmResources,
  s3Credentials,
} from "@repo/cloud-core/db/schema";
import { lockSiteSettings, readSiteSettings } from "@repo/cloud-core/platform";
import {
  type SettingsEnvironmentComparison,
  type SettingsSource,
  type SettingValue,
  settingsSourcePreviewSchema,
  settingsSourceResultSchema,
  settingsSourceStateSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createDeployHost, errorOf } from "./deploy-host.test-support";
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
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "source";
const VAULT = "source-kv";
const VAULT_VALUE = "fake-vault-password-7e2a";
const LITERAL_VALUE = "fake-literal-password-93bd";
const OTHER_VALUE = "fake-other-password-c40f";

function empty(
  environment: string,
  kind: SettingsEnvironmentComparison["kind"],
): SettingsEnvironmentComparison {
  return {
    environment,
    kind,
    status: "compared",
    missing: [],
    extra: [],
    different: [],
    same: [],
    unresolved: [],
    provided: [],
  };
}

/** Key order is not part of the contract; environment identity is. */
function sorted(environments: SettingsEnvironmentComparison[]) {
  return environments
    .map((entry) => ({
      ...entry,
      missing: [...entry.missing].sort(),
      extra: [...entry.extra].sort(),
      different: [...entry.different].sort(),
      same: [...entry.same].sort(),
      unresolved: [...entry.unresolved].sort(),
      provided: [...entry.provided].sort(),
    }))
    .sort((a, b) => a.environment.localeCompare(b.environment));
}

describeDb("switching a site's settings source", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: GROUP,
    github: settingsGithub(),
  });
  const fixture = createSettingsFixture(host, GROUP);

  beforeAll(async () => {
    await host.setUp();
    await fixture.vaultSecret(VAULT, "token", VAULT_VALUE);
  });

  afterAll(async () => {
    await host.tearDown();
  });

  const path = (site: TestSite) => `${host.siteId(site.name)}/settingsSource`;

  async function source(site: TestSite): Promise<SettingsSource> {
    const response = await host.call(path(site));
    expect(response.status).toBe(200);
    return settingsSourceStateSchema.parse(await response.json()).source;
  }

  async function preview(site: TestSite, body: Record<string, unknown> = {}) {
    const response = await host.call(`${path(site)}/preview`, {
      method: "POST",
      body,
    });
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return settingsSourcePreviewSchema.parse(JSON.parse(text));
  }

  async function put(
    site: TestSite,
    to: SettingsSource,
    accept?: { environment: string; key: string }[],
  ): Promise<Response> {
    return await host.call(path(site), {
      method: "PUT",
      body: accept === undefined ? { source: to } : { source: to, accept },
    });
  }

  async function switched(
    site: TestSite,
    to: SettingsSource,
    accept?: { environment: string; key: string }[],
  ) {
    const response = await put(site, to, accept);
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return settingsSourceResultSchema.parse(JSON.parse(text));
  }

  async function switchesOf(site: TestSite): Promise<string[]> {
    const rows = await host.db
      .select({ action: rmActivity.action, resourceId: rmActivity.resourceId })
      .from(rmActivity)
      .orderBy(rmActivity.ts);
    return rows
      .filter(
        ({ action, resourceId }) =>
          action.startsWith("Deniz.Web/sites/settingsSource") &&
          resourceId === host.siteId(site.name),
      )
      .map(({ action }) => action);
  }

  /** Everything a preview could have written, as one comparable value. */
  async function stored() {
    const [row] = await host.db.execute<Record<string, string>>(sql`SELECT
      (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM rm_resources t) AS registry,
      (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM deploy_targets t) AS targets,
      (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM deploy_env_vars t) AS vars,
      (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM deployments t) AS deployments,
      (SELECT count(*)::text FROM ${rmActivity}) AS activity,
      (SELECT count(*)::text FROM ${rmResources}) AS resources,
      (SELECT count(*)::text FROM ${s3Credentials}) AS credentials`);
    return row;
  }

  describe("a site whose settings say the same as its legacy rows", () => {
    let site: TestSite;
    let db: TestDatabase;
    let staging: TestSlot;

    beforeAll(async () => {
      site = await fixture.site("twin");
      staging = {
        kind: "environment",
        environmentId: await host.addEnvironment(
          site.targetId,
          "staging",
          "staging",
        ),
      };
      db = await fixture.database("postgres", "twin-db");
      await fixture.connect(db, site);
      await fixture.legacyVars(site, [
        {
          key: "TOKEN",
          source: "literal",
          value: VAULT_VALUE,
          scope: "all",
        },
        {
          key: "DATABASE_URL",
          source: "binding",
          reference: "database.postgres.url",
          scope: "all",
        },
        {
          key: "URL",
          source: "binding",
          reference: "deployment.url",
          scope: "all",
        },
        {
          key: "S3_SECRET",
          source: "binding",
          reference: "s3.secretAccessKey",
          scope: "all",
        },
        {
          key: "ONLY_PRODUCTION",
          source: "literal",
          value: LITERAL_VALUE,
          scope: "production",
        },
      ]);
      await fixture.settings(site, {
        TOKEN: secret(VAULT, "token"),
        DATABASE_URL: resource("twin-db", "connectionString"),
      });
      await fixture.settings(
        site,
        { ONLY_PRODUCTION: plain(LITERAL_VALUE) },
        "production",
      );
    });

    const everySlot = {
      same: ["DATABASE_URL", "S3_SECRET", "TOKEN", "URL"],
      provided: ["S3_SECRET", "URL"],
    };
    const comparison = () => [
      { ...empty("preview", "preview"), ...everySlot },
      {
        ...empty("production", "production"),
        ...everySlot,
        same: ["DATABASE_URL", "ONLY_PRODUCTION", "S3_SECRET", "TOKEN", "URL"],
      },
      { ...empty("staging", "environment"), ...everySlot },
    ];

    test("starts on legacy", async () => {
      expect(await source(site)).toBe("legacy");
    });

    test("previews ready, every slot covered and every key the same", async () => {
      const result = await preview(site);
      expect(result.source).toBe("legacy");
      expect(result.target).toBe("platform");
      expect(result.ready).toBe(true);
      expect(sorted(result.environments)).toEqual(comparison());
    });

    test("a preview writes nothing and issues no storage credential", async () => {
      const before = await stored();
      const calls = host.agentCalls.length;
      await preview(site, { source: "platform" });
      await preview(site, { source: "legacy" });
      expect(await stored()).toEqual(before);
      expect(host.agentCalls.slice(calls)).toEqual([]);
      expect(await source(site)).toBe("legacy");
    });

    test("switches with nothing to accept, deletes nothing and is recorded", async () => {
      const varsBefore = await host.db.select().from(deployEnvVars);
      const result = await switched(site, "platform");
      expect(result.changed).toBe(true);
      expect(result.target).toBe("platform");
      expect(sorted(result.environments)).toEqual(comparison());
      expect(await source(site)).toBe("platform");
      expect(await host.db.select().from(deployEnvVars)).toEqual(varsBefore);
      expect(await switchesOf(site)).toEqual([
        "Deniz.Web/sites/settingsSource:platform",
      ]);
      expect(await fixture.env(site, staging)).toMatchObject({
        TOKEN: VAULT_VALUE,
      });
    });

    test("switching to the current source changes and records nothing", async () => {
      const before = await stored();
      const result = await switched(site, "platform");
      expect(result.changed).toBe(false);
      expect(await stored()).toEqual(before);
      expect(await source(site)).toBe("platform");
    });

    test("switches back", async () => {
      const result = await switched(site, "legacy");
      expect(result.changed).toBe(true);
      expect(await source(site)).toBe("legacy");
      expect(await switchesOf(site)).toEqual([
        "Deniz.Web/sites/settingsSource:platform",
        "Deniz.Web/sites/settingsSource:legacy",
      ]);
    });
  });

  describe("a site whose sources differ", () => {
    let site: TestSite;

    beforeAll(async () => {
      site = await fixture.site("differs");
      await fixture.legacyVars(site, [
        {
          key: "CHANGED",
          source: "literal",
          value: LITERAL_VALUE,
          scope: "all",
        },
        { key: "GONE", source: "literal", value: LITERAL_VALUE, scope: "all" },
        { key: "SAME", source: "literal", value: LITERAL_VALUE, scope: "all" },
        {
          key: "PRODUCTION_GONE",
          source: "literal",
          value: LITERAL_VALUE,
          scope: "production",
        },
      ]);
      await fixture.settings(site, {
        CHANGED: plain(OTHER_VALUE),
        SAME: plain(LITERAL_VALUE),
      });
      await fixture.settings(site, { NEW: plain(OTHER_VALUE) }, "preview");
    });

    const PRODUCTION = ["CHANGED", "GONE", "PRODUCTION_GONE"].map((key) => ({
      environment: "production",
      key,
    }));
    const PREVIEW = ["CHANGED", "GONE", "NEW"].map((key) => ({
      environment: "preview",
      key,
    }));

    test("the preview sorts the keys by how they differ, per slot", async () => {
      const result = await preview(site);
      expect(result.ready).toBe(false);
      expect(sorted(result.environments)).toEqual([
        {
          ...empty("preview", "preview"),
          missing: ["GONE"],
          extra: ["NEW"],
          different: ["CHANGED"],
          same: ["SAME"],
        },
        {
          ...empty("production", "production"),
          missing: ["GONE", "PRODUCTION_GONE"],
          different: ["CHANGED"],
          same: ["SAME"],
        },
      ]);
    });

    test("missing stays legacy only and extra platform only when previewing legacy", async () => {
      await fixture.forceSource(site, "platform");
      const result = await preview(site, { source: "legacy" });
      await fixture.forceSource(site, "legacy");
      expect(result.source).toBe("platform");
      expect(result.target).toBe("legacy");
      const slot = result.environments.find(
        ({ environment }) => environment === "preview",
      );
      expect(slot?.missing).toEqual(["GONE"]);
      expect(slot?.extra).toEqual(["NEW"]);
    });

    const everything = [...PRODUCTION, ...PREVIEW];
    const refusals: [string, typeof everything | undefined][] = [
      ["nothing accepted", undefined],
      ["one slot's differences left out", PRODUCTION],
      ...everything.map((left): [string, typeof everything] => [
        `${left.environment}:${left.key} left out`,
        everything.filter((entry) => entry !== left),
      ]),
      [
        "a key accepted for the wrong environment",
        everything.map((entry) =>
          entry.key === "NEW"
            ? { environment: "production", key: "NEW" }
            : entry,
        ),
      ],
    ];
    for (const [label, accept] of refusals) {
      test(`${label} is 409 SETTINGS_SOURCE_DIFFERS and switches nothing`, async () => {
        const before = await stored();
        const response = await put(site, "platform", accept);
        const text = await response.clone().text();
        expect(await errorOf(response)).toBe("409 SETTINGS_SOURCE_DIFFERS");
        expect(text).not.toContain(LITERAL_VALUE);
        expect(text).not.toContain(OTHER_VALUE);
        expect(await stored()).toEqual(before);
      });
    }

    test("every difference accepted switches, and switching back restores the original environment", async () => {
      const original = await fixture.env(site);
      expect(original).toEqual({
        CHANGED: LITERAL_VALUE,
        GONE: LITERAL_VALUE,
        SAME: LITERAL_VALUE,
        PRODUCTION_GONE: LITERAL_VALUE,
      });
      expect((await switched(site, "platform", everything)).changed).toBe(true);
      expect(await fixture.env(site)).toEqual({
        CHANGED: OTHER_VALUE,
        SAME: LITERAL_VALUE,
      });
      expect(await errorOf(await put(site, "legacy"))).toBe(
        "409 SETTINGS_SOURCE_DIFFERS",
      );
      expect((await switched(site, "legacy", everything)).changed).toBe(true);
      expect(await fixture.env(site)).toEqual(original);
    });

    test("no answer or activity entry carries a value, length or hash", async () => {
      const text = [
        JSON.stringify(await preview(site)),
        await (await put(site, "platform")).text(),
        JSON.stringify(await switched(site, "platform", everything)),
        JSON.stringify(await switched(site, "legacy", everything)),
        await (await host.call(`${host.siteId(site.name)}/activity`)).text(),
      ].join("\n");
      expect(text).toContain("settingsSource:legacy");
      for (const value of [LITERAL_VALUE, OTHER_VALUE]) {
        expect(text).not.toContain(value);
        for (const algorithm of ["sha256", "sha1", "md5"] as const) {
          const digest = new Bun.CryptoHasher(algorithm).update(value);
          expect(text).not.toContain(digest.digest("hex"));
        }
      }
      expect(text).not.toMatch(/"(length|size|bytes|hash|digest|sha256)"/i);
    });
  });

  test("an empty legacy value is a value: without a setting its key is missing", async () => {
    const site = await fixture.site("blank");
    await fixture.legacyVars(site, [
      { key: "BLANK", source: "literal", value: "", scope: "all" },
    ]);
    await fixture.settings(site, {});
    for (const slot of (await preview(site)).environments)
      expect(slot).toMatchObject({ status: "compared", missing: ["BLANK"] });
  });

  describe("a side that does not resolve", () => {
    test("a broken platform side is reported by key and blocks the switch to platform", async () => {
      const site = await fixture.site("broken-platform");
      await fixture.legacyVars(site, [
        { key: "A", source: "literal", value: LITERAL_VALUE, scope: "all" },
      ]);
      await fixture.settings(site, {
        A: plain(LITERAL_VALUE),
        LOST: resource("no-such-db", "host"),
      });
      const result = await preview(site);
      expect(result.ready).toBe(false);
      expect(result.environments).toHaveLength(2);
      for (const slot of result.environments) {
        expect(slot.status).toBe("platform-failed");
        expect(slot.unresolved).toEqual(["LOST"]);
      }
      expect(
        await errorOf(
          await put(site, "platform", [
            { environment: "production", key: "LOST" },
            { environment: "preview", key: "LOST" },
          ]),
        ),
      ).toBe("409 SETTINGS_SOURCE_UNRESOLVABLE");
      expect(await source(site)).toBe("legacy");
    });

    test("a broken platform side does not stop the way back to legacy", async () => {
      const site = await fixture.site("rescue");
      await fixture.legacyVars(site, [
        { key: "A", source: "literal", value: LITERAL_VALUE, scope: "all" },
      ]);
      await fixture.settings(site, { LOST: resource("no-such-db", "host") });
      await fixture.forceSource(site, "platform");
      expect((await switched(site, "legacy")).changed).toBe(true);
      expect(await source(site)).toBe("legacy");
      expect(await fixture.env(site)).toEqual({ A: LITERAL_VALUE });
    });

    async function brokenLegacy(name: string): Promise<TestSite> {
      const site = await fixture.site(name);
      const db = await fixture.database("redis", `${name}-db`);
      await fixture.connect(db, site);
      await fixture.legacyVars(site, [
        {
          key: "REDIS_URL",
          source: "binding",
          reference: "database.redis.url",
          scope: "all",
        },
      ]);
      await fixture.settings(site, { A: plain("fine") });
      await host.db.execute(
        sql`DELETE FROM resource_connections WHERE resource_id = ${db.resourceId}`,
      );
      return site;
    }

    test("a broken legacy side is reported by key and blocks the switch to platform", async () => {
      const site = await brokenLegacy("broken-legacy");
      const result = await preview(site);
      expect(result.ready).toBe(false);
      for (const slot of result.environments) {
        expect(slot.status).toBe("legacy-failed");
        expect(slot.unresolved).toEqual(["REDIS_URL"]);
      }
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
      expect(await source(site)).toBe("legacy");
    });

    test("a broken legacy side blocks the switch to legacy", async () => {
      const site = await brokenLegacy("no-way-back");
      await fixture.forceSource(site, "platform");
      expect(await errorOf(await put(site, "legacy"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
      expect(await source(site)).toBe("platform");
    });

    test("one slot out of a production-only database's scope fails alone", async () => {
      const site = await fixture.site("partial");
      const db = await fixture.database("postgres", "partial-db");
      await fixture.connect(db, site, "production");
      await fixture.settings(site, { DB: resource("partial-db", "host") });
      const result = await preview(site);
      expect(result.ready).toBe(false);
      const [previewSlot, production] = sorted(result.environments);
      expect(previewSlot?.status).toBe("platform-failed");
      expect(previewSlot?.unresolved).toEqual(["DB"]);
      expect(production?.status).toBe("compared");
      expect(production?.extra).toEqual(["DB"]);
    });

    test("an in-group database read from default blocks every slot but production", async () => {
      const site = await fixture.site("own-default");
      await host.addEnvironment(site.targetId, "staging", "staging");
      await fixture.database("postgres", "own-default-db");
      await fixture.settings(site, { DB: resource("own-default-db", "host") });
      const result = await preview(site);
      expect(result.ready).toBe(false);
      expect(
        sorted(result.environments).map(
          ({ environment, status, unresolved }) => ({
            environment,
            status,
            unresolved,
          }),
        ),
      ).toEqual([
        {
          environment: "preview",
          status: "platform-failed",
          unresolved: ["DB"],
        },
        { environment: "production", status: "compared", unresolved: [] },
        {
          environment: "staging",
          status: "platform-failed",
          unresolved: ["DB"],
        },
      ]);
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
      expect(await source(site)).toBe("legacy");
    });

    test("an in-group database each slot's own document names blocks none", async () => {
      const site = await fixture.site("own-slots");
      await host.addEnvironment(site.targetId, "staging", "staging");
      await fixture.database("postgres", "own-slots-db");
      const values = { DB: resource("own-slots-db", "host") };
      for (const document of ["default", "preview", "staging"])
        await fixture.settings(site, values, document);
      const result = await preview(site);
      for (const slot of result.environments)
        expect(slot).toMatchObject({ status: "compared", extra: ["DB"] });
      expect(result.environments).toHaveLength(3);
    });
  });

  describe("a site without a default document", () => {
    test("previews and switches, with only a production document", async () => {
      const site = await fixture.site("no-default");
      await fixture.legacyVars(site, [
        { key: "A", source: "literal", value: LITERAL_VALUE, scope: "all" },
      ]);
      await fixture.settings(site, { A: plain(LITERAL_VALUE) }, "production");
      const result = await preview(site);
      expect(sorted(result.environments)).toEqual([
        { ...empty("preview", "preview"), missing: ["A"] },
        { ...empty("production", "production"), same: ["A"] },
      ]);
      const accept = [{ environment: "preview", key: "A" }];
      expect((await switched(site, "platform", accept)).changed).toBe(true);
      expect(await source(site)).toBe("platform");
      expect((await switched(site, "legacy", accept)).changed).toBe(true);
      expect(await fixture.env(site)).toEqual({ A: LITERAL_VALUE });
    });

    test("deleting default while a switch to platform commits keeps the document", async () => {
      const site = await fixture.site("delete-race");
      await fixture.settings(site, { A: plain("kept") });
      const sent: Promise<Response>[] = [];
      await host.db.transaction(async (tx) => {
        await lockSiteSettings(tx, site.targetId);
        await tx
          .update(deployTargets)
          .set({ settingsSource: "platform" })
          .where(eq(deployTargets.id, site.targetId));
        const [holder] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        if (holder === undefined) throw new Error("no backend");
        let settled = false;
        sent.push(
          host
            .call(fixture.documentId(site), { method: "DELETE" })
            .finally(() => {
              settled = true;
            }),
        );
        const deadline = Date.now() + 5_000;
        while (!settled && Date.now() < deadline) {
          const [blocked] = await host.db.execute<{ count: number }>(
            sql`SELECT count(*)::int AS count FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          if ((blocked?.count ?? 0) > 0) break;
          await Bun.sleep(10);
        }
      });
      const [response] = await Promise.all(sent);
      if (response === undefined) throw new Error("no request was sent");
      expect(await errorOf(response)).toBe("409 SETTINGS_IN_USE");
      expect(await readSiteSettings(host.db, site.targetId)).toEqual({
        A: plain("kept"),
      });
      expect(await fixture.env(site)).toEqual({ A: "kept" });
    });
  });

  describe("a production-only database and preview deploys off", () => {
    async function previewDeploys(
      { targetId }: TestSite,
      on: boolean,
    ): Promise<void> {
      await host.db
        .update(deployTargets)
        .set({ previewDeploys: on })
        .where(eq(deployTargets.id, targetId));
    }

    /** Both sources read a database only production is connected to. */
    async function productionOnly(name: string): Promise<TestSite> {
      const site = await fixture.site(name);
      const db = await fixture.database("postgres", `${name}-db`);
      await fixture.connect(db, site, "production");
      await fixture.legacyVars(site, [
        {
          key: "DATABASE_URL",
          source: "binding",
          reference: "database.postgres.url",
          scope: "all",
        },
      ]);
      await fixture.settings(site, {
        DATABASE_URL: resource(`${name}-db`, "connectionString"),
      });
      return site;
    }

    const flagged = (environments: SettingsEnvironmentComparison[]) =>
      environments
        .filter((entry) => "inUse" in entry)
        .map(({ environment, inUse }) => ({ environment, inUse }));

    test("the preview is listed as not in use, and the site switches there and back", async () => {
      const site = await productionOnly("unused-preview");
      await previewDeploys(site, false);
      for (const target of ["platform", "legacy"] as const) {
        const seen = await preview(site, { source: target });
        expect(seen.ready).toBe(true);
        expect(flagged(seen.environments)).toEqual([
          { environment: "preview", inUse: false },
        ]);
        const [previewSlot, production] = sorted(seen.environments);
        expect(previewSlot?.status).toEndWith("-failed");
        expect(previewSlot?.unresolved).toEqual(["DATABASE_URL"]);
        expect(production).toEqual({
          ...empty("production", "production"),
          same: ["DATABASE_URL"],
        });
        const result = await switched(site, target);
        expect(result.changed).toBe(true);
        expect(flagged(result.environments)).toEqual([
          { environment: "preview", inUse: false },
        ]);
        expect(await source(site)).toBe(target);
      }
    });

    test("with preview deploys on the same site is refused", async () => {
      const site = await productionOnly("used-preview");
      await previewDeploys(site, true);
      const seen = await preview(site);
      expect(seen.ready).toBe(false);
      expect(flagged(seen.environments)).toEqual([]);
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
      expect(await source(site)).toBe("legacy");
    });

    describe("on platform, with a setting only the preview reads", () => {
      const HOUR = 3_600_000;
      const KEYLESS = "keyless-kv";

      const vaultPath = (vault: string) =>
        `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/${vault}`;
      const secretPath = (name: string) =>
        `${vaultPath(VAULT)}/secrets/${name}`;
      const inAnHour = (sign: 1 | -1) =>
        new Date(Date.now() + sign * HOUR).toISOString();

      beforeAll(async () => {
        const secrets: [string, Record<string, unknown>][] = [
          ["disabled", {}],
          ["expired", { expiresAt: inAnHour(-1) }],
          ["not-yet", { notBefore: inAnHour(1) }],
          ["no-version", { enabled: false }],
        ];
        for (const [name, options] of secrets)
          await host.write(secretPath(name), {
            method: "PUT",
            body: { value: VAULT_VALUE, ...options },
          });
        await host.write(secretPath("disabled"), {
          method: "PATCH",
          body: { enabled: false },
        });

        await fixture.vaultSecret(KEYLESS, "token", VAULT_VALUE);
        await host.db
          .update(kvVaults)
          .set({ wrappingKeyId: "root-9" })
          .where(eq(kvVaults.name, KEYLESS));
      });

      /**
       * On platform, previews off: production is the same on both sides, and
       * legacy cannot resolve the preview. `values` is the preview's document.
       */
      async function onPlatform(
        name: string,
        values: (site: TestSite) => Promise<Record<string, SettingValue>>,
      ): Promise<TestSite> {
        const site = await productionOnly(name);
        await previewDeploys(site, false);
        await fixture.settings(
          site,
          { DATABASE_URL: plain("unused"), ...(await values(site)) },
          "preview",
        );
        await fixture.forceSource(site, "platform");
        return site;
      }

      /** A Redis cache a preview reaches but whose password cannot be read. */
      async function sealedCache(site: TestSite): Promise<SettingValue> {
        const cache = await fixture.database("redis", `${site.name}-cache`);
        await fixture.connect(cache, site);
        await host.db
          .update(resources)
          .set({ authTag: Buffer.alloc(16).toString("base64") })
          .where(eq(resources.id, cache.resourceId));
        return resource(cache.name, "password");
      }

      const unusable: [string, (site: TestSite) => Promise<SettingValue>][] = [
        ["a missing resource", async () => resource("no-such-db", "host")],
        [
          "a resource out of reach",
          async (site) => resource(`${site.name}-db`, "host"),
        ],
        [
          "a resource without the property",
          async (site) => {
            const cache = await fixture.database("redis", `${site.name}-cache`);
            await fixture.connect(cache, site);
            return resource(cache.name, "database");
          },
        ],
        [
          "a template of a missing resource",
          async () => template("x://${@resource(no-such-db).host}"),
        ],
        ["a missing vault", async () => secret("no-such-kv", "token")],
        ["a missing secret", async () => secret(VAULT, "no-such-secret")],
        ["a disabled secret", async () => secret(VAULT, "disabled")],
        ["an expired secret", async () => secret(VAULT, "expired")],
        ["a secret not yet valid", async () => secret(VAULT, "not-yet")],
        [
          "a secret with no enabled version",
          async () => secret(VAULT, "no-version"),
        ],
      ];
      for (const [index, [label, value]] of unusable.entries()) {
        test(`${label} leaves the preview not in use`, async () => {
          const site = await onPlatform(`unusable-${index}`, async (made) => ({
            KEY: await value(made),
          }));
          const seen = await preview(site, { source: "legacy" });
          expect(flagged(seen.environments)).toEqual([
            { environment: "preview", inUse: false },
          ]);
          expect(seen.ready).toBe(true);
          expect((await switched(site, "legacy")).changed).toBe(true);
          expect(await source(site)).toBe("legacy");
        });
      }

      const faulty: [
        string,
        (site: TestSite) => Promise<Record<string, SettingValue>>,
      ][] = [
        [
          "a vault whose KMS key is gone",
          async () => ({ KEY: secret(KEYLESS, "token") }),
        ],
        [
          "a resource whose credential cannot be decrypted",
          async (site) => ({ KEY: await sealedCache(site) }),
        ],
        [
          "a missing setting beside a vault fault",
          async () => ({
            A_LOST: resource("no-such-db", "host"),
            KEY: secret(KEYLESS, "token"),
            Z_LOST: secret(VAULT, "no-such-secret"),
          }),
        ],
      ];
      for (const [index, [label, values]] of faulty.entries()) {
        test(`${label} blocks the switch`, async () => {
          const site = await onPlatform(`faulty-${index}`, values);
          const seen = await preview(site, { source: "legacy" });
          expect(flagged(seen.environments)).toEqual([]);
          expect(seen.ready).toBe(false);
          expect(await errorOf(await put(site, "legacy"))).toBe(
            "409 SETTINGS_SOURCE_UNRESOLVABLE",
          );
          expect(await source(site)).toBe("platform");
        });
      }
    });

    test("a custom environment outside the connection still blocks", async () => {
      const site = await productionOnly("unused-staging");
      await host.addEnvironment(site.targetId, "staging", "staging");
      await previewDeploys(site, false);
      const seen = await preview(site);
      expect(seen.ready).toBe(false);
      expect(flagged(seen.environments)).toEqual([
        { environment: "preview", inUse: false },
      ]);
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
      expect(await source(site)).toBe("legacy");
    });

    test("a preview legacy resolves and platform does not is refused", async () => {
      const site = await fixture.site("lost-preview");
      await previewDeploys(site, false);
      await fixture.legacyVars(site, [
        { key: "A", source: "literal", value: LITERAL_VALUE, scope: "all" },
      ]);
      await fixture.settings(site, { A: plain(LITERAL_VALUE) });
      await fixture.settings(
        site,
        { A: resource("no-such-db", "host") },
        "preview",
      );
      const seen = await preview(site);
      expect(seen.ready).toBe(false);
      expect(flagged(seen.environments)).toEqual([]);
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_UNRESOLVABLE",
      );
    });

    test("a preview both resolve differently needs accepting", async () => {
      const site = await fixture.site("differing-preview");
      await previewDeploys(site, false);
      await fixture.legacyVars(site, [
        { key: "A", source: "literal", value: LITERAL_VALUE, scope: "all" },
      ]);
      await fixture.settings(site, { A: plain(LITERAL_VALUE) });
      await fixture.settings(site, { A: plain(OTHER_VALUE) }, "preview");
      expect(flagged((await preview(site)).environments)).toEqual([]);
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 SETTINGS_SOURCE_DIFFERS",
      );
      const accept = [{ environment: "preview", key: "A" }];
      expect((await switched(site, "platform", accept)).changed).toBe(true);
    });
  });

  describe("requests", () => {
    let site: TestSite;

    beforeAll(async () => {
      site = await fixture.site("requests");
    });

    test("without a deploy agent the source can be read, preview and set answer 503", async () => {
      const read = await host.call(path(site), {}, host.agentless);
      expect(read.status).toBe(200);
      for (const [target, method, body] of [
        [`${path(site)}/preview`, "POST", {}],
        [path(site), "PUT", { source: "platform" }],
      ] as const) {
        const response = await host.call(
          target,
          { method, body },
          host.agentless,
        );
        expect(response.status).toBe(503);
      }
      expect(await source(site)).toBe("legacy");
    });

    test("a ReadOnly lock on the site refuses a switch and not a preview", async () => {
      const lock = `${host.siteId(site.name)}/locks/ReadOnly`;
      await host.write(lock, { method: "PUT", body: {} });
      expect(await errorOf(await put(site, "platform"))).toBe(
        "409 RESOURCE_LOCKED",
      );
      expect((await preview(site)).ready).toBe(true);
      expect(await source(site)).toBe("legacy");
      await host.write(lock, { method: "DELETE" });
      expect((await switched(site, "platform")).changed).toBe(true);
    });

    test("an unknown source, a missing source and an unknown field are 400", async () => {
      for (const body of [
        { source: "envoy" },
        {},
        { source: "platform", force: true },
        { source: "platform", accept: [{ environment: "production" }] },
      ]) {
        const response = await host.call(path(site), { method: "PUT", body });
        expect(response.status).toBe(400);
      }
      const response = await host.call(`${path(site)}/preview`, {
        method: "POST",
        body: { source: "envoy" },
      });
      expect(response.status).toBe(400);
    });

    test("an unknown site is 404", async () => {
      const missing = `${host.siteId("nobody")}/settingsSource`;
      expect((await host.call(missing)).status).toBe(404);
      for (const [target, method, body] of [
        [`${missing}/preview`, "POST", {}],
        [missing, "PUT", { source: "platform" }],
      ] as const)
        expect((await host.call(target, { method, body })).status).toBe(404);
    });
  });
});
