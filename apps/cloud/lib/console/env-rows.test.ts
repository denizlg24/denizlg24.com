import { describe, expect, test } from "bun:test";

import {
  applySuggestion,
  CREATE_ONLY_VAULT,
  type EnvRow,
  envNameFor,
  envRowIssues,
  envValues,
  isBlankRow,
  isDotenvPaste,
  mergeDotenvPaste,
  type VaultSecretRef,
  type VaultSuggestion,
  vaultSuggestions,
} from "./env-rows";

function row(key: string, name: string, raw: string): EnvRow {
  return { key, name, raw };
}

const newKey = (name: string) => `new:${name}`;

function view(rows: readonly EnvRow[]): [string, string, string][] {
  return rows.map((r) => [r.key, r.name, r.raw]);
}

describe("isBlankRow", () => {
  test("a whitespace-only name with an empty value is blank", () => {
    expect(isBlankRow(row("a", "", ""))).toBe(true);
    expect(isBlankRow(row("a", "   ", ""))).toBe(true);
  });

  test("a row with a name or a value is not blank", () => {
    expect(isBlankRow(row("a", "X", ""))).toBe(false);
    expect(isBlankRow(row("a", "", "x"))).toBe(false);
    expect(isBlankRow(row("a", "  ", " "))).toBe(false);
  });
});

describe("isDotenvPaste", () => {
  test("a bare name is not a paste", () => {
    expect(isDotenvPaste("API_KEY")).toBe(false);
  });

  test("one assignment is a paste", () => {
    expect(isDotenvPaste("A=1")).toBe(true);
  });

  test("several assignments are a paste", () => {
    expect(isDotenvPaste("A=1\nB=2")).toBe(true);
  });

  test("an exported assignment is a paste", () => {
    expect(isDotenvPaste("export A=1")).toBe(true);
  });

  test("text without = is not a paste", () => {
    expect(isDotenvPaste("")).toBe(false);
    expect(isDotenvPaste("# just a comment")).toBe(false);
    expect(isDotenvPaste("one\ntwo")).toBe(false);
  });
});

