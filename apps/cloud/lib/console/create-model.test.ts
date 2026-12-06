import { describe, expect, test } from "bun:test";
import {
  type DataServer,
  RESOURCE_TYPES,
  type Resource,
  type Tags,
} from "@repo/schemas/platform";

import {
  CREATABLE_TYPES,
  type CreatableType,
  checkName,
  createIssues,
  groupProjectSlug,
  isCreatableType,
  mostCommon,
  nameStem,
  projectSlugs,
  repositoryCatalog,
  repositoryIssue,
  serversInUse,
  suggestGroupName,
  suggestName,
  suggestPlacement,
} from "./create-model";
import { endpoint, idOf, postgres, site } from "./test-fixtures";

const NAME_PATTERN = /^[a-z][a-z0-9-]{1,62}$/;
const NONE: ReadonlySet<string> = new Set();

type Placement = "platform" | "host";

function siteBuilding(
  group: string,
  name: string,
  repository: { owner: string; name: string; productionBranch: string },
  projectSlug: string = name,
): Resource {
  const base = site(group, name);
  if (base.type !== "Deniz.Web/sites") throw new Error("site fixture");
  return {
    ...base,
    properties: { ...base.properties, repository, projectSlug },
  };
}

function siteWithSlug(group: string, name: string, projectSlug: string) {
  return siteBuilding(
    group,
    name,
    { owner: "denizlg24", name: "repo", productionBranch: "main" },
    projectSlug,
  );
}

function endpointWithSlug(
  group: string,
  name: string,
  projectSlug: string | null,
): Resource {
  const base = endpoint(group, name);
  if (base.type !== "Deniz.External/endpoints") throw new Error("fixture");
  return { ...base, properties: { ...base.properties, projectSlug } };
}

function pg(
  group: string,
  name: string,
  server: DataServer = "shared",
  placement: Placement = "platform",
): Resource {
  const base = postgres(group, name);
  if (base.type !== "Deniz.Data/postgresDatabases") throw new Error("fixture");
  return { ...base, properties: { ...base.properties, server, placement } };
}

function mongo(
  group: string,
  name: string,
  server: DataServer = "shared",
  placement: Placement = "platform",
): Resource {
  const base = pg(group, name, server, placement);
  if (base.type !== "Deniz.Data/postgresDatabases") throw new Error("fixture");
  return {
    ...base,
    id: idOf(group, "Deniz.Data/mongoDatabases", [name]),
    type: "Deniz.Data/mongoDatabases",
  };
}

const EXPECTED_CREATABLE: CreatableType[] = [
  "Deniz.Web/sites",
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults",
];

describe("CREATABLE_TYPES", () => {
  test("is exactly sites, the three data types, buckets, search indexes and vaults", () => {
    expect([...CREATABLE_TYPES].sort()).toEqual([...EXPECTED_CREATABLE].sort());
  });

  test.each([...RESOURCE_TYPES])(
    "isCreatableType(%s) is true only for a creatable type",
    (type) => {
      expect(isCreatableType(type)).toBe(
        (EXPECTED_CREATABLE as string[]).includes(type),
      );
    },
  );

  test("isCreatableType refuses strings that are not resource types", () => {
    expect(isCreatableType("")).toBe(false);
    expect(isCreatableType("Deniz.Web/site")).toBe(false);
    expect(isCreatableType("deniz.web/sites")).toBe(false);
  });
});

describe("nameStem", () => {
  test("is product-stage for a non-prod stage", () => {
    expect(nameStem("g-one", { product: "shortn", stage: "staging" })).toBe(
      "shortn-staging",
    );
  });

  test("drops the stage when it is prod", () => {
    expect(nameStem("g-one", { product: "shortn", stage: "prod" })).toBe(
      "shortn",
    );
  });

  test("is the product alone without a stage", () => {
    expect(nameStem("g-one", { product: "shortn" })).toBe("shortn");
  });

  test("trims product and stage", () => {
    expect(nameStem("g-one", { product: "  shortn ", stage: " dev " })).toBe(
      "shortn-dev",
    );
  });

  test("a padded prod stage is still prod", () => {
    expect(nameStem("g-one", { product: "shortn", stage: " prod " })).toBe(
      "shortn",
    );
  });

  test("is the group name without a product tag", () => {
    expect(nameStem("my-group", {})).toBe("my-group");
    expect(nameStem("my-group", { stage: "staging" })).toBe("my-group");
  });
});

