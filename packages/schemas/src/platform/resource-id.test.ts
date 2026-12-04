import { describe, expect, test } from "bun:test";

import {
  etagSchema,
  formatEtag,
  formatResourceId,
  type ParsedResourceId,
  parseEtag,
  parseResourceId,
  RESOURCE_TYPES,
  type ResourceType,
} from "./index";

const SITE_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-api";
const DOMAIN_ID =
  "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-web/domains/shortn.dev";

/** `Deniz.Web/sites/domains` -> provider `Deniz.Web`, segments `sites`, `domains`. */
function typeParts(type: ResourceType): {
  provider: string;
  segments: string[];
} {
  const [provider, ...segments] = type.split("/");
  if (provider === undefined) throw new Error(`empty type ${type}`);
  return { provider, segments };
}

function idFor(group: string, type: ResourceType, names: string[]): string {
  const { provider, segments } = typeParts(type);
  const tail = segments.flatMap((segment, index) => [
    segment,
    names[index] ?? "",
  ]);
  return `/resourceGroups/${group}/providers/${provider}/${tail.join("/")}`;
}

describe("parseResourceId", () => {
  test("parses a top-level site id into group, type and one name", () => {
    expect(parseResourceId(SITE_ID)).toEqual({
      group: "shortn-prod",
      type: "Deniz.Web/sites",
      names: ["shortn-api"],
    });
  });

  test("parses a child domain id with the parent name first and the hostname second", () => {
    expect(parseResourceId(DOMAIN_ID)).toEqual({
      group: "shortn-prod",
      type: "Deniz.Web/sites/domains",
      names: ["shortn-web", "shortn.dev"],
    });
  });

  test("parses an id of every registered type", () => {
    for (const type of RESOURCE_TYPES) {
      const depth = typeParts(type).segments.length;
      const names =
        depth === 1 ? ["thing-one"] : ["thing-one", "child.example.com"];
      const parsed = parseResourceId(idFor("grp-a", type, names));
      expect(parsed).toEqual({ group: "grp-a", type, names });
    }
  });

  const malformed: [string, string][] = [
    ["empty string", ""],
    [
      "missing leading slash",
      "resourceGroups/g1/providers/Deniz.Web/sites/abc",
    ],
    [
      "wrong collection casing",
      "/resourcegroups/g1/providers/Deniz.Web/sites/abc",
    ],
    ["missing providers segment", "/resourceGroups/g1/Deniz.Web/sites/abc"],
    ["group only", "/resourceGroups/g1"],
    ["unknown provider", "/resourceGroups/g1/providers/Deniz.Foo/sites/abc"],
    [
      "unknown type under a known provider",
      "/resourceGroups/g1/providers/Deniz.Web/apps/abc",
    ],
    ["type with no name", "/resourceGroups/g1/providers/Deniz.Web/sites"],
    [
      "child type with no child name",
      "/resourceGroups/g1/providers/Deniz.Web/sites/abc/domains",
    ],
    [
      "segment past a child name",
      "/resourceGroups/g1/providers/Deniz.Web/sites/abc/domains/x.com/extra",
    ],
    [
      "name after a non-nestable type",
      "/resourceGroups/g1/providers/Deniz.Web/sites/abc/def",
    ],
    ["trailing slash", `${SITE_ID}/`],
    ["double slash", "/resourceGroups/g1/providers/Deniz.Web/sites//abc"],
  ];
  for (const [label, id] of malformed) {
    test(`returns null for a malformed id: ${label}`, () => {
      expect(parseResourceId(id)).toBeNull();
    });
  }

  describe("top-level name rule ^[a-z][a-z0-9-]{1,62}$", () => {
    const valid = ["ab", "a1", "a-b", `a${"b".repeat(62)}`];
    const invalid = [
      "a",
      `a${"b".repeat(63)}`,
      "1ab",
      "-ab",
      "Ab",
      "aB",
      "a_b",
      "a.b",
      "a b",
    ];
    for (const name of valid) {
      test(`accepts top-level name ${JSON.stringify(name.length > 20 ? `${name.length} chars` : name)}`, () => {
        expect(
          parseResourceId(idFor("g1", "Deniz.Data/postgresDatabases", [name])),
        ).toEqual({
          group: "g1",
          type: "Deniz.Data/postgresDatabases",
          names: [name],
        });
      });
    }
    for (const name of invalid) {
      test(`rejects top-level name ${JSON.stringify(name.length > 20 ? `${name.length} chars` : name)}`, () => {
        expect(
          parseResourceId(idFor("g1", "Deniz.Data/postgresDatabases", [name])),
        ).toBeNull();
      });
    }

    test("applies the top-level rule to the parent name inside a child id", () => {
      expect(
        parseResourceId(
          idFor("g1", "Deniz.Web/sites/domains", ["Bad_Site", "x.com"]),
        ),
      ).toBeNull();
    });
  });

  describe("child name rule ^[a-z0-9][a-z0-9.-]{0,252}$", () => {
    const valid = [
      "x",
      "1",
      "shortn.dev",
      "1.example.com",
      "a-b.c-d",
      `a${"b".repeat(252)}`,
    ];
    const invalid = [
      ".example.com",
      "-x.com",
      "Example.com",
      "a_b.com",
      `a${"b".repeat(253)}`,
    ];
    for (const name of valid) {
      test(`accepts child name ${JSON.stringify(name.length > 20 ? `${name.length} chars` : name)}`, () => {
        expect(
          parseResourceId(
            idFor("g1", "Deniz.Web/sites/domains", ["site-a", name]),
          ),
        ).toEqual({
          group: "g1",
          type: "Deniz.Web/sites/domains",
          names: ["site-a", name],
        });
      });
    }
    for (const name of invalid) {
      test(`rejects child name ${JSON.stringify(name.length > 20 ? `${name.length} chars` : name)}`, () => {
        expect(
          parseResourceId(
            idFor("g1", "Deniz.Web/sites/domains", ["site-a", name]),
          ),
        ).toBeNull();
      });
    }

    test("does not let a hostname-shaped name through at the top level", () => {
      expect(
        parseResourceId(idFor("g1", "Deniz.Web/sites", ["shortn.dev"])),
      ).toBeNull();
    });
  });
});

