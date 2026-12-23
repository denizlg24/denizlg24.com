import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { SettingValue } from "@repo/schemas/platform";

import type { DeployEnvVarRow } from "../db/schema";
import {
  type DeployBindingResolvers,
  resolveDeploymentEnv,
} from "../deploy/env";
import {
  compareEnvironments,
  isProvidedEnvRow,
  PlatformSettingError,
  type ResolvePlatformEnvOptions,
  type ResourceReader,
  resolvePlatformDeploymentEnv,
  type SecretReader,
  sha256Hex,
  shadowResolveDeploymentEnv,
} from "./index";

function row(overrides: Partial<DeployEnvVarRow>): DeployEnvVarRow {
  return {
    id: crypto.randomUUID(),
    targetId: "00000000-0000-0000-0000-000000000001",
    key: "KEY",
    source: "literal",
    encryptedValue: "sealed",
    valueIv: null,
    valueAuthTag: null,
    reference: null,
    template: null,
    scope: "all",
    environmentId: null,
    createdAt: new Date(),
    ...overrides,
  };
}

const deployment = {
  id: "d1",
  sha: "a".repeat(40),
  ref: "main",
  hostname: "app.denizlg24.com",
  kind: "production" as const,
};
const project = { slug: "app", name: "App" };

const PG_URL = "postgresql://u:pg-password-77@postgres.denizlg24.com:5433/app";

function resolvers(
  overrides: Partial<DeployBindingResolvers> = {},
): DeployBindingResolvers {
  return {
    "database.postgres": async () => ({
      url: PG_URL,
      host: "postgres.denizlg24.com",
      port: "5433",
      user: "u",
      password: "pg-password-77",
      database: "app",
    }),
    "database.mongodb": async () => null,
    "database.redis": async () => null,
    "search.meilisearch": async () => null,
    s3: async () => {
      throw new Error("s3 must not be resolved");
    },
    ...overrides,
  };
}

const LITERALS: Record<string, string> = {
  STRIPE_KEY: "sk_live_legacy_value",
  APP_URL: "https://app.example.com",
};

const ROWS: DeployEnvVarRow[] = [
  row({ key: "STRIPE_KEY" }),
  row({ key: "APP_URL" }),
  row({
    key: "DATABASE_URL",
    source: "binding",
    encryptedValue: null,
    reference: "database.postgres.url",
  }),
];

function decrypt(candidate: DeployEnvVarRow): string {
  const value = LITERALS[candidate.key];
  if (value === undefined) throw new Error(`no literal for ${candidate.key}`);
  return value;
}

const noSecrets: SecretReader = async (vault, secret) => {
  throw new Error(`unexpected read of ${vault}/${secret}`);
};

function options(
  settings: Record<string, SettingValue>,
  overrides: Partial<ResolvePlatformEnvOptions> = {},
): ResolvePlatformEnvOptions {
  return {
    rows: ROWS,
    deployment,
    project,
    resolvers: resolvers(),
    decrypt,
    settings,
    readSecret: noSecrets,
    ...overrides,
  };
}

async function settingErrorOf(
  promise: Promise<unknown>,
): Promise<PlatformSettingError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PlatformSettingError);
    if (error instanceof PlatformSettingError) return error;
  }
  throw new Error("expected a PlatformSettingError");
}

describe("sha256Hex", () => {
  test("is the lowercase hex SHA-256 of the UTF-8 value", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("héllo")).toBe(
      createHash("sha256").update(Buffer.from("héllo", "utf8")).digest("hex"),
    );
  });
});