describe("suggestName", () => {
  const PROD: Tags = { product: "shortn", stage: "prod" };

  test.each<[CreatableType, string]>([
    ["Deniz.Web/sites", "shortn"],
    ["Deniz.Data/postgresDatabases", "shortn-db"],
    ["Deniz.Data/mongoDatabases", "shortn-mongo"],
    ["Deniz.Data/redisCaches", "shortn-cache"],
    ["Deniz.Storage/buckets", "shortn-bucket"],
    ["Deniz.Search/meiliIndexes", "shortn-search"],
    ["Deniz.KeyVault/vaults", "shortn-kv"],
  ])("%s gets the stem plus its suffix: %s", (type, expected) => {
    expect(suggestName(type, "g-one", PROD, NONE)).toBe(expected);
  });

  test("a non-prod stage is part of the stem", () => {
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        { product: "shortn", stage: "staging" },
        NONE,
      ),
    ).toBe("shortn-staging-db");
  });

  test("falls back to the group name without a product tag", () => {
    expect(suggestName("Deniz.Data/redisCaches", "my-group", {}, NONE)).toBe(
      "my-group-cache",
    );
  });

  test("a taken name moves to -2", () => {
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        PROD,
        new Set(["shortn-db"]),
      ),
    ).toBe("shortn-db-2");
  });

  test("-2 taken as well moves to -3", () => {
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        PROD,
        new Set(["shortn-db", "shortn-db-2"]),
      ),
    ).toBe("shortn-db-3");
  });

  test("a taken site name moves to -2", () => {
    expect(
      suggestName("Deniz.Web/sites", "g-one", PROD, new Set(["shortn"])),
    ).toBe("shortn-2");
  });

  test("a name of exactly 63 characters is kept whole", () => {
    const product = "a".repeat(60);
    const name = suggestName(
      "Deniz.Data/postgresDatabases",
      "g-one",
      { product },
      NONE,
    );
    expect(name).toBe(`${product}-db`);
    expect(name.length).toBe(63);
  });

  test("a stem too long for the suffix still yields a valid name of at most 63", () => {
    const name = suggestName(
      "Deniz.Data/postgresDatabases",
      "g-one",
      { product: "b".repeat(70) },
      NONE,
    );
    expect(name.length).toBeGreaterThan(0);
    expect(name.length).toBeLessThanOrEqual(63);
    expect(name).toMatch(NAME_PATTERN);
  });

  test("a numbered retry on a 63-character base truncates the base to stay within 63", () => {
    const first = `${"a".repeat(60)}-db`;
    const name = suggestName(
      "Deniz.Data/postgresDatabases",
      "g-one",
      { product: "a".repeat(60) },
      new Set([first]),
    );
    expect(name).not.toBe(first);
    expect(name.endsWith("-2")).toBe(true);
    expect(name.length).toBeLessThanOrEqual(63);
    expect(name).toMatch(NAME_PATTERN);
  });

  test("never returns a taken name", () => {
    const taken = new Set(["shortn-kv", "shortn-kv-2", "shortn-kv-3"]);
    const name = suggestName("Deniz.KeyVault/vaults", "g-one", PROD, taken);
    expect(taken.has(name)).toBe(false);
    expect(name).toBe("shortn-kv-4");
  });

  test("is empty when the stem cannot start a valid name", () => {
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        { product: "1shortn" },
        NONE,
      ),
    ).toBe("");
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        { product: "short_n" },
        NONE,
      ),
    ).toBe("");
  });

  test("a one-letter site name is too short to be valid", () => {
    expect(
      suggestName("Deniz.Web/sites", "g-one", { product: "a" }, NONE),
    ).toBe("");
  });

  test("a one-letter product still gives a valid database name", () => {
    expect(
      suggestName(
        "Deniz.Data/postgresDatabases",
        "g-one",
        { product: "a" },
        NONE,
      ),
    ).toBe("a-db");
  });
});

