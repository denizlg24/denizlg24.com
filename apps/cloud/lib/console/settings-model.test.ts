import { describe, expect, test } from "bun:test";

import {
  formatSettingValue,
  parseSettingValue,
  type SettingValue,
} from "@repo/schemas/platform";

import {
  type ReferenceTargets,
  resolveReferences,
  rowsFromValues,
  SETTING_NAME_PATTERN,
  type SettingRow,
  settingChanges,
  settingPathsTo,
  siteSettingsId,
  validateSettingName,
  validateSettingValue,
  valuesFromRows,
} from "./settings-model";
import { idOf } from "./test-fixtures";

const TEMPLATE = "${@resource(db).host}:${@resource(db).port}";

const plain = (value: string): SettingValue => ({ kind: "plain", value });
const vaultRef = (vault: string, secret: string): SettingValue => ({
  kind: "vault",
  vault,
  secret,
});
const dbUrl: SettingValue = {
  kind: "resource",
  resource: "db",
  property: "connectionString",
};
const dbHost: SettingValue = {
  kind: "resource",
  resource: "db",
  property: "host",
};
const template = (text: string): SettingValue => ({
  kind: "template",
  template: text,
});

function row(
  name: string,
  raw: string,
  overrides: Partial<SettingRow> = {},
): SettingRow {
  return {
    key: name,
    original: name,
    name,
    raw,
    removed: false,
    ...overrides,
  };
}

const KV_JWT_ID = idOf("shared-prod", "Deniz.KeyVault/vaults/secrets", [
  "kv",
  "jwt",
]);
const KV_MONGO_ID = idOf("shared-prod", "Deniz.KeyVault/vaults/secrets", [
  "kv",
  "mongo",
]);
const DB_ID = idOf("shortn-prod", "Deniz.Data/postgresDatabases", ["db"]);
const OTHER_DB_ID = idOf("other-prod", "Deniz.Data/postgresDatabases", ["db"]);
const CACHE_OTHER_ID = idOf("other-prod", "Deniz.Data/redisCaches", ["cache"]);

const targets: ReferenceTargets = {
  secrets: [
    { vault: "kv", secret: "jwt", id: KV_JWT_ID },
    { vault: "kv", secret: "mongo", id: KV_MONGO_ID },
  ],
  resources: [
    { name: "db", group: "other-prod", id: OTHER_DB_ID },
    { name: "db", group: "shortn-prod", id: DB_ID },
    { name: "cache", group: "other-prod", id: CACHE_OTHER_ID },
  ],
};

describe("SETTING_NAME_PATTERN", () => {
  test("is ^[A-Za-z_][A-Za-z0-9_]*$", () => {
    expect(SETTING_NAME_PATTERN.source).toBe("^[A-Za-z_][A-Za-z0-9_]*$");
  });

  test.each(["A", "_", "NODE_ENV", "a1", "_PRIVATE_2", "mixedCase"])(
    "accepts %s",
    (name) => {
      expect(SETTING_NAME_PATTERN.test(name)).toBe(true);
    },
  );

  test.each(["", "1A", "A-B", "A B", "A.B", "É"])("refuses %p", (name) => {
    expect(SETTING_NAME_PATTERN.test(name)).toBe(false);
  });
});

describe("rowsFromValues", () => {
  test("gives one row per name, sorted by name", () => {
    const rows = rowsFromValues({
      NODE_ENV: plain("production"),
      API_KEY: vaultRef("kv", "jwt"),
      DATABASE_URL: dbUrl,
    });
    expect(rows.map((r) => r.name)).toEqual([
      "API_KEY",
      "DATABASE_URL",
      "NODE_ENV",
    ]);
  });

  test("each row's key and original are its name, and it is not removed", () => {
    const rows = rowsFromValues({ B: plain("2"), A: plain("1") });
    for (const r of rows) {
      expect(r.key).toBe(r.name);
      expect(r.original).toBe(r.name);
      expect(r.removed).toBe(false);
    }
  });

  test("raw is the formatted value", () => {
    const rows = rowsFromValues({
      NODE_ENV: plain("production"),
      API_KEY: vaultRef("kv", "jwt"),
      DATABASE_URL: dbUrl,
      HOSTPORT: template(TEMPLATE),
    });
    expect(rows).toEqual([
      row("API_KEY", "@vault(kv/jwt)"),
      row("DATABASE_URL", "@resource(db).connectionString"),
      row("HOSTPORT", formatSettingValue(template(TEMPLATE))),
      row("NODE_ENV", "production"),
    ]);
  });

  test("no values give no rows", () => {
    expect(rowsFromValues({})).toEqual([]);
  });
});

