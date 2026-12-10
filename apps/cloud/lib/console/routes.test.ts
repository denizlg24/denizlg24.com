import { describe, expect, test } from "bun:test";

import {
  type ParsedResourceId,
  RESOURCE_TYPES,
  type ResourceType,
} from "@repo/schemas/platform";

import {
  createFormHref,
  deploymentHref,
  importRepoHref,
  isTabActive,
  newResourceHref,
  parseDeploymentPath,
  parseResourcePath,
  RESOURCE_TAB_LABEL,
  RESOURCE_TABS,
  type ResourceTab,
  resourceHref,
  resourceIdFromSegments,
  resourceTabHref,
  resourceTabOf,
  scopeOf,
  tabsForType,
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

const COMMON_TABS: ResourceTab[] = ["references", "activity", "access", "json"];

/**
 * A type's own tabs split around Settings: a type's primary tabs come before
 * it; only a site's domains and slots follow it.
 */
function ownTabsOf(type: ResourceType): {
  operational: ResourceTab[];
  children: ResourceTab[];
} {
  switch (type) {
    case "Deniz.Web/sites":
      return {
        operational: ["deployments", "logs", "console"],
        children: ["domains", "slots"],
      };
    case "Deniz.Data/postgresDatabases":
    case "Deniz.Data/mongoDatabases":
    case "Deniz.Data/redisCaches":
      return { operational: ["connection"], children: [] };
    case "Deniz.KeyVault/vaults":
      return { operational: ["secrets", "keys"], children: [] };
    case "Deniz.KeyVault/vaults/secrets":
      return { operational: ["versions"], children: [] };
    case "Deniz.Scheduler/jobs":
      return { operational: ["runs"], children: [] };
    default:
      return { operational: [], children: [] };
  }
}

describe("tabsForType", () => {
  test.each([...RESOURCE_TYPES])(
    "%s has overview, its primary tabs, settings, a site's domains and slots, then references, activity, access and json",
    (type) => {
      const own = ownTabsOf(type);
      expect(tabsForType(type)).toEqual([
        "overview",
        ...own.operational,
        "settings",
        ...own.children,
        ...COMMON_TABS,
      ]);
    },
  );

  test("vaults get secrets and keys before settings", () => {
    expect(tabsForType("Deniz.KeyVault/vaults")).toEqual([
      "overview",
      "secrets",
      "keys",
      "settings",
      "references",
      "activity",
      "access",
      "json",
    ]);
  });

  test("sites get deployments, logs, console, settings, then domains and slots", () => {
    expect(tabsForType("Deniz.Web/sites")).toEqual([
      "overview",
      "deployments",
      "logs",
      "console",
      "settings",
      "domains",
      "slots",
      "references",
      "activity",
      "access",
      "json",
    ]);
  });

  test("a type with no tabs of its own gets overview, settings and the common tabs", () => {
    expect(tabsForType("Deniz.Storage/buckets")).toEqual([
      "overview",
      "settings",
      "references",
      "activity",
      "access",
      "json",
    ]);
  });
});

describe("RESOURCE_TAB_LABEL", () => {
  test.each([...RESOURCE_TABS])("%s has a non-empty label", (tab) => {
    expect(RESOURCE_TAB_LABEL[tab].trim().length).toBeGreaterThan(0);
  });

  test("every tab a type can show has a label", () => {
    for (const type of RESOURCE_TYPES) {
      for (const tab of tabsForType(type)) {
        expect(typeof RESOURCE_TAB_LABEL[tab]).toBe("string");
        expect(RESOURCE_TAB_LABEL[tab].length).toBeGreaterThan(0);
      }
    }
  });
});

describe("parseResourcePath", () => {
  const siteId: ParsedResourceId = {
    group: "shortn-prod",
    type: "Deniz.Web/sites",
    names: ["shortn-api"],
  };

  test("an even number of segments after the provider is a resource on overview", () => {
    expect(
      parseResourcePath("shortn-prod", ["Deniz.Web", "sites", "shortn-api"]),
    ).toEqual({ id: siteId, tab: "overview" });
  });

  test("a trailing odd segment is the tab", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "settings",
      ]),
    ).toEqual({ id: siteId, tab: "settings" });
  });

  test("a postgres path ending in settings is the database's settings tab", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Data",
        "postgresDatabases",
        "db-main",
        "settings",
      ]),
    ).toEqual({
      id: {
        group: "shortn-prod",
        type: "Deniz.Data/postgresDatabases",
        names: ["db-main"],
      },
      tab: "settings",
    });
  });

  test("a site path ending in deployments is the site's deployments tab", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
      ]),
    ).toEqual({ id: siteId, tab: "deployments" });
  });

  test("a deployments segment on a type without that tab is refused", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Storage",
        "buckets",
        "files",
        "deployments",
      ]),
    ).toBeNull();
  });

  test("a site path ending in domains is the site's domains tab, not a child id", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "domains",
      ]),
    ).toEqual({ id: siteId, tab: "domains" });
  });

  test("a child id with no tab is the child on overview", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-web",
        "domains",
        "shortn.dev",
      ]),
    ).toEqual({
      id: {
        group: "shortn-prod",
        type: "Deniz.Web/sites/domains",
        names: ["shortn-web", "shortn.dev"],
      },
      tab: "overview",
    });
  });

  test("a child id with a trailing tab is the child on that tab", () => {
    expect(
      parseResourcePath("shortn-prod", [
        "Deniz.KeyVault",
        "vaults",
        "shortn-kv",
        "secrets",
        "jwt",
        "versions",
      ]),
    ).toEqual({
      id: {
        group: "shortn-prod",
        type: "Deniz.KeyVault/vaults/secrets",
        names: ["shortn-kv", "jwt"],
      },
      tab: "versions",
    });
  });

  test.each([
    ["a malformed id (unknown type)", ["Deniz.Web", "apps", "abc"]],
    ["a malformed id (unknown provider)", ["Deniz.Foo", "sites", "abc"]],
    ["no segments", []],
    ["a provider alone", ["Deniz.Web"]],
    ["an unknown tab", ["Deniz.Web", "sites", "shortn-api", "bogus"]],
    [
      "an explicit overview segment",
      ["Deniz.Web", "sites", "shortn-api", "overview"],
    ],
    [
      "a tab the type does not have (versions on a site)",
      ["Deniz.Web", "sites", "shortn-api", "versions"],
    ],
    [
      "a tab the type does not have (connection on a bucket)",
      ["Deniz.Storage", "buckets", "files", "connection"],
    ],
  ])("returns null for %s", (_label, segments) => {
    expect(parseResourcePath("shortn-prod", segments)).toBeNull();
  });

  test("returns null for an invalid group name", () => {
    expect(
      parseResourcePath("Shortn_Prod", ["Deniz.Web", "sites", "shortn-api"]),
    ).toBeNull();
  });

  test("accepts every tab of every type and inverts resourceTabHref", () => {
    for (const type of RESOURCE_TYPES) {
      const depth = type.split("/").length - 1;
      const names =
        depth === 1 ? ["thing-one"] : ["thing-one", "child.example.com"];
      const id = { group: "grp-a", type, names };
      for (const tab of tabsForType(type)) {
        const href = resourceTabHref(id, tab);
        expect(href).not.toBeNull();
        const [empty, g, group, ...segments] = (href ?? "").split("/");
        expect(empty).toBe("");
        expect(g).toBe("g");
        expect(parseResourcePath(group ?? "", segments)).toEqual({ id, tab });
      }
    }
  });
});

