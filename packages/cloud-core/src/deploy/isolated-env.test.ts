import { describe, expect, test } from "bun:test";

import type { DeployEnvVarRow } from "../db/schema";
import { resolvePlatformDeploymentEnv } from "../platform/platform-env";
import { type DeployBindingResolvers, envVarAppliesTo } from "./env";

const DEV = "00000000-0000-4000-8000-0000000000d1";
const QA = "00000000-0000-4000-8000-0000000000a1";

const isolated = {
  kind: "environment",
  environmentId: DEV,
  isolated: true,
} as const;

function row(overrides: Partial<DeployEnvVarRow>): DeployEnvVarRow {
  return {
    id: crypto.randomUUID(),
    targetId: "00000000-0000-4000-8000-000000000001",
    key: "KEY",
    source: "binding",
    encryptedValue: null,
    valueIv: null,
    valueAuthTag: null,
    reference: "project.slug",
    template: null,
    scope: "all",
    environmentId: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("which variables a deployment reads", () => {
  test.each([
    ["all", null, false],
    ["production", null, false],
    ["preview", null, false],
    ["environment", QA, false],
    ["environment", DEV, true],
  ] as const)(
    "an isolated environment and scope %s of %p: %p",
    (scope, environmentId, expected) => {
      expect(envVarAppliesTo({ scope, environmentId }, isolated)).toBe(
        expected,
      );
    },
  );

  test.each([
    ["all", null, true],
    ["production", null, false],
    ["preview", null, false],
    ["environment", QA, false],
    ["environment", DEV, true],
  ] as const)(
    "an environment that is not isolated and scope %s of %p: %p",
    (scope, environmentId, expected) => {
      for (const deployment of [
        { kind: "environment", environmentId: DEV } as const,
        { ...isolated, isolated: false },
      ])
        expect(envVarAppliesTo({ scope, environmentId }, deployment)).toBe(
          expected,
        );
    },
  );

  test("production and previews never read an environment's", () => {
    for (const kind of ["production", "preview"] as const) {
      expect(
        envVarAppliesTo({ scope: "environment", environmentId: DEV }, { kind }),
      ).toBe(false);
      expect(
        envVarAppliesTo({ scope: "all", environmentId: null }, { kind }),
      ).toBe(true);
    }
  });
});

describe("resolving an isolated environment from the platform", () => {
  const unused = async (): Promise<never> => {
    throw new Error("an isolated environment asked for a shared resource");
  };
  const resolvers: DeployBindingResolvers = {
    "database.postgres": unused,
    "database.mongodb": unused,
    "database.redis": unused,
    "search.meilisearch": unused,
    s3: unused,
  };
  const resolve = (
    rows: DeployEnvVarRow[],
    environment: { isolated: boolean },
  ) =>
    resolvePlatformDeploymentEnv({
      rows,
      deployment: {
        id: "d1",
        sha: "a".repeat(40),
        ref: "main",
        hostname: "app-dev.denizlg24.com",
        kind: "environment",
        environmentId: DEV,
        environmentName: "dev",
        ...environment,
      },
      project: { slug: "app", name: "App" },
      resolvers,
      decrypt: ({ key }) => `plain:${key}`,
      envoy: { FROM_ENVOY: "envoy" },
      settings: { MODE: { kind: "plain", value: "dev" } },
      readSecret: unused,
    });

  const rows = [
    row({ key: "SHARED" }),
    row({ key: "SEARCH", reference: "search.meilisearch.url" }),
    row({ key: "BUCKET", reference: "s3.bucket" }),
    row({ key: "PROD", scope: "production" }),
    row({ key: "PREVIEW", scope: "preview" }),
    row({ key: "QA", scope: "environment", environmentId: QA }),
    row({ key: "DEV", scope: "environment", environmentId: DEV }),
  ];

  test("reads its settings and its own rows only", async () => {
    expect((await resolve(rows, { isolated: true })).env).toEqual({
      MODE: "dev",
      DEV: "app",
    });
  });

  test("lists only the keys it was given", async () => {
    expect([...(await resolve(rows, { isolated: true })).keys].sort()).toEqual([
      "DEV",
      "MODE",
    ]);
  });

  test("without isolation the shared row is read too", async () => {
    expect(
      (
        await resolve([row({ key: "SHARED" }), ...rows.slice(3)], {
          isolated: false,
        })
      ).env,
    ).toEqual({ MODE: "dev", DEV: "app", SHARED: "app" });
  });
});
