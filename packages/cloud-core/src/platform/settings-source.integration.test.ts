import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  type ParsedResourceId,
  parseResourceId,
  type SettingValue,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createDb } from "../db";
import {
  deployEnvironments,
  deployEnvVars,
  deployTargets,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  projects,
  resourceConnections,
  resources,
  rmActivity,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "../db/schema";
import { BindingUnresolvableError } from "../deploy/env";
import { updateDeployTarget } from "../deploy/targets";
import {
  CloudCoreError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../errors";
import {
  assertSlotReferences,
  createProviderRegistry,
  createRootKeyRing,
  createWebProvider,
  KmsError,
  lockSiteSettings,
  type PlatformProvider,
  PlatformSettingError,
  previewSettingsSource,
  putVault,
  type ResourceReader,
  readSiteSettings,
  readSlotDocuments,
  requireSlotDocuments,
  resolvePlatformDeploymentEnv,
  type SecretReader,
  type SettingsSlot,
  type SettingsSourceContext,
  setSecret,
  switchSettingsSource,
  type VaultContext,
  writeResource,
  writeSiteSettings,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the registry, vault, project and deploy tables are truncated before every
 * test. What each source renders is faked through `slotResolvers`, which is
 * also where a test changes something while a comparison is running.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const GROUP = "race";
const OWNER = "5e770000-0000-4000-8000-0000000000ff";
const PROJECT = "5e770000-0000-4000-8000-000000000001";
const SETTINGS: Record<string, SettingValue> = {
  MODE: { kind: "plain", value: "one" },
  TOKEN: { kind: "vault", vault: "race-kv", secret: "token" },
};

const ENVOY_PROJECT = "5e770000-0000-4000-8000-0000000000e1";
const OTHER_ENVOY_PROJECT = "5e770000-0000-4000-8000-0000000000e2";
const SETTINGS_TYPE = "Deniz.Web/sites/settings";

type Env = Record<string, string>;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CloudCoreError) return `${error.status} ${error.code}`;
    throw error;
  }
  throw new Error("expected a CloudCoreError");
}

function siteId(name: string): ParsedResourceId {
  const id = parseResourceId(
    `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/${name}`,
  );
  if (id === null) throw new Error(`bad site name ${name}`);
  return id;
}