describe("suggestGroupName", () => {
  test("is product-stage", () => {
    expect(
      suggestGroupName({ product: "shortn", stage: "staging" }, NONE),
    ).toBe("shortn-staging");
  });

  test("keeps a prod stage", () => {
    expect(suggestGroupName({ product: "shortn", stage: "prod" }, NONE)).toBe(
      "shortn-prod",
    );
  });

  test("is the product alone without a stage", () => {
    expect(suggestGroupName({ product: "shortn" }, NONE)).toBe("shortn");
  });

  test("is empty without a product", () => {
    expect(suggestGroupName({}, NONE)).toBe("");
    expect(suggestGroupName({ stage: "prod" }, NONE)).toBe("");
  });

  test("is empty when the name is taken", () => {
    expect(
      suggestGroupName(
        { product: "shortn", stage: "staging" },
        new Set(["shortn-staging"]),
      ),
    ).toBe("");
  });

  test("is empty when the name is not a valid group name", () => {
    expect(suggestGroupName({ product: "Shortn" }, NONE)).toBe("");
    expect(suggestGroupName({ product: "9lives" }, NONE)).toBe("");
    expect(suggestGroupName({ product: "x" }, NONE)).toBe("");
  });
});

describe("checkName", () => {
  test("an empty name is empty", () => {
    expect(checkName("", NONE)).toEqual({ status: "empty" });
  });

  test.each([
    ["one character", "a"],
    ["an upper-case letter", "Shortn"],
    ["a leading digit", "1shortn"],
    ["a leading hyphen", "-shortn"],
    ["an underscore", "short_n"],
    ["a dot", "short.n"],
    ["64 characters", "a".repeat(64)],
  ])("%s is invalid with a message", (_label, name) => {
    const result = checkName(name, NONE);
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") {
      expect(result.message.length).toBeGreaterThan(0);
    }
  });

  test.each([
    ["two characters", "ab"],
    ["63 characters", "a".repeat(63)],
    ["digits and hyphens after the first letter", "a1-b2-"],
  ])("%s is ok", (_label, name) => {
    expect(checkName(name, NONE)).toEqual({ status: "ok" });
  });

  test("a valid name already in use is taken", () => {
    expect(checkName("shortn-db", new Set(["shortn-db"]))).toEqual({
      status: "taken",
    });
  });

  test("an invalid name reads invalid even when the same string is in taken", () => {
    expect(checkName("Bad", new Set(["Bad"])).status).toBe("invalid");
  });
});

describe("mostCommon", () => {
  test("is null for an empty list", () => {
    expect(mostCommon<string>([])).toBeNull();
  });

  test("is the only value of a one-element list", () => {
    expect(mostCommon(["a"])).toBe("a");
  });

  test("is the most frequent value", () => {
    expect(mostCommon(["a", "b", "b", "c"])).toBe("b");
  });

  test("on a tie, the value that reached the top count first wins", () => {
    expect(mostCommon(["a", "b"])).toBe("a");
    expect(mostCommon(["x", "y", "y", "x"])).toBe("y");
  });

  test("works on numbers", () => {
    expect(mostCommon([3, 1, 3])).toBe(3);
  });
});