describe("validateSettingName", () => {
  const rows = [
    row("NODE_ENV", "production"),
    row("API_KEY", "x"),
    row("OLD_NAME", "y", { removed: true }),
    row("FRESH", "z", { key: "new-1", original: null }),
  ];

  test("an empty name is Required", () => {
    expect(validateSettingName("", rows, "new-2")).toBe("Required");
  });

  test.each(["1ABC", "A-B", "A B", "A.B"])(
    "%p does not match the pattern",
    (name) => {
      expect(validateSettingName(name, rows, "new-2")).toBe(
        "Letters, digits and _",
      );
    },
  );

  test("another live row with the same name is Already set", () => {
    expect(validateSettingName("NODE_ENV", rows, "new-2")).toBe("Already set");
    expect(validateSettingName("FRESH", rows, "API_KEY")).toBe("Already set");
  });

  test("the row's own name is not a duplicate of itself", () => {
    expect(validateSettingName("NODE_ENV", rows, "NODE_ENV")).toBeNull();
    expect(validateSettingName("FRESH", rows, "new-1")).toBeNull();
  });

  test("a removed row's name is free", () => {
    expect(validateSettingName("OLD_NAME", rows, "new-2")).toBeNull();
  });

  test("a valid, unused name is null", () => {
    expect(validateSettingName("_UNUSED_2", rows, "new-2")).toBeNull();
  });
});

describe("validateSettingValue", () => {
  test.each(["@vault(kv)", "@vault(", "@vault(kv/jwt", "@vault()"])(
    "%p starts like a vault reference but does not parse",
    (raw) => {
      expect(parseSettingValue(raw).kind).not.toBe("vault");
      expect(validateSettingValue(raw)).toBe("Expected @vault(vault/secret)");
    },
  );

  test.each([
    "@resource(db)",
    "@resource(",
    "@resource(db).",
    "@resource(db).bogus",
  ])("%p starts like a resource reference but does not parse", (raw) => {
    expect(parseSettingValue(raw).kind).not.toBe("resource");
    expect(validateSettingValue(raw)).toBe("Expected @resource(name).property");
  });

  test.each([
    "@vault(kv/jwt)",
    "@resource(db).connectionString",
    "@resource(db).host",
    TEMPLATE,
  ])("the reference %p is valid", (raw) => {
    expect(validateSettingValue(raw)).toBeNull();
  });

  test.each(["", "production", "hello world", "user@example.com", "@other"])(
    "the plain value %p is valid",
    (raw) => {
      expect(validateSettingValue(raw)).toBeNull();
    },
  );
});

describe("valuesFromRows", () => {
  test("maps each live row's name to its parsed value", () => {
    expect(
      valuesFromRows([
        row("NODE_ENV", "production"),
        row("API_KEY", "@vault(kv/jwt)"),
        row("DATABASE_URL", "@resource(db).connectionString"),
        row("HOSTPORT", TEMPLATE),
      ]),
    ).toEqual({
      NODE_ENV: plain("production"),
      API_KEY: vaultRef("kv", "jwt"),
      DATABASE_URL: dbUrl,
      HOSTPORT: parseSettingValue(TEMPLATE),
    });
  });

  test("leaves removed rows out", () => {
    expect(
      valuesFromRows([row("KEEP", "1"), row("DROP", "2", { removed: true })]),
    ).toEqual({ KEEP: plain("1") });
  });

  test("uses the current name of a renamed row", () => {
    expect(
      valuesFromRows([row("NEW_NAME", "1", { key: "OLD", original: "OLD" })]),
    ).toEqual({ NEW_NAME: plain("1") });
  });

  test("an empty value is a plain empty string", () => {
    expect(valuesFromRows([row("EMPTY", "")])).toEqual({ EMPTY: plain("") });
  });
});

