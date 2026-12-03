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
  PlatformSettingError,
  type ResolvePlatformEnvOptions,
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

describe("resolvePlatformDeploymentEnv", () => {
  test("with no settings it renders exactly what the legacy resolver renders", async () => {
    const legacy = await resolveDeploymentEnv(options({}));
    const platform = await resolvePlatformDeploymentEnv(options({}));
    expect(platform.env).toEqual(legacy.env);
    expect([...platform.keys].sort()).toEqual([...legacy.keys].sort());
    expect(legacy.env).toEqual({
      STRIPE_KEY: "sk_live_legacy_value",
      APP_URL: "https://app.example.com",
      DATABASE_URL: PG_URL,
    });
  });

  test("a plain setting overrides the legacy literal of the same key", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({ APP_URL: { kind: "plain", value: "https://new.example.com" } }),
    );
    expect(resolved.env.APP_URL).toBe("https://new.example.com");
    expect(resolved.env.STRIPE_KEY).toBe("sk_live_legacy_value");
    expect(resolved.env.DATABASE_URL).toBe(PG_URL);
  });

  test("a setting overrides a legacy binding row of the same key", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({
        DATABASE_URL: { kind: "plain", value: "postgresql://other/db" },
      }),
    );
    expect(resolved.env.DATABASE_URL).toBe("postgresql://other/db");
  });

  test("a setting with a new key is added to the environment", async () => {
    const resolved = await resolvePlatformDeploymentEnv(
      options({ FEATURE_FLAG: { kind: "plain", value: "on" } }),
    );
    expect(resolved.env.FEATURE_FLAG).toBe("on");
    expect(resolved.keys).toContain("FEATURE_FLAG");
    expect(Object.keys(resolved.env).sort()).toEqual(
      ["APP_URL", "DATABASE_URL", "FEATURE_FLAG", "STRIPE_KEY"].sort(),
    );
  });

  test("a literal the settings replace is never decrypted", async () => {
    const decrypted: string[] = [];
    const resolved = await resolvePlatformDeploymentEnv(
      options(
        { STRIPE_KEY: { kind: "plain", value: "from-settings" } },
        {
          decrypt: (candidate) => {
            decrypted.push(candidate.key);
            if (candidate.key === "STRIPE_KEY")
              throw new Error("must not decrypt a replaced literal");
            return decrypt(candidate);
          },
        },
      ),
    );
    expect(resolved.env.STRIPE_KEY).toBe("from-settings");
    expect(decrypted).not.toContain("STRIPE_KEY");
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

  test("a @resource setting is refused with PLATFORM_SETTING_UNSUPPORTED naming the key", async () => {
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
    expect(error.code).toBe("PLATFORM_SETTING_UNSUPPORTED");
    expect(error.keys).toContain("DATABASE_URL");
  });

  test("a template setting is refused with PLATFORM_SETTING_UNSUPPORTED naming the key", async () => {
    const error = await settingErrorOf(
      resolvePlatformDeploymentEnv(
        options({
          DB_HOSTPORT: {
            kind: "template",
            template: "${@resource(app-db).host}:${@resource(app-db).port}",
          },
        }),
      ),
    );
    expect(error.code).toBe("PLATFORM_SETTING_UNSUPPORTED");
    expect(error.keys).toContain("DB_HOSTPORT");
  });
});

describe("shadowResolveDeploymentEnv", () => {
  test("no settings compares identical over every key", async () => {
    const result = await shadowResolveDeploymentEnv(options({}));
    expect(result).toEqual({
      status: "compared",
      diff: { identical: true, missing: [], extra: [], different: [] },
      keyCount: 3,
    });
  });

  test("a vault setting holding the legacy value compares identical", async () => {
    const result = await shadowResolveDeploymentEnv(
      options(
        {
          STRIPE_KEY: { kind: "vault", vault: "app-kv", secret: "stripe-key" },
        },
        { readSecret: async () => "sk_live_legacy_value" },
      ),
    );
    expect(result.status).toBe("compared");
    if (result.status === "compared") expect(result.diff.identical).toBe(true);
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
    expect(result.diff.missing).toEqual([]);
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

  test("an unsupported setting is a platform-failed result naming the key", async () => {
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