describe("compareEnvironments", () => {
  test("equal maps are identical with nothing listed", () => {
    expect(compareEnvironments({ A: "1", B: "2" }, { B: "2", A: "1" })).toEqual(
      {
        identical: true,
        missing: [],
        extra: [],
        different: [],
      },
    );
  });

  test("lists keys only in legacy, only in platform, and with different values", () => {
    const diff = compareEnvironments(
      { SAME: "x", GONE: "legacy-only", CHANGED: "old-value" },
      { SAME: "x", NEW: "platform-only", CHANGED: "new-value" },
    );
    expect(diff.identical).toBe(false);
    expect(diff.missing).toEqual(["GONE"]);
    expect(diff.extra).toEqual(["NEW"]);
    expect(diff.different).toEqual(["CHANGED"]);
  });

  test("an empty value differs from a missing key", () => {
    const diff = compareEnvironments({ A: "" }, {});
    expect(diff.identical).toBe(false);
    expect(diff.missing).toEqual(["A"]);
  });

  test("the diff never carries a value", () => {
    const diff = compareEnvironments(
      { CHANGED: "old-secret-value", GONE: "gone-secret-value" },
      { CHANGED: "new-secret-value", NEW: "new-only-secret" },
    );
    const text = JSON.stringify(diff);
    for (const value of [
      "old-secret-value",
      "gone-secret-value",
      "new-secret-value",
      "new-only-secret",
    ]) {
      expect(text.includes(value)).toBe(false);
    }
  });
});

const REFERENCE_VALUES: Record<string, string> = {
  "app-db/connectionString":
    "postgresql://app_user:reference-password-88@pg.denizlg24.test:5433/app_db",
  "app-db/host": "pg.denizlg24.test",
  "app-db/port": "5433",
  "app-db/password": "reference-password-88",
  "cache/keyPrefix": "proj_cache",
};

/** Knows the resources above and nothing else, as a slot out of reach would. */
const readResource: ResourceReader = async (resource, property) =>
  REFERENCE_VALUES[`${resource}/${property}`] ?? null;

/** Resolvers whose platform-provided namespaces are answered too. */
function providedResolvers(): DeployBindingResolvers {
  return resolvers({
    "search.meilisearch": async () => ({
      url: "https://search.denizlg24.test",
      host: "search.denizlg24.test",
      port: "443",
      key: "meili-key-99",
    }),
    s3: async () => ({
      endpoint: "https://api.denizlg24.test",
      region: "eu-west-1",
      bucket: "app-bucket",
      accessKeyId: "AKIAFAKE",
      secretAccessKey: "s3-secret-66",
    }),
  });
}

const binding = (
  key: string,
  reference: string,
  overrides: Partial<DeployEnvVarRow> = {},
) =>
  row({
    key,
    source: "binding",
    encryptedValue: null,
    reference,
    ...overrides,
  });
const template = (key: string, text: string) =>
  row({ key, source: "template", encryptedValue: null, template: text });

describe("isProvidedEnvRow", () => {
  test.each([
    "deployment.url",
    "deployment.environment",
    "project.slug",
    "s3.secretAccessKey",
    "search.meilisearch.key",
  ])("a binding to %s is provided", (reference) => {
    expect(isProvidedEnvRow(binding("KEY", reference))).toBe(true);
  });

  test.each([
    "database.postgres.url",
    "database.mongodb.url",
    "database.redis.password",
  ])("a binding to %s is not provided", (reference) => {
    expect(isProvidedEnvRow(binding("KEY", reference))).toBe(false);
  });

  test("a literal is not provided", () => {
    expect(isProvidedEnvRow(row({ key: "STRIPE_KEY" }))).toBe(false);
  });

  test("a template of provided values only is provided", () => {
    expect(
      isProvidedEnvRow(
        template("KEY", "${s3.endpoint}/${s3.bucket}/${project.slug}"),
      ),
    ).toBe(true);
  });

  test("a template mixing in one database value is not provided", () => {
    expect(
      isProvidedEnvRow(
        template("KEY", "${deployment.url}?db=${database.postgres.host}"),
      ),
    ).toBe(false);
  });
});

