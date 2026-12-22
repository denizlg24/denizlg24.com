import { describe, expect, test } from "bun:test";

import { RESOURCE_TYPES } from "@repo/schemas/platform";

import {
  isTabActive,
  resourceHref,
  resourceIdFromSegments,
  scopeOf,
} from "./routes";
import { idOf } from "./test-fixtures";

const SITE_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-api";
const DOMAIN_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-web/domains/shortn.dev";
const SECRET_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt";

describe("resourceHref", () => {
  test("maps a top-level id onto /g/{group}/{Provider}/{type}/{name}", () => {
    expect(resourceHref(SITE_ID)).toBe(
      "/g/shortn-prod/Deniz.Web/sites/shortn-api",
    );
  });

  test("maps a child id onto the same path with the child type and name appended", () => {
    expect(resourceHref(DOMAIN_ID)).toBe(
      "/g/shortn-prod/Deniz.Web/sites/shortn-web/domains/shortn.dev",
    );
    expect(resourceHref(SECRET_ID)).toBe(
      "/g/shortn-prod/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt",
    );
  });

  test.each([
    ["empty string", ""],
    ["group id only", "/resourceGroups/shortn-prod"],
    [
      "unknown provider",
      "/resourceGroups/shortn-prod/providers/Deniz.Foo/sites/abc",
    ],
    [
      "type without a name",
      "/resourceGroups/shortn-prod/providers/Deniz.Web/sites",
    ],
    [
      "missing providers segment",
      "/resourceGroups/shortn-prod/Deniz.Web/sites/abc",
    ],
    ["a console path", "/g/shortn-prod/Deniz.Web/sites/shortn-api"],
  ])("returns null for %s", (_label, id) => {
    expect(resourceHref(id)).toBeNull();
  });
});

describe("resourceIdFromSegments", () => {
  test("parses a top-level resource's segments", () => {
    expect(
      resourceIdFromSegments("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
      ]),
    ).toEqual({
      group: "shortn-prod",
      type: "Deniz.Web/sites",
      names: ["shortn-api"],
    });
  });

  test("parses a child resource's segments, parent name first", () => {
    expect(
      resourceIdFromSegments("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-web",
        "domains",
        "shortn.dev",
      ]),
    ).toEqual({
      group: "shortn-prod",
      type: "Deniz.Web/sites/domains",
      names: ["shortn-web", "shortn.dev"],
    });
  });

  test.each([
    ["no segments", "shortn-prod", []],
    ["a type with no name", "shortn-prod", ["Deniz.Web", "sites"]],
    ["an unknown provider", "shortn-prod", ["Deniz.Foo", "sites", "abc"]],
    ["an unknown type", "shortn-prod", ["Deniz.Web", "apps", "abc"]],
    [
      "a child type with no child name",
      "shortn-prod",
      ["Deniz.Web", "sites", "abc", "domains"],
    ],
    [
      "an invalid group name",
      "Shortn_Prod",
      ["Deniz.Web", "sites", "shortn-api"],
    ],
  ])("returns null for %s", (_label, group, segments) => {
    expect(resourceIdFromSegments(group, segments)).toBeNull();
  });

  test("inverts resourceHref for an id of every resource type", () => {
    for (const type of RESOURCE_TYPES) {
      const depth = type.split("/").length - 1;
      const names =
        depth === 1 ? ["thing-one"] : ["thing-one", "child.example.com"];
      const id = idOf("grp-a", type, names);
      const href = resourceHref(id);
      expect(href).not.toBeNull();
      const [empty, g, group, ...segments] = (href ?? "").split("/");
      expect(empty).toBe("");
      expect(g).toBe("g");
      expect(resourceIdFromSegments(group ?? "", segments)).toEqual({
        group: "grp-a",
        type,
        names,
      });
    }
  });
});

describe("scopeOf", () => {
  test.each(["/infra", "/infra/disks", "/infra/terminal", "/infra/settings"])(
    "%s is the infra scope",
    (pathname) => {
      expect(scopeOf(pathname)).toEqual({ kind: "infra" });
    },
  );

  test("/g/{group} is the group scope", () => {
    expect(scopeOf("/g/shortn-prod")).toEqual({
      kind: "group",
      group: "shortn-prod",
    });
  });

  test("/g/{group}/activity is the group scope", () => {
    expect(scopeOf("/g/shortn-prod/activity")).toEqual({
      kind: "group",
      group: "shortn-prod",
    });
  });

  test("/g/{group}/{Provider}/… with a valid id is the resource scope", () => {
    expect(scopeOf("/g/shortn-prod/Deniz.Web/sites/shortn-api")).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: {
        group: "shortn-prod",
        type: "Deniz.Web/sites",
        names: ["shortn-api"],
      },
    });
  });

  test("a child resource path is the resource scope with the child id", () => {
    expect(
      scopeOf("/g/shortn-prod/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt"),
    ).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: {
        group: "shortn-prod",
        type: "Deniz.KeyVault/vaults/secrets",
        names: ["shortn-kv", "jwt"],
      },
    });
  });

  test.each([
    "/g/shortn-prod/Deniz.Web/sites",
    "/g/shortn-prod/Deniz.Foo/things/abc",
    "/g/shortn-prod/Deniz.Web/apps/abc",
  ])("%s, an invalid resource id, is unknown", (pathname) => {
    expect(scopeOf(pathname)).toEqual({ kind: "unknown" });
  });

  test.each([
    "/g/Shortn_Prod",
    "/g/x",
    "/g/1abc/activity",
    "/g/BAD/Deniz.Web/sites/abc",
  ])("%s, an invalid group name, is unknown", (pathname) => {
    expect(scopeOf(pathname)).toEqual({ kind: "unknown" });
  });

  test.each(["/", "/groups", "/resources", "/operations", "/activity"])(
    "%s is the platform scope",
    (pathname) => {
      expect(scopeOf(pathname)).toEqual({ kind: "platform" });
    },
  );
});

describe("isTabActive", () => {
  const roots = ["/", "/infra"];

  test("a root tab is active on exactly its own path", () => {
    expect(isTabActive("/", "/", roots)).toBe(true);
    expect(isTabActive("/infra", "/infra", roots)).toBe(true);
  });

  test("a root tab is not active below its path", () => {
    expect(isTabActive("/groups", "/", roots)).toBe(false);
    expect(isTabActive("/infra/disks", "/infra", roots)).toBe(false);
  });

  test("a non-root tab is active on its own path", () => {
    expect(isTabActive("/groups", "/groups", roots)).toBe(true);
    expect(isTabActive("/infra/disks", "/infra/disks", roots)).toBe(true);
  });

  test("a non-root tab is active below its path", () => {
    expect(isTabActive("/groups/new", "/groups", roots)).toBe(true);
    expect(isTabActive("/infra/disks/sda", "/infra/disks", roots)).toBe(true);
  });

  test("a non-root tab is not active on a path that merely shares its prefix", () => {
    expect(isTabActive("/groupsx", "/groups", roots)).toBe(false);
    expect(isTabActive("/infra/disksx", "/infra/disks", roots)).toBe(false);
  });

  test("a non-root tab is not active on an unrelated path", () => {
    expect(isTabActive("/resources", "/groups", roots)).toBe(false);
  });
});
