import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { resourceNameSchema, secretNameSchema } from "@repo/schemas/platform";

import {
  type EnvLiteralInput,
  type FixedSecretInput,
  planVaultImport,
  settingsDocumentFor,
  vaultNameFor,
} from "./index";

const TARGET_WEB = "4c1d0000-0000-4000-8000-000000000001";
const TARGET_API = "4c1d0000-0000-4000-8000-000000000002";
const TARGET_OTHER = "4c1d0000-0000-4000-8000-000000000003";

function literal(overrides: Partial<EnvLiteralInput>): EnvLiteralInput {
  return {
    targetId: TARGET_WEB,
    group: "shortn-prod",
    site: "shortn-web",
    key: "STRIPE_SECRET_KEY",
    value: "sk_live_aaa",
    class: "secret",
    ...overrides,
  };
}

function fixed(overrides: Partial<FixedSecretInput>): FixedSecretInput {
  return {
    group: "shortn-prod",
    name: "shortn-db-password",
    value: "pg-password-1",
    source: "resource-password",
    managedBy:
      "/resourceGroups/shortn-prod/providers/Deniz.Data/postgresDatabases/shortn-db",
    label: "postgres shortn",
    ...overrides,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

describe("vaultNameFor", () => {
  test("a group's vault is <group>-kv", () => {
    expect(vaultNameFor("shortn-prod")).toBe("shortn-prod-kv");
    expect(vaultNameFor("platform")).toBe("platform-kv");
  });
});

describe("settingsDocumentFor", () => {
  const STAGING = "4c1d0000-0000-4000-8000-0000000000e1";
  const DEFAULT = "4c1d0000-0000-4000-8000-0000000000e2";
  const GONE = "4c1d0000-0000-4000-8000-0000000000e3";
  const names = new Map([
    [STAGING, "staging"],
    [DEFAULT, "default"],
  ]);

  test("each scope names its document", () => {
    const documentOf = (
      scope: "all" | "production" | "preview" | "environment",
      environmentId: string | null = null,
    ) => settingsDocumentFor({ scope, environmentId }, names);
    expect(documentOf("all")).toBe("default");
    expect(documentOf("production")).toBe("production");
    expect(documentOf("preview")).toBe("preview");
    expect(documentOf("environment", STAGING)).toBe("staging");
  });

  test("an environment row whose name is unknown or default has none", () => {
    for (const environmentId of [GONE, DEFAULT])
      expect(
        settingsDocumentFor({ scope: "environment", environmentId }, names),
      ).toBeNull();
  });
});

describe("planVaultImport", () => {
  test("a key in several documents gets one entry in each, none skipped", () => {
    const values = {
      default: "for-all",
      production: "for-production",
      preview: "for-preview",
      staging: "for-staging",
    };
    const plan = planVaultImport(
      Object.entries(values).map(([document, value]) =>
        literal({ key: "SPLIT", document, value }),
      ),
      [],
    );
    expect(plan.skipped).toEqual([]);
    expect(plan.settings).toHaveLength(4);
    const planned = Object.fromEntries(
      plan.settings.map((setting) => [
        setting.document ?? "default",
        plan.secrets.find(({ name }) => name === setting.secret)?.value,
      ]),
    );
    expect(planned).toEqual(values);
  });

  test("one value in two documents is one secret and two entries", () => {
    const plan = planVaultImport(
      ["production", "preview"].map((document) =>
        literal({ document, value: "twice" }),
      ),
      [],
    );
    expect(plan.secrets).toHaveLength(1);
    expect(plan.settings.map(({ document }) => document).sort()).toEqual([
      "preview",
      "production",
    ]);
  });

  test("two rows claiming one scoped document are skipped", () => {
    const plan = planVaultImport(
      ["one", "two"].map((value) =>
        literal({ key: "TWICE", document: "production", value }),
      ),
      [],
    );
    expect(plan.settings).toEqual([]);
    expect(plan.secrets).toEqual([]);
    expect(plan.skipped.length).toBeGreaterThan(0);
    for (const { label } of plan.skipped) expect(label).toContain("TWICE");
  });

  test("an empty input plans nothing", () => {
    expect(planVaultImport([], [])).toEqual({
      secrets: [],
      settings: [],
      skipped: [],
      collapsed: 0,
      crossGroupDuplicates: 0,
    });
  });

  test("one secret literal becomes one secret in the group's vault and one setting pointing at it", () => {
    const plan = planVaultImport([literal({})], []);
    expect(plan.secrets).toHaveLength(1);
    const [secret] = plan.secrets;
    expect(secret?.group).toBe("shortn-prod");
    expect(secret?.vault).toBe("shortn-prod-kv");
    expect(secret?.value).toBe("sk_live_aaa");
    expect(secret?.sha256).toBe(sha256("sk_live_aaa"));
    expect(secret?.source).toBe("env-literal");
    expect(plan.settings).toEqual([
      {
        targetId: TARGET_WEB,
        group: "shortn-prod",
        site: "shortn-web",
        key: "STRIPE_SECRET_KEY",
        vault: "shortn-prod-kv",
        secret: secret?.name ?? "",
      },
    ]);
    expect(plan.collapsed).toBe(0);
  });

  test("every planned vault and secret name is valid on the wire", () => {
    const plan = planVaultImport(
      [
        literal({ key: "STRIPE_SECRET_KEY" }),
        literal({ key: "NEXT_PUBLIC__WEIRD__KEY_9", value: "v2" }),
        literal({ key: "A", value: "v3" }),
      ],
      [fixed({})],
    );
    for (const secret of plan.secrets) {
      expect(resourceNameSchema.safeParse(secret.vault).success).toBe(true);
      expect(secretNameSchema.safeParse(secret.name).success).toBe(true);
    }
  });

  test("identical values within a group collapse into one secret shared by both settings", () => {
    const plan = planVaultImport(
      [
        literal({
          targetId: TARGET_WEB,
          site: "shortn-web",
          value: "same-value",
        }),
        literal({
          targetId: TARGET_API,
          site: "shortn-api",
          value: "same-value",
        }),
      ],
      [],
    );
    expect(plan.secrets).toHaveLength(1);
    expect(plan.collapsed).toBe(1);
    expect(plan.settings).toHaveLength(2);
    const name = plan.secrets[0]?.name;
    for (const setting of plan.settings) {
      expect(setting.vault).toBe("shortn-prod-kv");
      expect(setting.secret).toBe(name ?? "");
    }
    expect(plan.secrets[0]?.labels).toHaveLength(2);
  });

  test("identical values under different keys of one site also collapse", () => {
    const plan = planVaultImport(
      [
        literal({ key: "AUTH_SECRET", value: "shared" }),
        literal({ key: "NEXTAUTH_SECRET", value: "shared" }),
      ],
      [],
    );
    expect(plan.secrets).toHaveLength(1);
    expect(plan.collapsed).toBe(1);
    expect(plan.settings.map((setting) => setting.key).sort()).toEqual([
      "AUTH_SECRET",
      "NEXTAUTH_SECRET",
    ]);
  });

  test("different values in one group stay separate secrets with distinct names", () => {
    const plan = planVaultImport(
      [
        literal({ key: "A_KEY", value: "one" }),
        literal({ key: "B_KEY", value: "two" }),
      ],
      [],
    );
    expect(plan.secrets).toHaveLength(2);
    expect(new Set(plan.secrets.map((secret) => secret.name)).size).toBe(2);
    expect(plan.collapsed).toBe(0);
  });

  test("the same key with different values on two sites of a group does not collide on a name", () => {
    const plan = planVaultImport(
      [
        literal({
          targetId: TARGET_WEB,
          site: "shortn-web",
          value: "web-value",
        }),
        literal({
          targetId: TARGET_API,
          site: "shortn-api",
          value: "api-value",
        }),
      ],
      [],
    );
    expect(plan.secrets).toHaveLength(2);
    expect(new Set(plan.secrets.map((secret) => secret.name)).size).toBe(2);
    const byTarget = new Map(
      plan.settings.map((setting) => [setting.targetId, setting.secret]),
    );
    const valueOf = (name: string | undefined) =>
      plan.secrets.find((secret) => secret.name === name)?.value;
    expect(valueOf(byTarget.get(TARGET_WEB))).toBe("web-value");
    expect(valueOf(byTarget.get(TARGET_API))).toBe("api-value");
  });

  test("the same value in two groups is two secrets, reported as a cross-group duplicate", () => {
    const plan = planVaultImport(
      [
        literal({ group: "shortn-prod", value: "everywhere" }),
        literal({
          targetId: TARGET_OTHER,
          group: "macros-prod",
          site: "macros-web",
          value: "everywhere",
        }),
      ],
      [],
    );
    expect(plan.secrets).toHaveLength(2);
    expect(plan.secrets.map((secret) => secret.vault).sort()).toEqual([
      "macros-prod-kv",
      "shortn-prod-kv",
    ]);
    expect(plan.collapsed).toBe(0);
    expect(plan.crossGroupDuplicates).toBe(1);
  });

  test("a key with several scoped rows on one site is skipped and gets no setting", () => {
    const plan = planVaultImport(
      [
        literal({ key: "SCOPED", value: "production-value" }),
        literal({ key: "SCOPED", value: "preview-value" }),
        literal({ key: "OTHER", value: "fine" }),
      ],
      [],
    );
    expect(plan.skipped.length).toBeGreaterThan(0);
    expect([...new Set(plan.skipped.map((skip) => skip.label))]).toEqual([
      "shortn-web/SCOPED",
    ]);
    expect(plan.settings.map((setting) => setting.key)).toEqual(["OTHER"]);
    expect(
      plan.secrets.some(
        (secret) =>
          secret.value === "production-value" ||
          secret.value === "preview-value",
      ),
    ).toBe(false);
  });

  test("a fixed credential keeps its name, group vault, source and managedBy", () => {
    const input = fixed({});
    const plan = planVaultImport([], [input]);
    expect(plan.secrets).toHaveLength(1);
    const [secret] = plan.secrets;
    expect(secret?.name).toBe("shortn-db-password");
    expect(secret?.vault).toBe("shortn-prod-kv");
    expect(secret?.source).toBe("resource-password");
    expect(secret?.managedBy).toBe(input.managedBy);
    expect(secret?.sha256).toBe(sha256("pg-password-1"));
    expect(plan.settings).toEqual([]);
  });

  test("labels and skip reasons never carry a value", () => {
    const plan = planVaultImport(
      [
        literal({ key: "A_KEY", value: "label-leak-check-1" }),
        literal({ key: "DUP", value: "label-leak-check-2" }),
        literal({ key: "DUP", value: "label-leak-check-3" }),
      ],
      [fixed({ value: "label-leak-check-4" })],
    );
    const text = JSON.stringify({
      labels: plan.secrets.map((secret) => secret.labels),
      skipped: plan.skipped,
      settings: plan.settings,
    });
    expect(text.includes("label-leak-check")).toBe(false);
  });

  test("the collapse does not depend on the HMAC key or the input order", () => {
    const literals = [
      literal({
        targetId: TARGET_WEB,
        site: "shortn-web",
        key: "K1",
        value: "x",
      }),
      literal({
        targetId: TARGET_API,
        site: "shortn-api",
        key: "K2",
        value: "x",
      }),
      literal({
        targetId: TARGET_API,
        site: "shortn-api",
        key: "K3",
        value: "y",
      }),
    ];
    const summary = (key: Buffer, input: readonly EnvLiteralInput[]) => {
      const plan = planVaultImport(input, [], key);
      return {
        secrets: plan.secrets.map((secret) => secret.sha256).sort(),
        collapsed: plan.collapsed,
      };
    };
    const expected = {
      secrets: [sha256("x"), sha256("y")].sort(),
      collapsed: 1,
    };
    expect(summary(randomBytes(32), literals)).toEqual(expected);
    expect(summary(randomBytes(32), [...literals].reverse())).toEqual(expected);
  });
});