describe("resolvePlatformDeploymentEnv", () => {
  test("with no settings, legacy literals and database bindings are absent", async () => {
    const legacy = await resolveDeploymentEnv(options({}));
    const platform = await resolvePlatformDeploymentEnv(options({}));
    expect(legacy.env).toEqual({
      STRIPE_KEY: "sk_live_legacy_value",
      APP_URL: "https://app.example.com",
      DATABASE_URL: PG_URL,
    });
    expect(platform.env).toEqual({});
    expect(platform.keys).toEqual([]);
  });

  test("a plain setting is used as is and brings no legacy value with it", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({ APP_URL: { kind: "plain", value: "https://new.example.com" } }),
    );
    expect(resolved.env).toEqual({ APP_URL: "https://new.example.com" });
  });

  test("a setting overrides a legacy binding row of the same key", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({
        DATABASE_URL: { kind: "plain", value: "postgresql://other/db" },
      }),
    );
    expect(resolved.env.DATABASE_URL).toBe("postgresql://other/db");
  });

  test("the resolved keys are the settings' keys", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({
        FEATURE_FLAG: { kind: "plain", value: "on" },
        EMPTY: { kind: "plain", value: "" },
      }),
    );
    expect(resolved.env).toEqual({ FEATURE_FLAG: "on", EMPTY: "" });
    expect([...resolved.keys].sort()).toEqual(["EMPTY", "FEATURE_FLAG"]);
  });

  test("no legacy literal is ever decrypted", async () => {
    const decrypted: string[] = [];
    const resolved = await resolvePlatformDeploymentEnv(
      options(
        { STRIPE_KEY: { kind: "plain", value: "from-settings" } },
        {
          decrypt: (candidate) => {
            decrypted.push(candidate.key);
            return decrypt(candidate);
          },
        },
      ),
    );
    expect(resolved.env.STRIPE_KEY).toBe("from-settings");
    expect(decrypted).toEqual([]);
  });

  test("Envoy values are absent", async () => {
    const envoy = { ENVOY_KEY: "envoy-value" };
    const legacy = await resolveDeploymentEnv(options({}, { envoy }));
    const platform = await resolvePlatformDeploymentEnv(
      options({ MODE: { kind: "plain", value: "platform" } }, { envoy }),
    );
    expect(legacy.env.ENVOY_KEY).toBe("envoy-value");
    expect(platform.env).toEqual({ MODE: "platform" });
  });

  test("a @vault setting resolves to what the reader returns for that vault and secret", async () => {
    const reads: string[] = [];
    const resolved = await resolvePlatformDeploymentEnv(
      options(
        {
          STRIPE_KEY: { kind: "vault", vault: "app-kv", secret: "stripe-key" },
        },
        {
          readSecret: async (vault, secret) => {
            reads.push(`${vault}/${secret}`);
            return "sk_live_from_vault";
          },
        },
      ),
    );
    expect(resolved.env.STRIPE_KEY).toBe("sk_live_from_vault");
    expect(reads).toEqual(["app-kv/stripe-key"]);
  });

  describe("provided legacy rows", () => {
    const provided = [
      binding("PUBLIC_URL", "deployment.url"),
      binding("PROJECT", "project.slug"),
      binding("S3_SECRET", "s3.secretAccessKey"),
      binding("SEARCH_KEY", "search.meilisearch.key"),
      template("BUCKET_URL", "${s3.endpoint}/${s3.bucket}?p=${project.slug}"),
    ];

    test("bindings and templates of provided values join the settings", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          { MODE: { kind: "plain", value: "platform" } },
          { rows: [...ROWS, ...provided], resolvers: providedResolvers() },
        ),
      );
      expect(resolved.env).toEqual({
        MODE: "platform",
        PUBLIC_URL: "https://app.denizlg24.com",
        PROJECT: "app",
        S3_SECRET: "s3-secret-66",
        SEARCH_KEY: "meili-key-99",
        BUCKET_URL: "https://api.denizlg24.test/app-bucket?p=app",
      });
      expect([...resolved.keys].sort()).toEqual(
        Object.keys(resolved.env).sort(),
      );
    });

    test("a setting of the same key wins over a provided row", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          { PUBLIC_URL: { kind: "plain", value: "https://pinned.example" } },
          { rows: [binding("PUBLIC_URL", "deployment.url")] },
        ),
      );
      expect(resolved.env).toEqual({ PUBLIC_URL: "https://pinned.example" });
    });

    test("an s3 row a setting replaces does not ask for a credential", async () => {
      // `resolvers()` throws from its s3 namespace.
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          { S3_SECRET: { kind: "plain", value: "pinned" } },
          { rows: [binding("S3_SECRET", "s3.secretAccessKey")] },
        ),
      );
      expect(resolved.env).toEqual({ S3_SECRET: "pinned" });
    });

    test("a template that also reads a database is absent", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          {},
          {
            rows: [
              template(
                "MIXED",
                "${deployment.url}?db=${database.postgres.host}",
              ),
            ],
          },
        ),
      );
      expect(resolved.env).toEqual({});
    });

    test("a row applies only to the slot it is scoped to", async () => {
      const environmentId = "00000000-0000-0000-0000-0000000000e1";
      const other = "00000000-0000-0000-0000-0000000000e2";
      const rows = [
        binding("EVERYWHERE", "project.slug"),
        binding("PROD_ONLY", "project.slug", { scope: "production" }),
        binding("PREVIEW_ONLY", "project.slug", { scope: "preview" }),
        binding("STAGING_ONLY", "project.slug", {
          scope: "environment",
          environmentId,
        }),
        binding("QA_ONLY", "project.slug", {
          scope: "environment",
          environmentId: other,
        }),
      ];
      const keysFor = async (
        slot: Pick<
          ResolvePlatformEnvOptions["deployment"],
          "kind" | "environmentId" | "environmentName"
        >,
      ) => {
        const resolved = await resolvePlatformDeploymentEnv(
          options({}, { rows, deployment: { ...deployment, ...slot } }),
        );
        return Object.keys(resolved.env).sort();
      };
      expect(await keysFor({ kind: "production" })).toEqual([
        "EVERYWHERE",
        "PROD_ONLY",
      ]);
      expect(await keysFor({ kind: "preview" })).toEqual([
        "EVERYWHERE",
        "PREVIEW_ONLY",
      ]);
      expect(
        await keysFor({
          kind: "environment",
          environmentId,
          environmentName: "staging",
        }),
      ).toEqual(["EVERYWHERE", "STAGING_ONLY"]);
    });
  });

  describe("resource references", () => {
    test("a @resource setting resolves to the property the reader returns", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          {
            DATABASE_URL: {
              kind: "resource",
              resource: "app-db",
              property: "connectionString",
            },
            REDIS_PREFIX: {
              kind: "resource",
              resource: "cache",
              property: "keyPrefix",
            },
          },
          { readResource },
        ),
      );
      expect(resolved.env).toEqual({
        DATABASE_URL:
          "postgresql://app_user:reference-password-88@pg.denizlg24.test:5433/app_db",
        REDIS_PREFIX: "proj_cache",
      });
    });

    test("references inside text are replaced and the rest is kept", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          {
            DB_ADDRESS: {
              kind: "template",
              template:
                "tcp://${@resource(app-db).host}:${@resource(app-db).port}/?h=${@resource(app-db).host}",
            },
          },
          { readResource },
        ),
      );
      expect(resolved.env.DB_ADDRESS).toBe(
        "tcp://pg.denizlg24.test:5433/?h=pg.denizlg24.test",
      );
    });

    test("a resolved value that looks like a reference is not expanded again", async () => {
      const resolved = await resolvePlatformDeploymentEnv(
        options(
          {
            ODD: {
              kind: "template",
              template: "${@resource(app-db).password}|$&|$1",
            },
          },
          {
            readResource: async () => "$&${@resource(app-db).host}$1",
          },
        ),
      );
      expect(resolved.env.ODD).toBe("$&${@resource(app-db).host}$1|$&|$1");
    });

    const UNRESOLVABLE: Record<string, SettingValue> = {
      GONE_URL: {
        kind: "resource",
        resource: "gone-db",
        property: "connectionString",
      },
      GONE_ADDRESS: {
        kind: "template",
        template: "${@resource(app-db).password}@${@resource(gone-db).host}",
      },
    };

    test("references the slot cannot reach fail with every key named and no value", async () => {
      const error = await settingErrorOf(
        resolvePlatformDeploymentEnv(
          options(
            {
              ...UNRESOLVABLE,
              FINE: { kind: "plain", value: "plain-value-55" },
              FINE_URL: {
                kind: "resource",
                resource: "app-db",
                property: "connectionString",
              },
            },
            { readResource },
          ),
        ),
      );
      expect(error.code).toBe("PLATFORM_SETTING_UNRESOLVABLE");
      expect([...error.keys].sort()).toEqual(["GONE_ADDRESS", "GONE_URL"]);
      expect(error.message).toContain("GONE_URL");
      expect(error.message).toContain("GONE_ADDRESS");
      for (const value of [
        "reference-password-88",
        "plain-value-55",
        "pg.denizlg24.test",
      ]) {
        expect(error.message).not.toContain(value);
      }
    });

    test("without a resource reader every reference is unresolvable", async () => {
      const error = await settingErrorOf(
        resolvePlatformDeploymentEnv(
          options({
            DATABASE_URL: {
              kind: "resource",
              resource: "app-db",
              property: "connectionString",
            },
          }),
        ),
      );
      expect(error.code).toBe("PLATFORM_SETTING_UNRESOLVABLE");
      expect([...error.keys]).toEqual(["DATABASE_URL"]);
    });
  });
});