describe("suggestPlacement", () => {
  const PG = "Deniz.Data/postgresDatabases";

  test("takes the group's most common placement on the shared server", () => {
    const siblings = [
      pg("g", "a-db", "shared", "host"),
      pg("g", "b-db", "shared", "host"),
      pg("g", "c-db", "shared", "platform"),
    ];
    expect(suggestPlacement(PG, siblings, [])).toEqual({
      placement: "host",
      source: "group",
    });
  });

  test("ignores siblings on a dedicated server", () => {
    const siblings = [
      pg("g", "a-db", "shared", "platform"),
      pg("g", "b-db", "dedicated:big", "host"),
      pg("g", "c-db", "dedicated:big", "host"),
      pg("g", "d-db", "dedicated:big", "host"),
    ];
    expect(suggestPlacement(PG, siblings, [])).toEqual({
      placement: "platform",
      source: "group",
    });
  });

  test("ignores siblings of another type and falls back to the estate", () => {
    const siblings = [mongo("g", "a-mongo", "shared", "platform")];
    const estate = [
      pg("x", "a-db", "shared", "host"),
      pg("y", "b-db", "shared", "host"),
      pg("z", "c-db", "shared", "platform"),
    ];
    expect(suggestPlacement(PG, siblings, estate)).toEqual({
      placement: "host",
      source: "estate",
    });
  });

  test("a group with only dedicated siblings falls back to the estate", () => {
    const siblings = [pg("g", "a-db", "dedicated:big", "platform")];
    const estate = [pg("x", "b-db", "shared", "host")];
    expect(suggestPlacement(PG, siblings, estate)).toEqual({
      placement: "host",
      source: "estate",
    });
  });

  test("the estate's dedicated resources do not count either", () => {
    const estate = [pg("x", "b-db", "dedicated:big", "host")];
    expect(suggestPlacement(PG, [], estate)).toEqual({
      placement: "platform",
      source: "default",
    });
  });

  test("with nothing to go on it is platform by default", () => {
    expect(suggestPlacement(PG, [], [])).toEqual({
      placement: "platform",
      source: "default",
    });
  });

  test("the group wins over a disagreeing estate", () => {
    const siblings = [pg("g", "a-db", "shared", "platform")];
    const estate = [
      pg("x", "b-db", "shared", "host"),
      pg("y", "c-db", "shared", "host"),
    ];
    expect(suggestPlacement(PG, siblings, estate)).toEqual({
      placement: "platform",
      source: "group",
    });
  });
});

describe("serversInUse", () => {
  const PG = "Deniz.Data/postgresDatabases";

  test("is shared with zero for no siblings", () => {
    expect(serversInUse(PG, [])).toEqual([{ server: "shared", count: 0 }]);
  });

  test("lists shared first, then each other server of the type with its count", () => {
    const siblings = [
      pg("g", "a-db", "dedicated:alpha"),
      pg("g", "b-db", "shared"),
      pg("g", "c-db", "dedicated:alpha"),
      pg("g", "d-db", "dedicated:beta"),
      mongo("g", "e-mongo", "dedicated:gamma"),
      site("g", "web"),
    ];
    const result = serversInUse(PG, siblings);
    expect(result[0]).toEqual({ server: "shared", count: 1 });
    expect(result.length).toBe(3);
    expect(
      result.slice(1).sort((a, b) => a.server.localeCompare(b.server)),
    ).toEqual([
      { server: "dedicated:alpha", count: 2 },
      { server: "dedicated:beta", count: 1 },
    ]);
  });

  test("shared is first with zero when every sibling is dedicated", () => {
    const result = serversInUse(PG, [pg("g", "a-db", "dedicated:alpha")]);
    expect(result).toEqual([
      { server: "shared", count: 0 },
      { server: "dedicated:alpha", count: 1 },
    ]);
  });
});

describe("repositoryCatalog", () => {
  test("is empty without sites", () => {
    expect(repositoryCatalog([])).toEqual([]);
    expect(repositoryCatalog([pg("g", "a-db")])).toEqual([]);
  });

  test("groups sites by owner/name, counts them and orders by count then owner/name", () => {
    const resources = [
      siteBuilding("g1", "w1", {
        owner: "denizlg24",
        name: "web",
        productionBranch: "main",
      }),
      siteBuilding("g1", "s1", {
        owner: "denizlg24",
        name: "shortn",
        productionBranch: "develop",
      }),
      siteBuilding("g2", "s2", {
        owner: "denizlg24",
        name: "shortn",
        productionBranch: "main",
      }),
      siteBuilding("g3", "s3", {
        owner: "denizlg24",
        name: "shortn",
        productionBranch: "main",
      }),
      siteBuilding("g1", "aw1", {
        owner: "acme",
        name: "web",
        productionBranch: "release",
      }),
      siteBuilding("g2", "aw2", {
        owner: "acme",
        name: "web",
        productionBranch: "main",
      }),
      siteBuilding("g1", "aa1", {
        owner: "acme",
        name: "api",
        productionBranch: "main",
      }),
      siteBuilding("g2", "aa2", {
        owner: "acme",
        name: "api",
        productionBranch: "main",
      }),
      pg("g1", "a-db"),
      endpointWithSlug("g1", "relay", "shortn"),
    ];
    expect(repositoryCatalog(resources)).toEqual([
      {
        owner: "denizlg24",
        name: "shortn",
        branches: ["main", "develop"],
        count: 3,
      },
      { owner: "acme", name: "api", branches: ["main"], count: 2 },
      { owner: "acme", name: "web", branches: ["main", "release"], count: 2 },
      { owner: "denizlg24", name: "web", branches: ["main"], count: 1 },
    ]);
  });

  test("branches tied on frequency are alphabetical", () => {
    const resources = [
      siteBuilding("g", "a", {
        owner: "o",
        name: "r",
        productionBranch: "zeta",
      }),
      siteBuilding("g", "b", {
        owner: "o",
        name: "r",
        productionBranch: "alpha",
      }),
      siteBuilding("g", "c", {
        owner: "o",
        name: "r",
        productionBranch: "mid",
      }),
    ];
    expect(repositoryCatalog(resources)).toEqual([
      { owner: "o", name: "r", branches: ["alpha", "mid", "zeta"], count: 3 },
    ]);
  });
});

