import { describe, expect, test } from "bun:test";

import type { ParsedResourceId } from "@repo/schemas/platform";

import { topLevelId, topLevelOf } from "./kinds";

const VAULT_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.KeyVault/vaults/shortn-kv";
const SECRET_ID = `${VAULT_ID}/secrets/jwt`;
const KEY_ID = `${VAULT_ID}/keys/signing`;
const SITE_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-web";

describe("topLevelId", () => {
  test("a secret maps to its vault", () => {
    expect(topLevelId(SECRET_ID)).toBe(VAULT_ID);
  });

  test("a vault key maps to its vault", () => {
    expect(topLevelId(KEY_ID)).toBe(VAULT_ID);
  });

  test("site children map to their site", () => {
    expect(topLevelId(`${SITE_ID}/slots/staging`)).toBe(SITE_ID);
    expect(topLevelId(`${SITE_ID}/domains/shortn.dev`)).toBe(SITE_ID);
  });

  test("a meili source maps to its index", () => {
    const index =
      "/resourceGroups/search/providers/Deniz.Search/meiliIndexes/films";
    expect(topLevelId(`${index}/sources/mongo-films`)).toBe(index);
  });

  test("a top-level id maps to itself", () => {
    expect(topLevelId(VAULT_ID)).toBe(VAULT_ID);
    expect(topLevelId(SITE_ID)).toBe(SITE_ID);
  });

  test.each([
    ["empty string", ""],
    ["group id", "/resourceGroups/shortn-prod"],
    [
      "unknown provider",
      "/resourceGroups/shortn-prod/providers/Deniz.Foo/vaults/kv",
    ],
    ["dangling child type", `${VAULT_ID}/secrets`],
    ["unknown child type", `${VAULT_ID}/certificates/tls`],
  ])("returns null for a malformed id (%s)", (_label, id) => {
    expect(topLevelId(id)).toBeNull();
  });
});

describe("topLevelOf", () => {
  test("walks a secret up to its vault", () => {
    expect(
      topLevelOf({
        group: "shortn-prod",
        type: "Deniz.KeyVault/vaults/secrets",
        names: ["shortn-kv", "jwt"],
      }),
    ).toEqual({
      group: "shortn-prod",
      type: "Deniz.KeyVault/vaults",
      names: ["shortn-kv"],
    });
  });

  test("walks a slot up to its site", () => {
    expect(
      topLevelOf({
        group: "web",
        type: "Deniz.Web/sites/slots",
        names: ["site-a", "preview"],
      }),
    ).toEqual({ group: "web", type: "Deniz.Web/sites", names: ["site-a"] });
  });

  test("leaves a top-level resource as it is", () => {
    const parsed: ParsedResourceId = {
      group: "data",
      type: "Deniz.Data/postgresDatabases",
      names: ["main-db"],
    };
    expect(topLevelOf(parsed)).toEqual(parsed);
  });
});