describe("resourceTabHref", () => {
  test("overview is the bare resource URL", () => {
    expect(resourceTabHref(SITE_ID, "overview")).toBe(
      "/g/shortn-prod/Deniz.Web/sites/shortn-api",
    );
  });

  test("any other tab is the resource URL plus /{tab}", () => {
    expect(resourceTabHref(SITE_ID, "settings")).toBe(
      "/g/shortn-prod/Deniz.Web/sites/shortn-api/settings",
    );
    expect(resourceTabHref(SECRET_ID, "versions")).toBe(
      "/g/shortn-prod/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt/versions",
    );
  });

  test("a parsed id gives the same URL as its string form", () => {
    const parsed: ParsedResourceId = {
      group: "shortn-prod",
      type: "Deniz.Web/sites/domains",
      names: ["shortn-web", "shortn.dev"],
    };
    expect(resourceTabHref(parsed, "activity")).toBe(
      "/g/shortn-prod/Deniz.Web/sites/shortn-web/domains/shortn.dev/activity",
    );
    expect(resourceTabHref(parsed, "overview")).toBe(resourceHref(DOMAIN_ID));
  });

  test.each([
    ["an empty string", ""],
    ["a group id", "/resourceGroups/shortn-prod"],
    ["a console path", "/g/shortn-prod/Deniz.Web/sites/shortn-api"],
  ])("returns null for %s", (_label, id) => {
    expect(resourceTabHref(id, "overview")).toBeNull();
    expect(resourceTabHref(id, "json")).toBeNull();
  });
});