describe("shadowResolveDeploymentEnv", () => {
  test("with no settings every legacy key is missing", async () => {
    const result = await shadowResolveDeploymentEnv(options({}));
    if (result.status !== "compared") throw new Error(result.status);
    expect(result.diff.identical).toBe(false);
    expect([...result.diff.missing].sort()).toEqual([
      "APP_URL",
      "DATABASE_URL",
      "STRIPE_KEY",
    ]);
    expect(result.diff.extra).toEqual([]);
    expect(result.diff.different).toEqual([]);
  });

  test("settings that render every legacy value compare identical", async () => {
    const result = await shadowResolveDeploymentEnv(
      options(
        {
          STRIPE_KEY: { kind: "vault", vault: "app-kv", secret: "stripe-key" },
          APP_URL: { kind: "plain", value: "https://app.example.com" },
          DATABASE_URL: {
            kind: "resource",
            resource: "app-db",
            property: "connectionString",
          },
        },
        {
          readSecret: async () => "sk_live_legacy_value",
          readResource: async () => PG_URL,
        },
      ),
    );
    if (result.status !== "compared") throw new Error(result.status);
    expect(result.diff).toEqual({
      identical: true,
      missing: [],
      extra: [],
      different: [],
    });
  });

  test("reports a changed value and an added key by name only", async () => {
    const result = await shadowResolveDeploymentEnv(
      options(
        {
          STRIPE_KEY: { kind: "vault", vault: "app-kv", secret: "stripe-key" },
          EXTRA_FLAG: { kind: "plain", value: "extra-plain-value" },
        },
        { readSecret: async () => "sk_live_rotated_value" },
      ),
    );
    expect(result.status).toBe("compared");
    if (result.status !== "compared") return;
    expect(result.diff.identical).toBe(false);
    expect(result.diff.different).toEqual(["STRIPE_KEY"]);
    expect(result.diff.extra).toEqual(["EXTRA_FLAG"]);
    expect([...result.diff.missing].sort()).toEqual([
      "APP_URL",
      "DATABASE_URL",
    ]);
    const text = JSON.stringify(result);
    for (const value of [
      "sk_live_rotated_value",
      "sk_live_legacy_value",
      "extra-plain-value",
      "https://app.example.com",
      PG_URL,
    ]) {
      expect(text.includes(value)).toBe(false);
    }
  });

  test("a legacy resolver failure is a legacy-failed result, not a throw", async () => {
    const result = await shadowResolveDeploymentEnv(
      options(
        {},
        { resolvers: resolvers({ "database.postgres": async () => null }) },
      ),
    );
    expect(result.status).toBe("legacy-failed");
  });

  test("an unresolvable setting is a platform-failed result naming the key", async () => {
    const result = await shadowResolveDeploymentEnv(
      options({
        DATABASE_URL: {
          kind: "resource",
          resource: "app-db",
          property: "host",
        },
      }),
    );
    expect(result.status).toBe("platform-failed");
    if (result.status === "platform-failed")
      expect(result.keys).toContain("DATABASE_URL");
  });

  test("a reader that throws is a platform-failed result, not a throw, and carries no value", async () => {
    const result = await shadowResolveDeploymentEnv(
      options(
        {
          STRIPE_KEY: { kind: "vault", vault: "app-kv", secret: "stripe-key" },
        },
        {
          readSecret: async () => {
            throw new Error("vault offline");
          },
        },
      ),
    );
    expect(result.status).toBe("platform-failed");
    expect(JSON.stringify(result).includes("sk_live_legacy_value")).toBe(false);
  });
});