describeDb("settings source switch", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  const vaults: VaultContext = {
    db,
    kms: createRootKeyRing(new Map([["root-1", randomBytes(32)]])),
  };

  let groupId = "";
  let site = "";
  let neighbour = "";
  let staging = "";
  let database = "";

  async function addSite(name: string): Promise<string> {
    const [target] = await db
      .insert(deployTargets)
      .values({
        projectId: PROJECT,
        name,
        repoOwner: "denizlg24",
        repoName: name,
      })
      .returning({ id: deployTargets.id });
    if (target === undefined) throw new Error("no target");
    await db.insert(rmResources).values({
      groupId,
      type: "Deniz.Web/sites",
      name,
      properties: {},
      provisioningState: "Succeeded",
      backingType: "deploy_target",
      backingId: target.id,
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    return target.id;
  }

  async function addDatabase(name: string): Promise<string> {
    const [row] = await db
      .insert(resources)
      .values({
        kind: "postgres",
        name,
        dbName: name,
        username: name,
        encryptedPassword: "sealed",
        iv: "iv",
        authTag: "tag",
      })
      .returning({ id: resources.id });
    if (row === undefined) throw new Error("no resource");
    return row.id;
  }

  beforeEach(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployEnvVars}, ${deployEnvironments}, ${deployTargets}, ${resourceConnections}, ${resources}, ${projects}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      email: "owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "owner",
    });
    await db
      .insert(projects)
      .values({ id: PROJECT, name: "race", slug: "race", ownerId: OWNER });
    const [group] = await db
      .insert(rmResourceGroups)
      .values({ name: GROUP, createdBy: "portal", lastModifiedBy: "portal" })
      .returning({ id: rmResourceGroups.id });
    if (group === undefined) throw new Error("no group");
    groupId = group.id;
    site = await addSite("web");
    neighbour = await addSite("docs");
    const [environment] = await db
      .insert(deployEnvironments)
      .values({ targetId: site, name: "staging", hostname: "staging.test" })
      .returning({ id: deployEnvironments.id });
    if (environment === undefined) throw new Error("no environment");
    staging = environment.id;
    database = await addDatabase("race_db");
    await db.insert(resourceConnections).values({
      resourceId: database,
      projectId: PROJECT,
      scopes: "production",
    });
    await db.insert(deployEnvVars).values({
      targetId: site,
      key: "PROJECT",
      source: "binding",
      reference: "project.slug",
    });
    await putVault(vaults, GROUP, "race-kv", {});
    await setSecret(vaults, GROUP, "race-kv", "token", { value: "first" });
    await writeSiteSettings(db, site, SETTINGS);
    await writeSiteSettings(db, neighbour, SETTINGS);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  async function addProject(slug: string): Promise<string> {
    const [row] = await db
      .insert(projects)
      .values({ name: slug, slug, ownerId: OWNER })
      .returning({ id: projects.id });
    if (row === undefined) throw new Error("no project");
    return row.id;
  }

  const envoyLink = (passphrase: string, project = ENVOY_PROJECT) => ({
    envoyProjectId: project,
    envoyPassphrase: `sealed-${passphrase}`,
    envoyPassphraseIv: "iv",
    envoyPassphraseAuthTag: "tag",
  });

  async function targetRow() {
    const [row] = await db
      .select()
      .from(deployTargets)
      .where(eq(deployTargets.id, site));
    if (row === undefined) throw new Error("no target");
    return row;
  }

  /**
   * Renders the same environment on both sides, unless `platform` says
   * otherwise, and runs `during` once every slot has been rendered.
   */
  async function context(
    options: {
      platform?: (slot: SettingsSlot) => Env;
      during?: () => Promise<unknown>;
    } = {},
  ): Promise<SettingsSourceContext> {
    const legacy: Env = { MODE: "one", TOKEN: "first" };
    let left = 6;
    const rendered = async (env: Env): Promise<Env> => {
      left -= 1;
      if (left === 0) await options.during?.();
      return env;
    };
    return {
      db,
      id: siteId("web"),
      target: await targetRow(),
      slotResolvers: (slot) => ({
        legacy: () => rendered(legacy),
        platform: () => rendered(options.platform?.(slot) ?? legacy),
      }),
    };
  }

  const toPlatform = {
    source: "platform",
    accept: [],
    caller: "cli",
  } as const;

  async function activity() {
    return (await db.select().from(rmActivity)).filter(({ action }) =>
      action.startsWith("Deniz.Web/sites/settingsSource"),
    );
  }

  test("compares production, preview and each environment, naming its kind", async () => {
    const preview = await previewSettingsSource(await context(), "platform");
    expect(
      preview.environments
        .map(({ environment, kind }) => `${environment}:${kind}`)
        .sort(),
    ).toEqual([
      "preview:preview",
      "production:production",
      "staging:environment",
    ]);
    expect(preview.ready).toBe(true);
  });

  test("records the switch once, with the caller and the site", async () => {
    const result = await switchSettingsSource(await context(), toPlatform);
    expect(result.changed).toBe(true);
    expect((await targetRow()).settingsSource).toBe("platform");
    expect(await activity()).toMatchObject([
      {
        action: "Deniz.Web/sites/settingsSource:platform",
        caller: "cli",
        resourceId: `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/web`,
      },
    ]);
  });

  test("an environment's difference needs accepting for that environment", async () => {
    const differs = () =>
      context({
        platform: ({ label }) => ({
          MODE: label === "staging" ? "two" : "one",
          TOKEN: "first",
        }),
      });
    expect(
      await codeOf(
        switchSettingsSource(await differs(), {
          ...toPlatform,
          accept: [
            { environment: "production", key: "MODE" },
            { environment: "preview", key: "MODE" },
          ],
        }),
      ),
    ).toBe("409 SETTINGS_SOURCE_DIFFERS");
    const result = await switchSettingsSource(await differs(), {
      ...toPlatform,
      accept: [{ environment: "staging", key: "MODE" }],
    });
    expect(result.changed).toBe(true);
  });

  const changes: [string, () => Promise<unknown>][] = [
    [
      "a setting's value",
      () =>
        writeSiteSettings(db, site, {
          ...SETTINGS,
          MODE: { kind: "plain", value: "two" },
        }),
    ],
    [
      "a new slot document",
      () =>
        writeSiteSettings(
          db,
          site,
          { MODE: { kind: "plain", value: "two" } },
          "cli",
          "production",
        ),
    ],
    [
      "a new legacy row",
      () =>
        db.insert(deployEnvVars).values({
          targetId: site,
          key: "SHA",
          source: "binding",
          reference: "deployment.sha",
        }),
    ],
    [
      "an edited legacy row",
      () =>
        db
          .update(deployEnvVars)
          .set({ reference: "project.name" })
          .where(eq(deployEnvVars.targetId, site)),
    ],
    [
      "a removed legacy row",
      () => db.delete(deployEnvVars).where(eq(deployEnvVars.targetId, site)),
    ],
    [
      "a new environment",
      () =>
        db
          .insert(deployEnvironments)
          .values({ targetId: site, name: "qa", hostname: "qa.test" }),
    ],
    [
      "a removed environment",
      () =>
        db.delete(deployEnvironments).where(eq(deployEnvironments.id, staging)),
    ],
    [
      "a new connection",
      async () =>
        db.insert(resourceConnections).values({
          resourceId: await addDatabase("second_db"),
          projectId: PROJECT,
        }),
    ],
    [
      "a rescoped connection",
      () =>
        db
          .update(resourceConnections)
          .set({ scopes: "both" })
          .where(eq(resourceConnections.resourceId, database)),
    ],
    [
      "a removed connection",
      () =>
        db
          .delete(resourceConnections)
          .where(eq(resourceConnections.resourceId, database)),
    ],
    [
      "an Envoy link",
      () =>
        db
          .update(deployTargets)
          .set(envoyLink("first"))
          .where(eq(deployTargets.id, site)),
    ],
    [
      "a move to another project",
      async () =>
        db
          .update(deployTargets)
          .set({ projectId: await addProject("elsewhere") })
          .where(eq(deployTargets.id, site)),
    ],
    [
      "preview deploys turned off",
      () =>
        db
          .update(deployTargets)
          .set({ previewDeploys: false })
          .where(eq(deployTargets.id, site)),
    ],
    [
      "a new version of a referenced secret",
      () => setSecret(vaults, GROUP, "race-kv", "token", { value: "second" }),
    ],
  ];

  for (const [label, during] of changes) {
    test(`${label} during the comparison is 409 SETTINGS_SOURCE_CHANGED`, async () => {
      let ran = false;
      const racing = await context({
        during: async () => {
          await during();
          ran = true;
        },
      });
      expect(await codeOf(switchSettingsSource(racing, toPlatform))).toBe(
        "409 SETTINGS_SOURCE_CHANGED",
      );
      expect(ran).toBe(true);
      expect((await targetRow()).settingsSource).toBe("legacy");
      expect(await activity()).toEqual([]);
      const retried = await switchSettingsSource(await context(), toPlatform);
      expect(retried.changed).toBe(true);
    });
  }

  describe("the preview slot with preview deploys off", () => {
    type Outcome = Env | Error;
    type Side = "legacy" | "platform";
    const SAME: Env = { MODE: "one" };
    const OTHER: Env = { MODE: "two" };
    const unbound = () =>
      new BindingUnresolvableError(["database.postgres.url"], ["LOST"]);
    const unset = () =>
      new PlatformSettingError(
        "LOST does not resolve",
        "PLATFORM_SETTING_UNRESOLVABLE",
        ["LOST"],
      );
    const fault = () => new Error("connection reset by peer");

    async function configure(source: Side, previewDeploys: boolean) {
      await db
        .update(deployTargets)
        .set({ settingsSource: source, previewDeploys })
        .where(eq(deployTargets.id, site));
    }

    /** `slot` renders the given outcomes; every other slot is the same twice. */
    async function rendering(
      outcomes: Record<Side, Outcome>,
      slot = "preview",
    ): Promise<SettingsSourceContext> {
      const render = async (outcome: Outcome): Promise<Env> => {
        if (outcome instanceof Error) throw outcome;
        return outcome;
      };
      return {
        db,
        id: siteId("web"),
        target: await targetRow(),
        slotResolvers: ({ label }) => ({
          legacy: () => render(label === slot ? outcomes.legacy : SAME),
          platform: () => render(label === slot ? outcomes.platform : SAME),
        }),
      };
    }

    /** What a switch to the other source with `accept` ends in. */
    async function outcomeOf(
      context: SettingsSourceContext,
      accept: { environment: string; key: string }[] = [],
    ): Promise<string> {
      const from = context.target.settingsSource;
      const to = from === "legacy" ? "platform" : "legacy";
      let outcome = "switched";
      try {
        await switchSettingsSource(context, {
          source: to,
          accept,
          caller: "cli",
        });
      } catch (error) {
        if (!(error instanceof CloudCoreError)) throw error;
        outcome = error.code;
      }
      expect((await targetRow()).settingsSource).toBe(
        outcome === "switched" ? to : from,
      );
      return outcome;
    }

    async function compared(context: SettingsSourceContext) {
      const result = await previewSettingsSource(
        context,
        context.target.settingsSource === "legacy" ? "platform" : "legacy",
      );
      const flagged = result.environments
        .filter((entry) => "inUse" in entry)
        .map(({ environment, inUse }) => ({ environment, inUse }));
      const preview = result.environments.find(
        ({ environment }) => environment === "preview",
      );
      if (preview === undefined) throw new Error("preview is not listed");
      return { ready: result.ready, flagged, preview };
    }

    const UNUSED = [{ environment: "preview", inUse: false as const }];

    const skipped: [string, Side, Record<Side, Outcome>][] = [
      [
        "legacy cannot resolve it and platform can",
        "legacy",
        { legacy: unbound(), platform: SAME },
      ],
      [
        "neither source resolves it, on legacy",
        "legacy",
        { legacy: unbound(), platform: unset() },
      ],
      [
        "platform cannot resolve it and legacy can",
        "platform",
        { legacy: SAME, platform: unset() },
      ],
      [
        "neither source resolves it, on platform",
        "platform",
        { legacy: unbound(), platform: unset() },
      ],
    ];
    for (const [label, source, outcomes] of skipped) {
      test(`${label}: listed as not in use, and the switch needs nothing accepted`, async () => {
        await configure(source, false);
        const { ready, flagged, preview } = await compared(
          await rendering(outcomes),
        );
        expect(flagged).toEqual(UNUSED);
        expect(ready).toBe(true);
        expect(preview.status).toEndWith("-failed");
        expect(preview.unresolved).toEqual(["LOST"]);
        expect(await outcomeOf(await rendering(outcomes))).toBe("switched");
      });
    }

    for (const [source, outcomes] of [
      ["legacy", { legacy: SAME, platform: unset() }],
      ["platform", { legacy: unbound(), platform: SAME }],
    ] as const) {
      test(`${source} resolves it and the other source does not: refused`, async () => {
        await configure(source, false);
        const { ready, flagged } = await compared(await rendering(outcomes));
        expect(flagged).toEqual([]);
        expect(ready).toBe(false);
        expect(await outcomeOf(await rendering(outcomes))).toBe(
          "SETTINGS_SOURCE_UNRESOLVABLE",
        );
      });
    }

    for (const source of ["legacy", "platform"] as const) {
      test(`both resolve it differently, on ${source}: refused unless accepted`, async () => {
        await configure(source, false);
        const outcomes = { legacy: SAME, platform: OTHER };
        const { ready, flagged } = await compared(await rendering(outcomes));
        expect(flagged).toEqual([]);
        expect(ready).toBe(false);
        expect(await outcomeOf(await rendering(outcomes))).toBe(
          "SETTINGS_SOURCE_DIFFERS",
        );
        expect(
          await outcomeOf(await rendering(outcomes), [
            { environment: "preview", key: "MODE" },
          ]),
        ).toBe("switched");
      });
    }

    const faults: [string, Side, Record<Side, Outcome>][] = [
      [
        "legacy, platform resolving",
        "legacy",
        { legacy: fault(), platform: SAME },
      ],
      [
        "legacy, platform unresolvable",
        "legacy",
        { legacy: fault(), platform: unset() },
      ],
      [
        "platform, legacy unresolvable",
        "platform",
        { legacy: unbound(), platform: fault() },
      ],
    ];
    for (const [label, source, outcomes] of faults) {
      test(`a fault while reading ${label}: preview still blocks`, async () => {
        await configure(source, false);
        const { ready, flagged } = await compared(await rendering(outcomes));
        expect(flagged).toEqual([]);
        expect(ready).toBe(false);
        expect(await outcomeOf(await rendering(outcomes))).toBe(
          "SETTINGS_SOURCE_UNRESOLVABLE",
        );
      });
    }

    describe("on platform, by what its readers answer", () => {
      const vaulted: SettingValue = {
        kind: "vault",
        vault: "race-kv",
        secret: "token",
      };
      const referenced: SettingValue = {
        kind: "resource",
        resource: "race-db",
        property: "host",
      };
      const composed: SettingValue = {
        kind: "template",
        template: "x://${@resource(race-db).host}",
      };
      const throwing = (error: Error) => async (): Promise<never> => {
        throw error;
      };

      interface Readers {
        secret?: SecretReader;
        resource?: ResourceReader;
      }

      /** What resolving `settings` through the real resolver throws. */
      async function failure(
        settings: Record<string, SettingValue>,
        readers: Readers,
      ): Promise<PlatformSettingError> {
        const absent = async () => null;
        try {
          await resolvePlatformDeploymentEnv({
            rows: [],
            deployment: {
              id: "d1",
              sha: "a".repeat(40),
              ref: "feature",
              hostname: "preview.test",
              kind: "preview",
            },
            project: { slug: "race", name: "race" },
            resolvers: {
              "database.postgres": absent,
              "database.mongodb": absent,
              "database.redis": absent,
              "search.meilisearch": absent,
              s3: absent,
            },
            decrypt: () => "",
            settings,
            readSecret: readers.secret ?? (async () => "a secret"),
            readResource: readers.resource ?? (async () => "a property"),
          });
        } catch (error) {
          if (error instanceof PlatformSettingError) return error;
          throw error;
        }
        throw new Error("the settings resolved");
      }

      const UNRESOLVABLE = "PLATFORM_SETTING_UNRESOLVABLE";
      const UNREADABLE = "PLATFORM_SETTING_UNREADABLE";
      const cases: [
        label: string,
        value: SettingValue,
        readers: Readers,
        code: string,
        fault: boolean,
      ][] = [
        [
          "a resource that is not found",
          referenced,
          { resource: async () => null },
          UNRESOLVABLE,
          false,
        ],
        [
          "a template's resource that is not found",
          composed,
          { resource: async () => null },
          UNRESOLVABLE,
          false,
        ],
        [
          "a secret that is not found",
          vaulted,
          { secret: throwing(new NotFoundError("gone")) },
          UNREADABLE,
          false,
        ],
        [
          "a secret in a state that forbids reading",
          vaulted,
          { secret: throwing(new ConflictError("off", "SECRET_DISABLED")) },
          UNREADABLE,
          false,
        ],
        [
          "a KMS key that is unavailable",
          vaulted,
          { secret: throwing(new KmsError("no key", "KMS_KEY_MISSING")) },
          UNREADABLE,
          true,
        ],
        [
          "a lost connection while reading a secret",
          vaulted,
          { secret: throwing(new Error("ECONNRESET")) },
          UNREADABLE,
          true,
        ],
        [
          "a forbidden secret read",
          vaulted,
          { secret: throwing(new ForbiddenError("no")) },
          UNREADABLE,
          true,
        ],
        [
          "an invalid secret read",
          vaulted,
          { secret: throwing(new ValidationError("no")) },
          UNREADABLE,
          true,
        ],
        [
          "a lost connection while reading a resource",
          referenced,
          { resource: throwing(new Error("ECONNRESET")) },
          UNRESOLVABLE,
          true,
        ],
        [
          "a resource reader that throws not-found",
          referenced,
          { resource: throwing(new NotFoundError("gone")) },
          UNRESOLVABLE,
          true,
        ],
        [
          "a resource reader that throws a conflict",
          referenced,
          { resource: throwing(new ConflictError("busy")) },
          UNRESOLVABLE,
          true,
        ],
        [
          "a lost connection while reading a template's resource",
          composed,
          { resource: throwing(new Error("ECONNRESET")) },
          UNRESOLVABLE,
          true,
        ],
      ];

      async function expectVerdict(error: PlatformSettingError) {
        await configure("platform", false);
        const outcomes = { legacy: unbound(), platform: error };
        const { ready, flagged } = await compared(await rendering(outcomes));
        expect({ ready, flagged }).toEqual(
          error.fault
            ? { ready: false, flagged: [] }
            : { ready: true, flagged: UNUSED },
        );
        expect(await outcomeOf(await rendering(outcomes))).toBe(
          error.fault ? "SETTINGS_SOURCE_UNRESOLVABLE" : "switched",
        );
      }

      for (const [label, value, readers, code, fault] of cases) {
        test(`${label} ${fault ? "is a fault and blocks" : "leaves the preview not in use"}`, async () => {
          const error = await failure({ KEY: value }, readers);
          expect({
            code: error.code,
            keys: error.keys,
            fault: error.fault,
          }).toEqual({ code, keys: ["KEY"], fault });
          await expectVerdict(error);
        });
      }

      const mixed: [string, Record<string, SettingValue>, Readers][] = [
        [
          "a missing resource, then a vault fault",
          { A: referenced, B: vaulted },
          {
            resource: async () => null,
            secret: throwing(new Error("ECONNRESET")),
          },
        ],
        [
          "a vault fault, then a missing resource",
          { A: vaulted, B: referenced },
          {
            resource: async () => null,
            secret: throwing(new Error("ECONNRESET")),
          },
        ],
        [
          "a missing secret and a resource fault",
          { A: vaulted, B: referenced },
          {
            resource: throwing(new Error("ECONNRESET")),
            secret: throwing(new NotFoundError("gone")),
          },
        ],
        [
          "a missing secret, then another's fault",
          { A: vaulted, B: { ...vaulted, secret: "other" } },
          {
            secret: async (_vault, name) => {
              if (name === "token") throw new NotFoundError("gone");
              throw new Error("ECONNRESET");
            },
          },
        ],
        [
          "a secret's fault, then a missing one",
          { A: { ...vaulted, secret: "other" }, B: vaulted },
          {
            secret: async (_vault, name) => {
              if (name === "token") throw new NotFoundError("gone");
              throw new Error("ECONNRESET");
            },
          },
        ],
      ];
      for (const [label, settings, readers] of mixed) {
        test(`${label}: the slot blocks`, async () => {
          const error = await failure(settings, readers);
          expect(error.fault).toBe(true);
          await expectVerdict(error);
        });
      }
    });

    for (const slot of ["production", "staging"]) {
      for (const previewDeploys of [false, true]) {
        test(`${slot} still blocks with preview deploys ${previewDeploys ? "on" : "off"}`, async () => {
          await configure("legacy", previewDeploys);
          const outcomes = { legacy: unbound(), platform: unset() };
          const { ready, flagged } = await compared(
            await rendering(outcomes, slot),
          );
          expect(flagged).toEqual([]);
          expect(ready).toBe(false);
          expect(await outcomeOf(await rendering(outcomes, slot))).toBe(
            "SETTINGS_SOURCE_UNRESOLVABLE",
          );
        });
      }
    }

    test("preview deploys on: a preview neither source resolves blocks", async () => {
      await configure("legacy", true);
      const outcomes = { legacy: unbound(), platform: unset() };
      const { ready, flagged, preview } = await compared(
        await rendering(outcomes),
      );
      expect(flagged).toEqual([]);
      expect(ready).toBe(false);
      expect(preview.unresolved).toEqual(["LOST"]);
      expect(await outcomeOf(await rendering(outcomes))).toBe(
        "SETTINGS_SOURCE_UNRESOLVABLE",
      );
    });

    test("turning preview deploys on while comparing is 409 SETTINGS_SOURCE_CHANGED", async () => {
      await configure("legacy", false);
      const racing = await context({
        during: () => configure("legacy", true),
      });
      expect(await codeOf(switchSettingsSource(racing, toPlatform))).toBe(
        "409 SETTINGS_SOURCE_CHANGED",
      );
      expect((await targetRow()).settingsSource).toBe("legacy");
      expect(await activity()).toEqual([]);
    });
  });

  test("another site's settings changing does not refuse the switch", async () => {
    const racing = await context({
      during: () =>
        writeSiteSettings(db, neighbour, {
          MODE: { kind: "plain", value: "elsewhere" },
        }),
    });
    expect((await switchSettingsSource(racing, toPlatform)).changed).toBe(true);
  });

  test("the deploy check names the settings a slot cannot reach and no others", async () => {
    const settings: Record<string, SettingValue> = {
      GREETING: { kind: "plain", value: "fake-password-value-12" },
      LOST: { kind: "resource", resource: "never-made", property: "host" },
    };
    const slot = { deploymentKind: "production", environmentId: null } as const;
    const check = assertSlotReferences(db, site, settings, slot);
    expect(await codeOf(check)).toBe("400 PLATFORM_SETTING_UNRESOLVABLE");
    const message = await check.catch((error: Error) => error.message);
    expect(message).toContain("LOST");
    expect(message).not.toContain("GREETING");
    expect(message).not.toContain("fake-password-value-12");
    await assertSlotReferences(db, site, SETTINGS, slot);
  });

  describe("a target that is no longer what is stored", () => {
    const update = async (values: Partial<typeof deployTargets.$inferInsert>) =>
      await db
        .update(deployTargets)
        .set(values)
        .where(eq(deployTargets.id, site));

    /** Switches with the target read before `change`, and what it left. */
    async function switchStale(change: () => Promise<unknown>) {
      const stale = await context();
      await change();
      const before = await targetRow();
      const code = await codeOf(switchSettingsSource(stale, toPlatform));
      expect(await targetRow()).toEqual(before);
      expect(await activity()).toEqual([]);
      return code;
    }

    const stale: [string, () => Promise<unknown>][] = [
      ["previewDeploys", () => update({ previewDeploys: false })],
      ["settingsSource", () => update({ settingsSource: "platform" })],
      [
        "projectId",
        async () => update({ projectId: await addProject("elsewhere") }),
      ],
      ["envoyProjectId", () => update({ envoyProjectId: OTHER_ENVOY_PROJECT })],
      ["envoyPassphrase", () => update({ envoyPassphrase: "sealed-second" })],
    ];
    for (const [field, change] of stale) {
      test(`${field} changed since it was read is 409 SETTINGS_SOURCE_CHANGED`, async () => {
        await update(envoyLink("first"));
        expect(await switchStale(change)).toBe("409 SETTINGS_SOURCE_CHANGED");
      });

      if (field === "settingsSource") continue;
      test(`${field} changed is refused though the target already names the requested source`, async () => {
        await update({ ...envoyLink("first"), settingsSource: "platform" });
        expect(await switchStale(change)).toBe("409 SETTINGS_SOURCE_CHANGED");
      });
    }

    test("linking and unlinking Envoy since it was read are refused", async () => {
      expect(await switchStale(() => update(envoyLink("first")))).toBe(
        "409 SETTINGS_SOURCE_CHANGED",
      );
      expect(
        await switchStale(() =>
          update({
            envoyProjectId: null,
            envoyPassphrase: null,
            envoyPassphraseIv: null,
            envoyPassphraseAuthTag: null,
          }),
        ),
      ).toBe("409 SETTINGS_SOURCE_CHANGED");
    });

    test("a target that names the requested source while legacy is stored is refused", async () => {
      await update({ settingsSource: "platform" });
      expect(
        await switchStale(() => update({ settingsSource: "legacy" })),
      ).toBe("409 SETTINGS_SOURCE_CHANGED");
    });

    test("the source changing during the comparison is refused", async () => {
      const racing = await context({
        during: () => update({ settingsSource: "platform" }),
      });
      expect(await codeOf(switchSettingsSource(racing, toPlatform))).toBe(
        "409 SETTINGS_SOURCE_CHANGED",
      );
      expect(await activity()).toEqual([]);
    });

    test("a current target that names the requested source changes nothing", async () => {
      await update({ settingsSource: "platform" });
      const result = await switchSettingsSource(await context(), toPlatform);
      expect(result.changed).toBe(false);
      expect(await activity()).toEqual([]);
    });

    test("a field the switch does not compare does not refuse it", async () => {
      const read = await context();
      await update({ healthPath: "/live" });
      const result = await switchSettingsSource(read, toPlatform);
      expect(result.changed).toBe(true);
      expect(await targetRow()).toMatchObject({
        settingsSource: "platform",
        healthPath: "/live",
      });
    });
  });

  describe("updating a target while its settings are locked", () => {
    /** Runs `patch` under a held lock: whether it waited, and what it left. */
    async function patchWhileLocked(
      patch: Parameters<typeof updateDeployTarget>[2],
    ) {
      const target = await targetRow();
      const sent: Promise<unknown>[] = [];
      const waited = await db.transaction(async (tx) => {
        await lockSiteSettings(tx, site);
        const [holder] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        if (holder === undefined) throw new Error("no backend");
        let settled = false;
        sent.push(
          updateDeployTarget(db, target, patch).finally(() => {
            settled = true;
          }),
        );
        const deadline = Date.now() + 4_000;
        while (!settled && Date.now() < deadline) {
          const [blocked] = await db.execute<{ count: number }>(
            sql`SELECT count(*)::int AS count FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          if ((blocked?.count ?? 0) > 0) break;
          await Bun.sleep(10);
        }
        return !settled;
      });
      await Promise.all(sent);
      return waited;
    }

    test("a patch with previewDeploys waits, then applies", async () => {
      expect(await patchWhileLocked({ previewDeploys: false })).toBe(true);
      expect((await targetRow()).previewDeploys).toBe(false);
    });

    test("previewDeploys beside other fields waits, then applies them all", async () => {
      expect(
        await patchWhileLocked({ previewDeploys: false, healthPath: "/live" }),
      ).toBe(true);
      expect(await targetRow()).toMatchObject({
        previewDeploys: false,
        healthPath: "/live",
      });
    });

    test("a patch without previewDeploys does not wait", async () => {
      expect(await patchWhileLocked({ healthPath: "/live" })).toBe(false);
      expect((await targetRow()).healthPath).toBe("/live");
    });
  });

  describe("the default document", () => {
    const production = { kind: "production" } as const;

    test("a site with one has its slot documents, the slot's own keys named", async () => {
      await writeSiteSettings(
        db,
        site,
        { MODE: { kind: "plain", value: "live" } },
        "cli",
        "production",
      );
      const found = await requireSlotDocuments(db, site, production);
      expect(found.settings).toEqual({
        ...SETTINGS,
        MODE: { kind: "plain", value: "live" },
      });
      expect([...found.ownKeys]).toEqual(["MODE"]);
      expect(found.hasDefault).toBe(true);
    });

    test("an empty one is one", async () => {
      const bare = await addSite("bare");
      await writeSiteSettings(db, bare, {});
      const found = await requireSlotDocuments(db, bare, production);
      expect(found.settings).toEqual({});
      expect(found.hasDefault).toBe(true);
    });

    test("only a slot's own document is 400 PLATFORM_SETTINGS_MISSING", async () => {
      const bare = await addSite("bare");
      await writeSiteSettings(
        db,
        bare,
        { MODE: { kind: "plain", value: "live" } },
        "cli",
        "production",
      );
      expect(await codeOf(requireSlotDocuments(db, bare, production))).toBe(
        "400 PLATFORM_SETTINGS_MISSING",
      );
      const read = await readSlotDocuments(db, bare, production);
      expect(read.hasDefault).toBe(false);
    });

    test("a target the registry does not know is 400 PLATFORM_SETTINGS_MISSING", async () => {
      await db.delete(rmResources).where(eq(rmResources.type, SETTINGS_TYPE));
      await db.delete(rmResources).where(eq(rmResources.backingId, site));
      expect(await codeOf(requireSlotDocuments(db, site, production))).toBe(
        "400 PLATFORM_SETTINGS_MISSING",
      );
    });

    const unused = async (): Promise<never> => {
      throw new Error("not part of deleting settings");
    };
    const web = createWebProvider({
      sites: {
        create: unused,
        remove: unused,
        deploy: unused,
        settingsSource: { preview: unused, switch: unused },
      },
      domainContext: {
        db,
        zoneName: "denizlg24.com",
        dns: null,
        customHostnames: null,
      },
      republishRoutes: unused,
    });

    /** Deletes `default`, running `between` after the plan, before the apply. */
    async function deleteDefault(between: () => Promise<unknown>) {
      const provider: PlatformProvider = {
        namespace: web.namespace,
        types: web.types,
        validate: (request) => web.validate(request),
        plan: (executor, request, desired) =>
          web.plan(executor, request, desired),
        apply: async (applying, step) => {
          await between();
          return await web.apply(applying, step);
        },
        readBack: (applying, step) => web.readBack(applying, step),
      };
      const id = parseResourceId(
        `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/web/settings/default`,
      );
      if (id === null) throw new Error("bad settings id");
      return await writeResource(
        { db, providers: createProviderRegistry([provider]) },
        { verb: "delete", id, caller: "cli" },
      );
    }

    const operations = async () =>
      (await db.select().from(rmOperations)).map(({ status, error }) => ({
        status,
        code: error?.code ?? null,
      }));

    test("a delete planned on legacy and applied on platform fails and keeps the document", async () => {
      const deleting = deleteDefault(() =>
        db
          .update(deployTargets)
          .set({ settingsSource: "platform" })
          .where(eq(deployTargets.id, site)),
      );
      expect(await codeOf(deleting)).toBe("409 SETTINGS_IN_USE");
      expect(await operations()).toEqual([
        { status: "Failed", code: "SETTINGS_IN_USE" },
      ]);
      expect(await readSiteSettings(db, site)).toEqual(SETTINGS);
      expect((await readSlotDocuments(db, site, production)).hasDefault).toBe(
        true,
      );
    });

    test("a delete on a site that stays on legacy succeeds", async () => {
      expect((await deleteDefault(async () => undefined)).kind).toBe("deleted");
      expect(await operations()).toEqual([{ status: "Succeeded", code: null }]);
      expect((await readSlotDocuments(db, site, production)).hasDefault).toBe(
        false,
      );
    });
  });
});