describe("resourceTabOf", () => {
  test("a bare resource path is on overview", () => {
    expect(resourceTabOf("/g/shortn-prod/Deniz.Web/sites/shortn-api")).toBe(
      "overview",
    );
  });

  test("a resource path with a trailing tab is on that tab", () => {
    expect(
      resourceTabOf("/g/shortn-prod/Deniz.Web/sites/shortn-api/settings"),
    ).toBe("settings");
    expect(
      resourceTabOf(
        "/g/shortn-prod/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt/versions",
      ),
    ).toBe("versions");
  });

  test("a postgres path ending in settings is on the settings tab", () => {
    expect(
      resourceTabOf(
        "/g/shortn-prod/Deniz.Data/postgresDatabases/db-main/settings",
      ),
    ).toBe("settings");
  });

  test.each([
    "/",
    "/groups",
    "/infra",
    "/infra/disks",
    "/g/shortn-prod",
    "/g/shortn-prod/activity",
    "/g/shortn-prod/Deniz.Web/sites/shortn-api/bogus",
  ])("%s has no resource tab", (pathname) => {
    expect(resourceTabOf(pathname)).toBeNull();
  });
});

describe("scopeOf with resource tabs", () => {
  test("a resource path with a trailing tab is the resource scope with the bare id", () => {
    expect(
      scopeOf("/g/shortn-prod/Deniz.Web/sites/shortn-api/settings"),
    ).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: {
        group: "shortn-prod",
        type: "Deniz.Web/sites",
        names: ["shortn-api"],
      },
    });
  });

  test("a site path ending in domains is the site's scope", () => {
    expect(
      scopeOf("/g/shortn-prod/Deniz.Web/sites/shortn-api/domains"),
    ).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: {
        group: "shortn-prod",
        type: "Deniz.Web/sites",
        names: ["shortn-api"],
      },
    });
  });

  test("a child resource path with a trailing tab is the child's scope", () => {
    expect(
      scopeOf(
        "/g/shortn-prod/Deniz.KeyVault/vaults/shortn-kv/secrets/jwt/versions",
      ),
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
});

const DEPLOYMENT_UUID = "0f8e2c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6";
const DEPLOYMENT_UUID_UPPER = "0F8E2C3A-1B2C-4D5E-8F90-A1B2C3D4E5F6";
const SITE_PARSED: ParsedResourceId = {
  group: "shortn-prod",
  type: "Deniz.Web/sites",
  names: ["shortn-api"],
};

describe("site deployment pages", () => {
  const path = `/g/shortn-prod/Deniz.Web/sites/shortn-api/deployments/${DEPLOYMENT_UUID}`;

  test("a site's deployment page is the site's resource scope carrying the deployment id", () => {
    expect(scopeOf(path)).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: SITE_PARSED,
      deploymentId: DEPLOYMENT_UUID,
    });
  });

  test("an upper-case deployment id in the path is carried lower-case in the scope", () => {
    expect(
      scopeOf(
        `/g/shortn-prod/Deniz.Web/sites/shortn-api/deployments/${DEPLOYMENT_UUID_UPPER}`,
      ),
    ).toEqual({
      kind: "resource",
      group: "shortn-prod",
      id: SITE_PARSED,
      deploymentId: DEPLOYMENT_UUID,
    });
  });

  test("a site's deployment page sits on the deployments tab", () => {
    expect(resourceTabOf(path)).toBe("deployments");
  });
});

describe("parseDeploymentPath", () => {
  test("reads the site id and the deployment id", () => {
    expect(
      parseDeploymentPath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        DEPLOYMENT_UUID,
      ]),
    ).toEqual({ siteId: SITE_PARSED, deploymentId: DEPLOYMENT_UUID });
  });

  test("accepts an upper-case uuid and returns it lower-case", () => {
    expect(
      parseDeploymentPath("shortn-prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        DEPLOYMENT_UUID_UPPER,
      ]),
    ).toEqual({ siteId: SITE_PARSED, deploymentId: DEPLOYMENT_UUID });
  });

  test.each([
    [
      "a non-uuid last segment",
      ["Deniz.Web", "sites", "shortn-api", "deployments", "latest"],
    ],
    [
      "a uuid without hyphens",
      [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        "0f8e2c3a1b2c4d5e8f90a1b2c3d4e5f6",
      ],
    ],
    [
      "a uuid with a character too many",
      [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        `${DEPLOYMENT_UUID}0`,
      ],
    ],
    [
      "the deployments tab with no id",
      ["Deniz.Web", "sites", "shortn-api", "deployments"],
    ],
    [
      "a trailing segment after the id",
      [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        DEPLOYMENT_UUID,
        "logs",
      ],
    ],
    [
      "another child collection of the site",
      ["Deniz.Web", "sites", "shortn-api", "domains", DEPLOYMENT_UUID],
    ],
    [
      "a type that is not a site",
      ["Deniz.Storage", "buckets", "files", "deployments", DEPLOYMENT_UUID],
    ],
    [
      "another provider",
      ["Deniz.Data", "sites", "shortn-api", "deployments", DEPLOYMENT_UUID],
    ],
    [
      "a slot path in front of the deployments segment",
      [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "slots",
        "staging",
        "deployments",
        DEPLOYMENT_UUID,
      ],
    ],
    ["no segments", []],
  ])("returns null for %s", (_label, segments) => {
    expect(parseDeploymentPath("shortn-prod", segments)).toBeNull();
  });

  test("returns null for an invalid group name", () => {
    expect(
      parseDeploymentPath("Shortn_Prod", [
        "Deniz.Web",
        "sites",
        "shortn-api",
        "deployments",
        DEPLOYMENT_UUID,
      ]),
    ).toBeNull();
  });
});

