import { describe, expect, test } from "bun:test";

import {
  formatSettingValue,
  parseSettingValue,
  RESOURCE_REFERENCE_PROPERTIES,
  type SettingValue,
  settingReferences,
} from "./index";

describe("parseSettingValue", () => {
  test("reads @vault(vault/secret) as a vault reference", () => {
    expect(parseSettingValue("@vault(shortn-prod-kv/mongo-uri)")).toEqual({
      kind: "vault",
      vault: "shortn-prod-kv",
      secret: "mongo-uri",
    });
  });

  for (const property of RESOURCE_REFERENCE_PROPERTIES) {
    test(`reads @resource(name).${property} as a resource reference`, () => {
      expect(
        parseSettingValue(`@resource(shortn-v2-mongo).${property}`),
      ).toEqual({
        kind: "resource",
        resource: "shortn-v2-mongo",
        property,
      });
    });
  }

  test("lists exactly the seven documented resource properties", () => {
    expect([...RESOURCE_REFERENCE_PROPERTIES].map(String).sort()).toEqual(
      [
        "connectionString",
        "database",
        "host",
        "keyPrefix",
        "password",
        "port",
        "username",
      ].sort(),
    );
  });

  test("treats an unknown resource property as plain text", () => {
    const raw = "@resource(macros-db).bogus";
    expect(parseSettingValue(raw)).toEqual({ kind: "plain", value: raw });
  });

  test("reads ${@resource(x).prop} inside a larger string as a template", () => {
    const raw =
      "postgres://${@resource(macros-db).host}:${@resource(macros-db).port}/app";
    expect(parseSettingValue(raw)).toEqual({ kind: "template", template: raw });
  });

  test("treats a template whose only reference has an unknown property as plain", () => {
    const raw = "x-${@resource(macros-db).bogus}";
    expect(parseSettingValue(raw)).toEqual({ kind: "plain", value: raw });
  });

  test("treats ordinary text as plain", () => {
    expect(parseSettingValue("hello world")).toEqual({
      kind: "plain",
      value: "hello world",
    });
  });

  test("treats the empty string as plain", () => {
    expect(parseSettingValue("")).toEqual({ kind: "plain", value: "" });
  });

  test("treats text that merely contains a vault reference as plain", () => {
    const raw = "see @vault(kv/token) for details";
    expect(parseSettingValue(raw)).toEqual({ kind: "plain", value: raw });
  });

  test("treats text that merely contains a bare resource reference as plain", () => {
    const raw = "uses @resource(macros-db).host today";
    expect(parseSettingValue(raw)).toEqual({ kind: "plain", value: raw });
  });

  test("treats @vault without a vault/secret pair as plain", () => {
    expect(parseSettingValue("@vault(novault)")).toEqual({
      kind: "plain",
      value: "@vault(novault)",
    });
  });
});

describe("settingReferences", () => {
  test("a plain value references nothing", () => {
    expect(settingReferences({ kind: "plain", value: "x" })).toEqual([]);
  });

  test("a vault value references its own secret", () => {
    const value: SettingValue = { kind: "vault", vault: "kv", secret: "token" };
    expect(settingReferences(value)).toEqual([value]);
  });

  test("a resource value references its own resource property", () => {
    const value: SettingValue = {
      kind: "resource",
      resource: "db",
      property: "password",
    };
    expect(settingReferences(value)).toEqual([value]);
  });

  test("a template lists every resource reference it embeds", () => {
    const value = parseSettingValue(
      "postgres://${@resource(macros-db).username}@${@resource(macros-db).host}:${@resource(other-db).port}/app",
    );
    const expected = [
      { kind: "resource", resource: "macros-db", property: "username" },
      { kind: "resource", resource: "macros-db", property: "host" },
      { kind: "resource", resource: "other-db", property: "port" },
    ];
    const references = settingReferences(value);
    expect(references).toHaveLength(expected.length);
    expect(references).toEqual(expect.arrayContaining(expected));
  });
});

describe("formatSettingValue", () => {
  // Inferred invariant: the formatter is the parser's inverse.
  test("round-trips every kind of value through parse then format", () => {
    for (const raw of [
      "plain text",
      "@vault(shortn-prod-kv/mongo-uri)",
      "@resource(macros-db).connectionString",
      "redis://${@resource(cache).host}:${@resource(cache).port}",
    ]) {
      expect(formatSettingValue(parseSettingValue(raw))).toBe(raw);
    }
  });
});