describe("settingChanges", () => {
  const saved: Record<string, SettingValue> = {
    NODE_ENV: plain("production"),
    API_KEY: vaultRef("kv", "jwt"),
    LEGACY: plain("yes"),
  };

  test("no edits give no changes", () => {
    expect(settingChanges(saved, rowsFromValues(saved))).toEqual([]);
  });

  test("adds, changes and removes, sorted by name, with formatted texts", () => {
    const rows = [
      row("API_KEY", "@vault(kv/mongo)"),
      row("LEGACY", "yes", { removed: true }),
      row("NODE_ENV", "production"),
      row("DATABASE_URL", "@resource(db).connectionString", {
        key: "new-1",
        original: null,
      }),
    ];
    expect(settingChanges(saved, rows)).toEqual([
      {
        kind: "change",
        name: "API_KEY",
        before: "@vault(kv/jwt)",
        after: "@vault(kv/mongo)",
      },
      {
        kind: "add",
        name: "DATABASE_URL",
        before: null,
        after: "@resource(db).connectionString",
      },
      { kind: "remove", name: "LEGACY", before: "yes", after: null },
    ]);
  });

  test("a rename is a remove of the old name and an add of the new one", () => {
    const rows = [
      row("API_KEY", "@vault(kv/jwt)"),
      row("LEGACY", "yes"),
      row("ENVIRONMENT", "production", {
        key: "NODE_ENV",
        original: "NODE_ENV",
      }),
    ];
    expect(settingChanges(saved, rows)).toEqual([
      { kind: "add", name: "ENVIRONMENT", before: null, after: "production" },
      { kind: "remove", name: "NODE_ENV", before: "production", after: null },
    ]);
  });

  test("a new row that is removed again changes nothing", () => {
    const rows = [
      ...rowsFromValues(saved),
      row("TEMP", "1", { key: "new-1", original: null, removed: true }),
    ];
    expect(settingChanges(saved, rows)).toEqual([]);
  });

  test("changing a plain value to a reference is a change", () => {
    const rows = [
      row("API_KEY", "@vault(kv/jwt)"),
      row("LEGACY", "yes"),
      row("NODE_ENV", "@resource(db).host"),
    ];
    expect(settingChanges(saved, rows)).toEqual([
      {
        kind: "change",
        name: "NODE_ENV",
        before: "production",
        after: "@resource(db).host",
      },
    ]);
  });
});

function byLabel<T extends { label: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    a.label < b.label ? -1 : a.label > b.label ? 1 : 0,
  );
}