describe("deploymentHref", () => {
  test("is the site's deployments tab URL plus the deployment id", () => {
    expect(deploymentHref(SITE_ID, DEPLOYMENT_UUID)).toBe(
      `/g/shortn-prod/Deniz.Web/sites/shortn-api/deployments/${DEPLOYMENT_UUID}`,
    );
  });

  test("extends the deployments tab URL of the same site", () => {
    expect(deploymentHref(SITE_ID, DEPLOYMENT_UUID)).toBe(
      `${resourceTabHref(SITE_ID, "deployments")}/${DEPLOYMENT_UUID}`,
    );
  });

  test("a parsed site id gives the same URL as its string form", () => {
    expect(deploymentHref(SITE_PARSED, DEPLOYMENT_UUID)).toBe(
      deploymentHref(SITE_ID, DEPLOYMENT_UUID),
    );
  });

  test.each([
    ["a site's child (a domain)", DOMAIN_ID],
    ["a secret", SECRET_ID],
    [
      "a bucket",
      "/resourceGroups/shortn-prod/providers/Deniz.Storage/buckets/files",
    ],
    ["an empty string", ""],
    ["a console path", "/g/shortn-prod/Deniz.Web/sites/shortn-api"],
  ])("returns null for %s", (_label, id) => {
    expect(deploymentHref(id, DEPLOYMENT_UUID)).toBeNull();
  });

  test("returns null for a parsed id that is not a site", () => {
    expect(
      deploymentHref(
        {
          group: "shortn-prod",
          type: "Deniz.Web/sites/slots",
          names: ["shortn-api", "staging"],
        },
        DEPLOYMENT_UUID,
      ),
    ).toBeNull();
  });

  test("round-trips through parseDeploymentPath", () => {
    const href = deploymentHref(SITE_ID, DEPLOYMENT_UUID);
    expect(href).not.toBeNull();
    const [empty, g, group, ...segments] = (href ?? "").split("/");
    expect(empty).toBe("");
    expect(g).toBe("g");
    expect(parseDeploymentPath(group ?? "", segments)).toEqual({
      siteId: SITE_PARSED,
      deploymentId: DEPLOYMENT_UUID,
    });
  });
});

describe("createFormHref", () => {
  test("is /new with the encoded type", () => {
    expect(createFormHref("Deniz.Data/postgresDatabases")).toBe(
      "/new?type=Deniz.Data%2FpostgresDatabases",
    );
  });

  test("adds the encoded group when one is given", () => {
    expect(createFormHref("Deniz.Storage/buckets", "shortn-prod")).toBe(
      "/new?type=Deniz.Storage%2Fbuckets&group=shortn-prod",
    );
  });

  test("a null group is left out", () => {
    expect(createFormHref("Deniz.KeyVault/vaults", null)).toBe(
      "/new?type=Deniz.KeyVault%2Fvaults",
    );
  });
});

describe("newResourceHref", () => {
  test("a site goes to the Git import page", () => {
    expect(newResourceHref("Deniz.Web/sites")).toBe("/new/site");
  });

  test("a site in a group carries the group", () => {
    expect(newResourceHref("Deniz.Web/sites", "shortn-prod")).toBe(
      "/new/site?group=shortn-prod",
    );
  });

  test("any other type goes to the create form", () => {
    expect(newResourceHref("Deniz.Data/redisCaches", "shortn-prod")).toBe(
      createFormHref("Deniz.Data/redisCaches", "shortn-prod"),
    );
    expect(newResourceHref("Deniz.Data/redisCaches")).toBe(
      "/new?type=Deniz.Data%2FredisCaches",
    );
  });
});

describe("importRepoHref", () => {
  test("is /new/site/{owner}/{repo}", () => {
    expect(importRepoHref("denizlg24", "denizlg24.com")).toBe(
      "/new/site/denizlg24/denizlg24.com",
    );
  });

  test("encodes owner and repo as path segments", () => {
    expect(importRepoHref("a#b", "c/d")).toBe("/new/site/a%23b/c%2Fd");
  });

  test("adds the group as a query", () => {
    expect(importRepoHref("denizlg24", "shortn", "shortn-prod")).toBe(
      "/new/site/denizlg24/shortn?group=shortn-prod",
    );
  });

  test("a null group is left out", () => {
    expect(importRepoHref("denizlg24", "shortn", null)).toBe(
      "/new/site/denizlg24/shortn",
    );
  });
});
