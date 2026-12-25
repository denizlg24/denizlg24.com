import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { deployEnvironments } from "@repo/cloud-core/db/schema";
import {
  readSlotDocuments,
  readSlotSettings,
  requireSlotDocuments,
} from "@repo/cloud-core/platform";
import {
  type SettingsSource,
  settingsSourcePreviewSchema,
} from "@repo/schemas/platform";
import { and, eq } from "drizzle-orm";

import { createDeployHost, errorOf } from "./deploy-host.test-support";
import {
  createSettingsFixture,
  plain,
  resource,
  SHA,
  settingsGithub,
  type TestSite,
  type TestSlot,
} from "./site-settings.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 * Envoy is faked too: it answers one value for every linked target.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "isolated-env";
const SOURCES: SettingsSource[] = ["legacy", "platform"];
/** In every value an isolated environment must never see. */
const LEAK = "leak-9d21";

describeDb("what an isolated environment's deployments read", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: GROUP,
    github: settingsGithub(),
    envoyEnv: { read: async () => ({ FROM_ENVOY: `${LEAK}-envoy` }) },
  });
  const fixture = createSettingsFixture(host, GROUP);

  async function isolated(site: TestSite, name: string): Promise<TestSlot> {
    const response = await host.call(
      `${host.siteId(site.name)}/environments/${name}`,
      { method: "PUT", body: {} },
    );
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
    const [row] = await host.db
      .select({ id: deployEnvironments.id })
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, site.targetId),
          eq(deployEnvironments.name, name),
        ),
      );
    if (row === undefined) throw new Error(`no environment ${name}`);
    return { kind: "environment", environmentId: row.id };
  }

  async function linkEnvoy({ targetId }: TestSite): Promise<void> {
    const response = await host.forge(`/targets/${targetId}/envoy`, {
      method: "PUT",
      body: { envoyProjectId: crypto.randomUUID(), passphrase: "open sesame" },
    });
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
  }

  beforeAll(async () => {
    await host.setUp();
  });

  afterAll(async () => {
    await host.tearDown();
  });

  describe("on a site full of production values", () => {
    let site: TestSite;
    let dev: TestSlot;
    /** Isolated too, with nothing of its own. */
    let bare: TestSlot;
    let staging: TestSlot;

    beforeAll(async () => {
      site = await fixture.site("full");
      dev = await isolated(site, "dev");
      bare = await isolated(site, "bare");
      const stagingId = await host.addEnvironment(
        site.targetId,
        "staging",
        "staging",
      );
      staging = { kind: "environment", environmentId: stagingId };
      const db = await fixture.database("postgres", "full-db");
      await fixture.connect(db, site);
      await linkEnvoy(site);
      await fixture.legacyVars(site, [
        ...(["all", "production", "preview"] as const).flatMap((scope) => [
          {
            key: `LITERAL_${scope.toUpperCase()}`,
            source: "literal" as const,
            value: `${LEAK}-${scope}`,
            scope,
          },
          {
            key: `BINDING_${scope.toUpperCase()}`,
            source: "binding" as const,
            reference: "project.slug",
            scope,
          },
        ]),
        {
          key: "DATABASE_URL",
          source: "binding",
          reference: "database.postgres.url",
          scope: "all",
        },
        {
          key: "TEMPLATE_ALL",
          source: "template",
          template: "${project.slug}@${deployment.environment}",
          scope: "all",
        },
        {
          key: "LITERAL_STAGING",
          source: "literal",
          value: `${LEAK}-staging`,
          scope: "environment",
          environmentId: stagingId,
        },
        {
          key: "LITERAL_DEV",
          source: "literal",
          value: "dev-literal",
          scope: "environment",
          environmentId: dev.environmentId,
        },
        {
          key: "BINDING_DEV",
          source: "binding",
          reference: "deployment.environment",
          scope: "environment",
          environmentId: dev.environmentId,
        },
      ]);
      await fixture.settings(site, {
        SHARED: plain(`${LEAK}-default`),
        MODE: plain(`${LEAK}-default-mode`),
        SHARED_DB: resource("full-db", "password"),
      });
      await fixture.settings(
        site,
        { MODE: plain(`${LEAK}-production`), PROD: plain(`${LEAK}-prod`) },
        "production",
      );
      await fixture.settings(
        site,
        { PREVIEW: plain(`${LEAK}-preview`) },
        "preview",
      );
      await fixture.settings(
        site,
        { STAGING: plain(`${LEAK}-staging`) },
        "staging",
      );
      await fixture.settings(
        site,
        { MODE: plain("dev"), DEV_ONLY: plain("d") },
        "dev",
      );
    });

    for (const source of SOURCES) {
      test(`a ${source} site gives it its document and the bindings scoped to it, no literal variable`, async () => {
        await fixture.forceSource(site, source);
        expect(await fixture.env(site, dev)).toEqual({
          MODE: "dev",
          DEV_ONLY: "d",
          BINDING_DEV: "dev",
        });
      });
    }

    for (const source of SOURCES) {
      test(`with nothing of its own it gets an empty environment on a ${source} site`, async () => {
        await fixture.forceSource(site, source);
        expect(await fixture.env(site, bare)).toEqual({});
      });

      test(`the answer to the agent holds no value of another slot on a ${source} site`, async () => {
        await fixture.forceSource(site, source);
        for (const slot of [dev, bare]) {
          const response = await fixture.fetchEnv(site, slot);
          expect(response.status).toBe(200);
          expect(await response.text()).not.toContain(LEAK);
        }
      });
    }

    test("an environment that is not isolated still reads what every deployment does", async () => {
      await fixture.forceSource(site, "legacy");
      expect(await fixture.env(site, staging)).toMatchObject({
        LITERAL_ALL: `${LEAK}-all`,
        LITERAL_STAGING: `${LEAK}-staging`,
        FROM_ENVOY: `${LEAK}-envoy`,
        TEMPLATE_ALL: "p-full@staging",
      });
      await fixture.forceSource(site, "platform");
      const env = await fixture.env(site, staging);
      expect(env).toMatchObject({
        SHARED: `${LEAK}-default`,
        MODE: `${LEAK}-default-mode`,
        STAGING: `${LEAK}-staging`,
        TEMPLATE_ALL: "p-full@staging",
      });
      expect(env).not.toHaveProperty("DEV_ONLY");
    });

    test("production does not read what is scoped to it", async () => {
      for (const source of SOURCES) {
        await fixture.forceSource(site, source);
        const env = await fixture.env(site);
        expect(env).not.toHaveProperty("LITERAL_DEV");
        expect(env).not.toHaveProperty("BINDING_DEV");
        expect(env).not.toHaveProperty("DEV_ONLY");
      }
    });

    describe("its settings documents", () => {
      const slot = {
        kind: "environment",
        environmentName: "dev",
        isolated: true,
      } as const;
      const own = { MODE: plain("dev"), DEV_ONLY: plain("d") };

      test("are its own alone", async () => {
        const documents = await readSlotDocuments(host.db, site.targetId, slot);
        expect(documents.settings).toEqual(own);
        expect([...documents.ownKeys].sort()).toEqual(["DEV_ONLY", "MODE"]);
        expect(
          (await requireSlotDocuments(host.db, site.targetId, slot)).settings,
        ).toEqual(own);
        expect(await readSlotSettings(host.db, site.targetId, slot)).toEqual(
          own,
        );
      });

      test("are none when it has no document, although the site has a default", async () => {
        const missing = { ...slot, environmentName: "bare" };
        expect(
          (await readSlotDocuments(host.db, site.targetId, missing)).settings,
        ).toEqual({});
        expect(
          (await requireSlotDocuments(host.db, site.targetId, missing))
            .settings,
        ).toEqual({});
      });

      test("without the flag are laid over default, as before", async () => {
        expect(
          (
            await readSlotDocuments(host.db, site.targetId, {
              kind: "environment",
              environmentName: "dev",
            })
          ).settings,
        ).toEqual({
          SHARED: plain(`${LEAK}-default`),
          SHARED_DB: resource("full-db", "password"),
          ...own,
        });
      });
    });

    for (const source of SOURCES) {
      test(`comparing settings sources to ${source} ignores it`, async () => {
        await fixture.forceSource(
          site,
          source === "legacy" ? "platform" : "legacy",
        );
        const response = await host.call(
          `${host.siteId(site.name)}/settingsSource/preview`,
          { method: "POST", body: { source } },
        );
        const text = await response.text();
        expect(`${response.status} ${text}`).toStartWith("200 ");
        const { environments } = settingsSourcePreviewSchema.parse(
          JSON.parse(text),
        );
        expect(
          environments.map(({ environment }) => environment).sort(),
        ).toEqual(["preview", "production", "staging"]);
        expect(text).not.toContain("LITERAL_DEV");
      });
    }
  });

  describe("on a platform site without a default document", () => {
    let site: TestSite;
    let dev: TestSlot;

    const deploy = (body: Record<string, unknown>) =>
      host.call(`${host.siteId(site.name)}/deploy`, { method: "POST", body });

    beforeAll(async () => {
      site = await fixture.site("no-default");
      dev = await isolated(site, "dev");
      await fixture.forceSource(site, "platform");
    });

    test("it deploys with no variables while production is refused", async () => {
      expect((await deploy({ sha: SHA, environment: "dev" })).status).toBe(200);
      expect(await fixture.env(site, dev)).toEqual({});
      expect(await errorOf(await deploy({ sha: SHA }))).toContain(
        "PLATFORM_SETTINGS_MISSING",
      );
    });

    test("requireSlotDocuments gives it nothing and refuses the others", async () => {
      const slot = { kind: "environment", environmentName: "dev" } as const;
      expect(
        (
          await requireSlotDocuments(host.db, site.targetId, {
            ...slot,
            isolated: true,
          })
        ).settings,
      ).toEqual({});
      for (const other of [
        slot,
        { ...slot, isolated: false },
        { kind: "production" } as const,
      ])
        await expect(
          requireSlotDocuments(host.db, site.targetId, other),
        ).rejects.toMatchObject({ code: "PLATFORM_SETTINGS_MISSING" });
    });
  });
});