describe("projectSlugs", () => {
  test("is empty for no resources", () => {
    expect(projectSlugs([])).toEqual([]);
  });

  test("collects site and endpoint slugs by frequency then name, deduplicated, skipping nulls", () => {
    const resources = [
      siteWithSlug("g", "s1", "alpha"),
      siteWithSlug("g", "s2", "bravo"),
      siteWithSlug("g", "s3", "bravo"),
      endpointWithSlug("g", "e1", "bravo"),
      endpointWithSlug("g", "e2", "charlie"),
      endpointWithSlug("g", "e3", null),
      pg("g", "zulu-db"),
    ];
    expect(projectSlugs(resources)).toEqual(["bravo", "alpha", "charlie"]);
  });
});

describe("groupProjectSlug", () => {
  test("is the most common site slug", () => {
    expect(
      groupProjectSlug([
        siteWithSlug("g", "s1", "x-proj"),
        siteWithSlug("g", "s2", "y-proj"),
        siteWithSlug("g", "s3", "y-proj"),
      ]),
    ).toBe("y-proj");
  });

  test("counts sites only, not endpoints", () => {
    expect(
      groupProjectSlug([
        siteWithSlug("g", "s1", "x-proj"),
        endpointWithSlug("g", "e1", "z-proj"),
        endpointWithSlug("g", "e2", "z-proj"),
      ]),
    ).toBe("x-proj");
  });

  test("is null without sites", () => {
    expect(groupProjectSlug([])).toBeNull();
    expect(
      groupProjectSlug([pg("g", "a-db"), endpointWithSlug("g", "e", "z")]),
    ).toBeNull();
  });
});

describe("repositoryIssue", () => {
  test.each(["owner", "name", "branch"] as const)(
    "an empty %s is Required",
    (field) => {
      expect(repositoryIssue(field, "")).toBe("Required");
    },
  );

  test.each(["denizlg24", "a", "a-b", "A1", "x".repeat(39)])(
    "owner %s is valid",
    (value) => {
      expect(repositoryIssue("owner", value)).toBeNull();
    },
  );

  test.each([
    ["40 characters", "x".repeat(40)],
    ["a leading hyphen", "-acme"],
    ["an underscore", "ac_me"],
    ["a dot", "ac.me"],
    ["a space", "ac me"],
    ["a slash", "acme/web"],
  ])("owner with %s is refused", (_label, value) => {
    expect(repositoryIssue("owner", value)).not.toBeNull();
  });

  test.each(["repo", "A", "my.repo_name-2", ".github", "x".repeat(100)])(
    "name %s is valid",
    (value) => {
      expect(repositoryIssue("name", value)).toBeNull();
    },
  );

  test.each([
    ["101 characters", "x".repeat(101)],
    ["a space", "my repo"],
    ["a slash", "acme/web"],
    ["a plus", "a+b"],
  ])("name with %s is refused", (_label, value) => {
    expect(repositoryIssue("name", value)).not.toBeNull();
  });

  test.each(["main", "feature/login", "release-1.2", "a.b"])(
    "branch %s is valid",
    (value) => {
      expect(repositoryIssue("branch", value)).toBeNull();
    },
  );

  test.each([
    ["a space", "my branch"],
    ["a tab", "my\tbranch"],
    ["a tilde", "a~b"],
    ["a caret", "a^b"],
    ["a colon", "a:b"],
    ["a question mark", "a?b"],
    ["an asterisk", "a*b"],
    ["an open bracket", "a[b"],
    ["a backslash", "a\\b"],
    ["a leading slash", "/main"],
    ["a trailing slash", "main/"],
    ["a doubled slash", "feature//x"],
    ["two dots", "a..b"],
  ])("branch with %s is refused", (_label, value) => {
    expect(repositoryIssue("branch", value)).not.toBeNull();
  });
});