describe("mergeDotenvPaste", () => {
  const rows: EnvRow[] = [
    row("k1", "API_URL", "https://old.example.com"),
    row("k2", "", ""),
    row("k3", "DEBUG", "1"),
  ];
  const text = [
    "# comment",
    "API_URL=https://new.example.com",
    "export TOKEN=abc",
    "not a line",
    "NEW=1",
    "1BAD=x",
    "NEW=2",
  ].join("\n");

  test("drops blank rows, updates in place and appends new names in paste order", () => {
    expect(view(mergeDotenvPaste(rows, text, newKey).rows)).toEqual([
      ["k1", "API_URL", "https://new.example.com"],
      ["k3", "DEBUG", "1"],
      ["new:TOKEN", "TOKEN", "abc"],
      ["new:NEW", "NEW", "2"],
    ]);
  });

  test("reports added and updated names", () => {
    const merged = mergeDotenvPaste(rows, text, newKey);
    expect(merged.added).toEqual(["TOKEN", "NEW"]);
    expect(merged.updated).toEqual(["API_URL"]);
  });

  test("reports non-POSIX names with their 1-indexed line and leaves them out of rows", () => {
    const merged = mergeDotenvPaste(rows, text, newKey);
    expect(merged.invalid).toEqual([{ name: "1BAD", line: 6 }]);
    expect(merged.rows.some((r) => r.name === "1BAD")).toBe(false);
  });

  test("reports lines that are neither comments nor assignments, 1-indexed", () => {
    expect(mergeDotenvPaste(rows, text, newKey).skippedLines).toEqual([4]);
  });

  test("invalid names are sorted by line", () => {
    const merged = mergeDotenvPaste(
      [],
      ["9X=1", "OK=1", "A-B=2", "has space=3"].join("\n"),
      newKey,
    );
    expect(merged.invalid.map((i) => i.line)).toEqual([1, 3, 4]);
    expect(merged.invalid.map((i) => i.name)).toEqual([
      "9X",
      "A-B",
      "has space",
    ]);
    expect(view(merged.rows)).toEqual([["new:OK", "OK", "1"]]);
  });

  test("a name repeated in the paste keeps its last value at the position of its first occurrence", () => {
    const merged = mergeDotenvPaste([], "A=1\nB=2\nA=3", newKey);
    expect(view(merged.rows)).toEqual([
      ["new:A", "A", "3"],
      ["new:B", "B", "2"],
    ]);
    expect([...merged.added].sort()).toEqual(["A", "B"]);
  });

  test("an existing row keeps its key and position when the paste repeats its name", () => {
    const merged = mergeDotenvPaste(
      [row("k1", "A", "old"), row("k2", "B", "b")],
      "A=1\nA=2",
      newKey,
    );
    expect(view(merged.rows)).toEqual([
      ["k1", "A", "2"],
      ["k2", "B", "b"],
    ]);
    expect(merged.added).toEqual([]);
  });

  test("comments are neither rows nor skipped lines", () => {
    const merged = mergeDotenvPaste([], "# a\nA=1\n# b", newKey);
    expect(view(merged.rows)).toEqual([["new:A", "A", "1"]]);
    expect(merged.skippedLines).toEqual([]);
    expect(merged.invalid).toEqual([]);
  });

  test("keys new rows with newKey", () => {
    const seen: string[] = [];
    const merged = mergeDotenvPaste([], "X=1\nY=2", (name, index) => {
      seen.push(name);
      return `${name}-${index}`;
    });
    expect([...seen].sort()).toEqual(["X", "Y"]);
    for (const r of merged.rows)
      expect(r.key.startsWith(`${r.name}-`)).toBe(true);
  });

  test("does not mutate the input rows", () => {
    const input: EnvRow[] = [row("k1", "API_URL", "old"), row("k2", "", "")];
    const snapshot = structuredClone(input);
    mergeDotenvPaste(input, "API_URL=new\nB=2", newKey);
    expect(input).toEqual(snapshot);
  });
});

describe("envRowIssues", () => {
  test("blank rows have no issues", () => {
    expect(envRowIssues([row("a", "", ""), row("b", "   ", "")])).toEqual({});
  });

  test("valid rows have no entry", () => {
    expect(
      envRowIssues([
        row("a", "API_URL", "https://x"),
        row("b", "_private", "1"),
        row("c", "JWT", "@vault(kv/jwt-secret)"),
      ]),
    ).toEqual({});
  });

  test("a value without a name needs one", () => {
    expect(envRowIssues([row("a", "", "x")])).toEqual({
      a: { name: "Required" },
    });
  });

  test.each(["1BAD", "A-B", "has space", "É"])(
    "%s is not a POSIX variable name",
    (name) => {
      expect(envRowIssues([row("a", name, "x")])).toEqual({
        a: { name: "Letters, digits and _" },
      });
    },
  );

  test("every row sharing a name is marked repeated", () => {
    const issues = envRowIssues([
      row("a", "DUP", "1"),
      row("b", "OK", "2"),
      row("c", "DUP", "3"),
      row("d", "", ""),
    ]);
    expect(issues).toEqual({
      a: { name: "Repeated" },
      c: { name: "Repeated" },
    });
  });

  test("an unparseable vault reference names the vault form", () => {
    expect(envRowIssues([row("a", "V", "@vault(kv")])).toEqual({
      a: { value: "Expected @vault(vault/secret)" },
    });
    expect(envRowIssues([row("a", "V", "@vault(kv)")])).toEqual({
      a: { value: "Expected @vault(vault/secret)" },
    });
  });

  test("an unparseable resource reference names the resource form", () => {
    expect(envRowIssues([row("a", "R", "@resource(db")])).toEqual({
      a: { value: "Expected @resource(name).property" },
    });
    expect(envRowIssues([row("a", "R", "@resource(db).nope")])).toEqual({
      a: { value: "Expected @resource(name).property" },
    });
  });

  test("a valid resource reference is refused on create", () => {
    expect(envRowIssues([row("a", "DB", "@resource(db-main).host")])).toEqual({
      a: { value: CREATE_ONLY_VAULT },
    });
  });

  test("a template reference is refused on create", () => {
    const issue = envRowIssues([
      row("a", "DB_HOST", "${@resource(db-main).host}:5432"),
    ]).a;
    expect(issue).toEqual({ value: CREATE_ONLY_VAULT });
  });

  test("a row can carry a name issue and a value issue together", () => {
    const issue = envRowIssues([row("a", "1BAD", "@vault(kv")]).a;
    expect(issue).toEqual({
      name: "Letters, digits and _",
      value: "Expected @vault(vault/secret)",
    });
  });
});