describe("formatResourceId", () => {
  test("formats a parsed top-level id", () => {
    const input: ParsedResourceId = {
      group: "macros",
      type: "Deniz.Data/postgresDatabases",
      names: ["macros-db"],
    };
    expect(formatResourceId(input)).toBe(
      "/resourceGroups/macros/providers/Deniz.Data/postgresDatabases/macros-db",
    );
  });

  test("round-trips every valid id through parse then format", () => {
    const ids = [SITE_ID, DOMAIN_ID];
    for (const type of RESOURCE_TYPES) {
      const depth = typeParts(type).segments.length;
      ids.push(
        idFor(
          "grp-b",
          type,
          depth === 1 ? ["res-1"] : ["res-1", "c.example.org"],
        ),
      );
    }
    for (const id of ids) {
      const parsed = parseResourceId(id);
      expect(parsed).not.toBeNull();
      if (parsed) expect(formatResourceId(parsed)).toBe(id);
    }
  });
});

describe("etags", () => {
  test('formats a revision as a weak etag W/"<n>"', () => {
    expect(formatEtag(1)).toBe('W/"1"');
    expect(formatEtag(42)).toBe('W/"42"');
  });

  test("parses a weak etag back to its revision", () => {
    expect(parseEtag('W/"1"')).toBe(1);
    expect(parseEtag('W/"42"')).toBe(42);
  });

  test('refuses etags that are not W/"<n>"', () => {
    for (const etag of ['"1"', "W/1", 'W/"abc"', "", 'W/"1', 'w/"1"']) {
      expect(parseEtag(etag)).toBeNull();
    }
  });

  test('etagSchema accepts W/"<n>" and rejects other shapes', () => {
    expect(etagSchema.safeParse('W/"7"').success).toBe(true);
    expect(etagSchema.safeParse('"7"').success).toBe(false);
    expect(etagSchema.safeParse("7").success).toBe(false);
  });
});