describe("createIssues", () => {
  const SITE_OK = {
    projectSlug: "shortn",
    repository: { owner: "denizlg24", name: "shortn" },
  };

  test("a valid minimal site has no issues", () => {
    expect(createIssues("Deniz.Web/sites", SITE_OK, {})).toEqual({});
  });

  test("a missing repository name is keyed by its dotted path", () => {
    const issues = createIssues(
      "Deniz.Web/sites",
      { projectSlug: "shortn", repository: { owner: "denizlg24" } },
      {},
    );
    expect(Object.keys(issues)).toEqual(["repository.name"]);
    expect(issues["repository.name"]?.length ?? 0).toBeGreaterThan(0);
  });

  test("a wrongly typed number is keyed by its path", () => {
    const issues = createIssues(
      "Deniz.Web/sites",
      { ...SITE_OK, cpuLimit: "lots" },
      {},
    );
    expect(Object.keys(issues)).toEqual(["cpuLimit"]);
  });

  test("each path carries one message even with several problems", () => {
    const issues = createIssues(
      "Deniz.Web/sites",
      { ...SITE_OK, memoryReservationMb: 1.5, cpuLimit: "lots" },
      {},
    );
    expect(Object.keys(issues).sort()).toEqual([
      "cpuLimit",
      "memoryReservationMb",
    ]);
    for (const message of Object.values(issues)) {
      expect(typeof message).toBe("string");
      expect(message.length).toBeGreaterThan(0);
    }
  });

  test("a valid bucket has no issues", () => {
    expect(
      createIssues("Deniz.Storage/buckets", { bucket: "shortn" }, {}),
    ).toEqual({});
  });

  test.each([1, 14, 90])("vault retention of %d days is accepted", (days) => {
    expect(
      createIssues(
        "Deniz.KeyVault/vaults",
        { softDeleteRetentionDays: days, purgeProtection: false },
        {},
      ),
    ).toEqual({});
  });

  test.each([0, 91, -1])("vault retention of %d days is refused", (days) => {
    const issues = createIssues(
      "Deniz.KeyVault/vaults",
      { softDeleteRetentionDays: days, purgeProtection: false },
      {},
    );
    expect(Object.keys(issues)).toEqual(["softDeleteRetentionDays"]);
  });

  test("an empty tag key gives a tags issue", () => {
    const issues = createIssues(
      "Deniz.Storage/buckets",
      { bucket: "b" },
      {
        "": "x",
      },
    );
    expect(Object.keys(issues)).toEqual(["tags"]);
  });

  test("a tag value over 256 characters gives a tags issue", () => {
    const issues = createIssues(
      "Deniz.Storage/buckets",
      { bucket: "b" },
      {
        product: "v".repeat(257),
      },
    );
    expect(Object.keys(issues)).toContain("tags");
  });

  test("more than 50 tags gives a tags issue", () => {
    const tags: Tags = {};
    for (let index = 0; index < 51; index += 1) tags[`k${index}`] = "v";
    const issues = createIssues("Deniz.Storage/buckets", { bucket: "b" }, tags);
    expect(Object.keys(issues)).toEqual(["tags"]);
  });

  test("exactly 50 tags is fine", () => {
    const tags: Tags = {};
    for (let index = 0; index < 50; index += 1) tags[`k${index}`] = "v";
    expect(
      createIssues("Deniz.Storage/buckets", { bucket: "b" }, tags),
    ).toEqual({});
  });
});