describe("envValues", () => {
  test("parses each non-blank row's value by name", () => {
    expect(
      envValues([
        row("a", "", ""),
        row("b", "JWT", "@vault(kv/jwt-secret)"),
        row("c", "MODE", "production"),
      ]),
    ).toEqual({
      JWT: { kind: "vault", vault: "kv", secret: "jwt-secret" },
      MODE: { kind: "plain", value: "production" },
    });
  });

  test("no rows give an empty document", () => {
    expect(envValues([])).toEqual({});
    expect(envValues([row("a", " ", "")])).toEqual({});
  });

  test("a row named __proto__ is an own key carrying its value", () => {
    const values = envValues([row("a", "__proto__", "polluted")]);
    expect(Object.keys(values)).toEqual(["__proto__"]);
    expect(Object.getOwnPropertyDescriptor(values, "__proto__")?.value).toEqual(
      { kind: "plain", value: "polluted" },
    );
  });

  test("a __proto__ row sits beside the other names and blank rows are still omitted", () => {
    const values = envValues([
      row("a", "", ""),
      row("b", "MODE", "production"),
      row("c", "__proto__", "x"),
      row("d", "  ", ""),
      row("e", "PORT", "3000"),
    ]);
    expect(Object.keys(values).sort()).toEqual(["MODE", "PORT", "__proto__"]);
    expect(Object.getOwnPropertyDescriptor(values, "__proto__")?.value).toEqual(
      { kind: "plain", value: "x" },
    );
    expect(Object.getOwnPropertyDescriptor(values, "MODE")?.value).toEqual({
      kind: "plain",
      value: "production",
    });
  });

  test("a __proto__ row does not leak its value onto plain objects", () => {
    envValues([row("a", "__proto__", "x")]);
    const probe: Record<string, unknown> = {};
    expect(probe.kind).toBeUndefined();
    expect(probe.value).toBeUndefined();
  });
});

describe("envNameFor", () => {
  test.each([
    ["jwt-signing-key", "JWT_SIGNING_KEY"],
    ["jwt-secret", "JWT_SECRET"],
    ["stripe", "STRIPE"],
    ["db--pass", "DB_PASS"],
    ["api.key/v2", "API_KEY_V2"],
    ["a-_-b", "A___B"],
    ["key-", "KEY_"],
  ])("%s becomes %s", (secret, expected) => {
    expect(envNameFor(secret)).toBe(expected);
  });

  test("a result starting with a digit gets a leading _", () => {
    expect(envNameFor("2fa-seed")).toBe("_2FA_SEED");
    expect(envNameFor("1")).toBe("_1");
  });

  test("the result is always a POSIX variable name for a secret name", () => {
    for (const secret of ["jwt-secret", "2fa-seed", "db-pass-2", "x"]) {
      expect(envNameFor(secret)).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    }
  });
});

const DB_OWNER =
  "/resourceGroups/shortn-prod/providers/Deniz.Data/postgresDatabases/shortn-db";
const CACHE_OWNER =
  "/resourceGroups/shortn-prod/providers/Deniz.Data/redisCaches/shortn-cache";

function ref(
  vault: string,
  secret: string,
  managedBy: string | null = null,
): VaultSecretRef {
  return { vault, secret, managedBy };
}