describe("resolveReferences", () => {
  test("a plain value has no references", () => {
    expect(resolveReferences(plain("x"), "shortn-prod", targets)).toEqual([]);
  });

  test("a vault reference resolves by vault and secret name, in any group", () => {
    expect(
      resolveReferences(vaultRef("kv", "jwt"), "shortn-prod", targets),
    ).toEqual([
      {
        reference: { kind: "vault", vault: "kv", secret: "jwt" },
        label: "kv/jwt",
        targetId: KV_JWT_ID,
      },
    ]);
  });

  test("an unknown vault secret is unresolved", () => {
    expect(
      resolveReferences(vaultRef("kv", "missing"), "shortn-prod", targets),
    ).toEqual([
      {
        reference: { kind: "vault", vault: "kv", secret: "missing" },
        label: "kv/missing",
        targetId: null,
      },
    ]);
  });

  test("a resource reference resolves to the data resource in the site's group", () => {
    expect(resolveReferences(dbUrl, "shortn-prod", targets)).toEqual([
      {
        reference: {
          kind: "resource",
          resource: "db",
          property: "connectionString",
        },
        label: "db.connectionString",
        targetId: DB_ID,
      },
    ]);
    expect(resolveReferences(dbUrl, "other-prod", targets)).toEqual([
      {
        reference: {
          kind: "resource",
          resource: "db",
          property: "connectionString",
        },
        label: "db.connectionString",
        targetId: OTHER_DB_ID,
      },
    ]);
  });

  test("a resource reference to a name only another group has is unresolved", () => {
    const cacheHost: SettingValue = {
      kind: "resource",
      resource: "cache",
      property: "host",
    };
    expect(resolveReferences(cacheHost, "shortn-prod", targets)).toEqual([
      {
        reference: { kind: "resource", resource: "cache", property: "host" },
        label: "cache.host",
        targetId: null,
      },
    ]);
  });

  test("a template gives one entry per reference it contains", () => {
    const value = template(
      "${@resource(db).host}:${@resource(db).port}/${@resource(cache).host}",
    );
    expect(value).toEqual(
      parseSettingValue(
        "${@resource(db).host}:${@resource(db).port}/${@resource(cache).host}",
      ),
    );
    expect(byLabel(resolveReferences(value, "shortn-prod", targets))).toEqual([
      {
        reference: { kind: "resource", resource: "cache", property: "host" },
        label: "cache.host",
        targetId: null,
      },
      {
        reference: { kind: "resource", resource: "db", property: "host" },
        label: "db.host",
        targetId: DB_ID,
      },
      {
        reference: { kind: "resource", resource: "db", property: "port" },
        label: "db.port",
        targetId: DB_ID,
      },
    ]);
  });
});

describe("settingPathsTo", () => {
  const values: Record<string, SettingValue> = {
    MONGO_URL: vaultRef("kv", "mongo"),
    DB_URL: dbUrl,
    DB_HOST: dbHost,
    HOSTPORT: parseSettingValue(TEMPLATE),
    JWT: vaultRef("kv", "jwt"),
    TOKEN: vaultRef("kv", "jwt"),
    NODE_ENV: plain("production"),
  };

  test("a vault secret is read as settings.KEY", () => {
    expect(settingPathsTo(values, "shortn-prod", KV_MONGO_ID, targets)).toEqual(
      ["settings.MONGO_URL"],
    );
  });

  test("every setting reading one secret is listed, sorted", () => {
    expect(settingPathsTo(values, "shortn-prod", KV_JWT_ID, targets)).toEqual([
      "settings.JWT",
      "settings.TOKEN",
    ]);
  });

  test("a data resource is read as settings.KEY → property, sorted and de-duplicated", () => {
    const withDuplicate: Record<string, SettingValue> = {
      ...values,
      HOSTS: parseSettingValue("${@resource(db).host},${@resource(db).host}"),
    };
    expect(
      settingPathsTo(withDuplicate, "shortn-prod", DB_ID, targets),
    ).toEqual([
      "settings.DB_HOST → host",
      "settings.DB_URL → connectionString",
      "settings.HOSTPORT → host",
      "settings.HOSTPORT → port",
      "settings.HOSTS → host",
    ]);
  });

  test("a same-named resource in another group is not read by this site's settings", () => {
    expect(settingPathsTo(values, "shortn-prod", OTHER_DB_ID, targets)).toEqual(
      [],
    );
  });

  test("a target nothing reads gives no paths", () => {
    expect(settingPathsTo(values, "shortn-prod", "/nothing", targets)).toEqual(
      [],
    );
  });
});

describe("siteSettingsId", () => {
  test("is the site's settings/default child id", () => {
    expect(
      siteSettingsId({ group: "shortn-prod", names: ["shortn-api"] }),
    ).toBe(
      "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-api/settings/default",
    );
  });
});