function suggestion(
  vault: string,
  secret: string,
  managedBy: string | null = null,
): VaultSuggestion {
  return {
    vault,
    secret,
    managedBy,
    name: envNameFor(secret),
    raw: `@vault(${vault}/${secret})`,
  };
}

describe("vaultSuggestions", () => {
  const secrets = [
    ref("shortn-kv", "stripe-key"),
    ref("app-kv", "jwt-secret"),
    ref("zeta-kv", "cache-password", CACHE_OWNER),
    ref("app-kv", "session"),
    ref("shortn-kv", "db-password", DB_OWNER),
    ref("app-kv", "api-token"),
  ];

  test("owned secrets come first, then by vault name, then by secret name", () => {
    expect(
      vaultSuggestions(secrets, []).map((s) => `${s.vault}/${s.secret}`),
    ).toEqual([
      "shortn-kv/db-password",
      "zeta-kv/cache-password",
      "app-kv/api-token",
      "app-kv/jwt-secret",
      "app-kv/session",
      "shortn-kv/stripe-key",
    ]);
  });

  test("drops secrets a row already uses as its value", () => {
    const rows = [
      row("k1", "TOKEN", "@vault(app-kv/api-token)"),
      row("k2", "DATABASE_PASSWORD", "@vault(shortn-kv/db-password)"),
      row("k3", "MODE", "production"),
    ];
    expect(
      vaultSuggestions(secrets, rows).map((s) => `${s.vault}/${s.secret}`),
    ).toEqual([
      "zeta-kv/cache-password",
      "app-kv/jwt-secret",
      "app-kv/session",
      "shortn-kv/stripe-key",
    ]);
  });

  test("a secret of the same name in another vault is still suggested", () => {
    const rows = [row("k1", "JWT_SECRET", "@vault(other-kv/jwt-secret)")];
    expect(
      vaultSuggestions([ref("app-kv", "jwt-secret")], rows).map(
        (s) => `${s.vault}/${s.secret}`,
      ),
    ).toEqual(["app-kv/jwt-secret"]);
  });

  test("each suggestion names the env variable and the vault reference", () => {
    expect(vaultSuggestions([ref("app-kv", "jwt-secret")], [])).toEqual([
      suggestion("app-kv", "jwt-secret"),
    ]);
    expect(
      vaultSuggestions([ref("shortn-kv", "db-password", DB_OWNER)], []),
    ).toEqual([suggestion("shortn-kv", "db-password", DB_OWNER)]);
  });

  test("no secrets give no suggestions", () => {
    expect(vaultSuggestions([], [row("k1", "A", "1")])).toEqual([]);
  });
});

describe("applySuggestion", () => {
  const jwt = suggestion("app-kv", "jwt-secret");

  test("appends a new row with the given key when no row has the name", () => {
    expect(
      applySuggestion([row("k1", "MODE", "production")], jwt, "k9"),
    ).toEqual([
      row("k1", "MODE", "production"),
      row("k9", "JWT_SECRET", "@vault(app-kv/jwt-secret)"),
    ]);
  });

  test("repoints the existing row of that name in place", () => {
    expect(
      applySuggestion(
        [row("k1", "JWT_SECRET", "old"), row("k2", "MODE", "production")],
        jwt,
        "k9",
      ),
    ).toEqual([
      row("k1", "JWT_SECRET", "@vault(app-kv/jwt-secret)"),
      row("k2", "MODE", "production"),
    ]);
  });

  test("drops blank rows first", () => {
    expect(
      applySuggestion(
        [
          row("k0", "", ""),
          row("k1", "MODE", "production"),
          row("k2", " ", ""),
        ],
        jwt,
        "k9",
      ),
    ).toEqual([
      row("k1", "MODE", "production"),
      row("k9", "JWT_SECRET", "@vault(app-kv/jwt-secret)"),
    ]);
  });

  test("does not mutate the input rows", () => {
    const input = [row("k0", "", ""), row("k1", "JWT_SECRET", "old")];
    const snapshot = structuredClone(input);
    applySuggestion(input, jwt, "k9");
    expect(input).toEqual(snapshot);
  });
});
