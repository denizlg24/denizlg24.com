import { describe, expect, test } from "bun:test";

import type { Resource } from "@repo/schemas/platform";

import {
  buildMatrix,
  compareStages,
  composition,
  expiringSecrets,
  type GroupSummary,
  summarizeGroups,
  worstHealth,
} from "./estate";
import {
  DAY,
  HOUR,
  iso,
  NOW,
  postgres,
  resourceGroup,
  secret,
  site,
  vault,
} from "./test-fixtures";

describe("worstHealth", () => {
  test("no resources is empty", () => {
    expect(worstHealth([])).toBe("empty");
  });

  test("all succeeded is good", () => {
    expect(worstHealth([site("g-one", "a"), postgres("g-one", "b")])).toBe(
      "good",
    );
  });

  test.each(["Creating", "Updating", "Deleting"] as const)(
    "a %s resource beside succeeded ones is busy",
    (state) => {
      expect(
        worstHealth([site("g-one", "a"), site("g-one", "b", { state })]),
      ).toBe("busy");
    },
  );

  test("failed outranks busy and good", () => {
    expect(
      worstHealth([
        site("g-one", "a", { state: "Updating" }),
        site("g-one", "b", { state: "Failed" }),
        site("g-one", "c"),
      ]),
    ).toBe("failed");
  });

  test("the result does not depend on order", () => {
    const list = [
      site("g-one", "a", { state: "Failed" }),
      site("g-one", "b", { state: "Creating" }),
      site("g-one", "c"),
    ];
    expect(worstHealth([...list].reverse())).toBe("failed");
  });
});

describe("compareStages", () => {
  test("prod, staging, dev lead, then the rest alphabetically", () => {
    expect(
      ["qa", "dev", "alpha", "prod", "staging", "canary"].sort(compareStages),
    ).toEqual(["prod", "staging", "dev", "alpha", "canary", "qa"]);
  });

  test("a stage compares equal to itself", () => {
    expect(compareStages("prod", "prod")).toBe(0);
    expect(compareStages("qa", "qa")).toBe(0);
  });

  test("is antisymmetric", () => {
    expect(Math.sign(compareStages("prod", "dev"))).toBe(-1);
    expect(Math.sign(compareStages("dev", "prod"))).toBe(1);
    expect(Math.sign(compareStages("dev", "alpha"))).toBe(-1);
    expect(Math.sign(compareStages("alpha", "dev"))).toBe(1);
  });
});

describe("composition", () => {
  test("lists present kinds in list order with their counts", () => {
    expect(composition({ external: 1, vault: 2, sites: 3, data: 4 })).toEqual([
      ["sites", 3],
      ["data", 4],
      ["vault", 2],
      ["external", 1],
    ]);
  });

  test("an empty summary has no composition", () => {
    expect(composition({})).toEqual([]);
  });
});

describe("summarizeGroups", () => {
  const shortnProd = resourceGroup(
    "shortn-prod",
    { product: "shortn", stage: "prod" },
    iso(NOW - 5 * DAY),
  );
  const untagged = resourceGroup("scratch", {}, iso(NOW - 2 * DAY));
  const resources: Resource[] = [
    site("shortn-prod", "web", { modifiedAt: iso(NOW - 3 * HOUR) }),
    site("shortn-prod", "api", {
      state: "Failed",
      modifiedAt: iso(NOW - 6 * HOUR),
    }),
    postgres("shortn-prod", "db"),
    vault("other-group", "kv", { modifiedAt: iso(NOW - HOUR) }),
  ];

  function summaryFor(
    list: GroupSummary[],
    name: string,
  ): GroupSummary | undefined {
    return list.find((summary) => summary.group.name === name);
  }

  test("reads product and stage from the group's tags", () => {
    const summary = summaryFor(
      summarizeGroups([shortnProd, untagged], resources),
      "shortn-prod",
    );
    expect(summary?.product).toBe("shortn");
    expect(summary?.stage).toBe("prod");
  });

  test("an untagged group has no product or stage", () => {
    const summary = summaryFor(
      summarizeGroups([shortnProd, untagged], resources),
      "scratch",
    );
    expect(summary?.product).toBeNull();
    expect(summary?.stage).toBeNull();
  });

  test("counts only the group's own resources, by kind", () => {
    const summary = summaryFor(
      summarizeGroups([shortnProd, untagged], resources),
      "shortn-prod",
    );
    expect(summary?.counts).toEqual({ sites: 2, data: 1 });
    expect(summary?.total).toBe(3);
  });

  test("health is the worst state of the group's resources", () => {
    const list = summarizeGroups([shortnProd, untagged], resources);
    expect(summaryFor(list, "shortn-prod")?.health).toBe("failed");
    expect(summaryFor(list, "scratch")?.health).toBe("empty");
    expect(summaryFor(list, "scratch")?.total).toBe(0);
  });

  test("lastModifiedAt is the latest write to the group or its resources", () => {
    const list = summarizeGroups([shortnProd, untagged], resources);
    expect(
      Date.parse(summaryFor(list, "shortn-prod")?.lastModifiedAt ?? ""),
    ).toBe(NOW - 3 * HOUR);
    expect(Date.parse(summaryFor(list, "scratch")?.lastModifiedAt ?? "")).toBe(
      NOW - 2 * DAY,
    );
  });

  test("the group's own write wins when it is the latest", () => {
    const touched = resourceGroup(
      "shortn-prod",
      { product: "shortn", stage: "prod" },
      iso(NOW - HOUR),
    );
    const [summary] = summarizeGroups([touched], resources);
    expect(Date.parse(summary?.lastModifiedAt ?? "")).toBe(NOW - HOUR);
  });

  test("one summary per group", () => {
    expect(summarizeGroups([shortnProd, untagged], resources)).toHaveLength(2);
  });
});

describe("buildMatrix", () => {
  function summary(
    name: string,
    tags: Record<string, string>,
    lastModifiedAt: string,
  ): GroupSummary {
    return {
      group: resourceGroup(name, tags, lastModifiedAt),
      product: tags.product ?? null,
      stage: tags.stage ?? null,
      counts: { sites: 1 },
      total: 1,
      health: "good",
      lastModifiedAt,
    };
  }

  const summaries: GroupSummary[] = [
    summary(
      "zeta-prod",
      { product: "zeta", stage: "prod" },
      iso(NOW - 10 * DAY),
    ),
    summary(
      "shortn-dev",
      { product: "shortn", stage: "dev" },
      iso(NOW - 3 * DAY),
    ),
    summary(
      "shortn-prod",
      { product: "shortn", stage: "prod" },
      iso(NOW - 4 * DAY),
    ),
    summary(
      "shortn-qa",
      { product: "shortn", stage: "qa" },
      iso(NOW - 6 * DAY),
    ),
    summary(
      "macros-staging",
      { product: "macros", stage: "staging" },
      iso(NOW - HOUR),
    ),
    summary(
      "platform",
      { product: "platform", stage: "prod" },
      iso(NOW - 30 * DAY),
    ),
    summary(
      "alpha-prod",
      { product: "alpha", stage: "prod" },
      iso(NOW - 2 * DAY),
    ),
    summary("scratch", {}, iso(NOW - DAY)),
    summary("no-stage", { product: "orphan" }, iso(NOW - DAY)),
    summary("no-product", { stage: "prod" }, iso(NOW - DAY)),
  ];

  test("stages are the columns, ordered prod, staging, dev, then the rest", () => {
    expect(buildMatrix(summaries, "name").stages).toEqual([
      "prod",
      "staging",
      "dev",
      "qa",
    ]);
  });

  test("platform is pinned first and marked system when sorting by name", () => {
    const { rows } = buildMatrix(summaries, "name");
    expect(rows.map((row) => row.product)).toEqual([
      "platform",
      "alpha",
      "macros",
      "shortn",
      "zeta",
    ]);
    expect(rows[0]?.system).toBe(true);
    expect(rows.slice(1).every((row) => !row.system)).toBe(true);
  });

  test("platform is pinned first when sorting by recent activity", () => {
    const { rows } = buildMatrix(summaries, "recent");
    expect(rows.map((row) => row.product)).toEqual([
      "platform",
      "macros",
      "alpha",
      "shortn",
      "zeta",
    ]);
  });

  test("recent sort ties fall back to the product name", () => {
    const at = iso(NOW - DAY);
    const { rows } = buildMatrix(
      [
        summary("b-prod", { product: "bravo", stage: "prod" }, at),
        summary("a-prod", { product: "alpha", stage: "prod" }, at),
        summary("c-prod", { product: "charlie", stage: "prod" }, at),
      ],
      "recent",
    );
    expect(rows.map((row) => row.product)).toEqual([
      "alpha",
      "bravo",
      "charlie",
    ]);
  });

  test("each cell holds the groups of that product and stage", () => {
    const row = buildMatrix(summaries, "name").rows.find(
      (r) => r.product === "shortn",
    );
    const cellNames = (stage: string) =>
      (row?.cells[stage] ?? []).map((s) => s.group.name);
    expect(cellNames("prod")).toEqual(["shortn-prod"]);
    expect(cellNames("dev")).toEqual(["shortn-dev"]);
    expect(cellNames("qa")).toEqual(["shortn-qa"]);
    expect(cellNames("staging")).toEqual([]);
  });

  test("a row's lastModifiedAt is the latest of its groups", () => {
    const row = buildMatrix(summaries, "name").rows.find(
      (r) => r.product === "shortn",
    );
    expect(Date.parse(row?.lastModifiedAt ?? "")).toBe(NOW - 3 * DAY);
  });

  test("groups missing a product or a stage tag go to Other", () => {
    const matrix = buildMatrix(summaries, "name");
    expect(matrix.other.map((s) => s.group.name).sort()).toEqual([
      "no-product",
      "no-stage",
      "scratch",
    ]);
    expect(matrix.rows.some((row) => row.product === "orphan")).toBe(false);
  });

  test("every tagged group lands in exactly one cell", () => {
    const matrix = buildMatrix(summaries, "name");
    const placed = matrix.rows.flatMap((row) =>
      Object.values(row.cells).flatMap((cell) => cell.map((s) => s.group.name)),
    );
    expect(placed.sort()).toEqual(
      [
        "alpha-prod",
        "macros-staging",
        "platform",
        "shortn-dev",
        "shortn-prod",
        "shortn-qa",
        "zeta-prod",
      ].sort(),
    );
  });
});

describe("expiringSecrets", () => {
  const soon = secret("g-one", "kv", "soon", { expiresAt: iso(NOW + 3 * DAY) });
  const expired = secret("g-one", "kv", "expired", {
    expiresAt: iso(NOW - DAY),
  });
  const longExpired = secret("g-one", "kv", "long-expired", {
    expiresAt: iso(NOW - 40 * DAY),
  });
  const later = secret("g-one", "kv", "later", {
    expiresAt: iso(NOW + 10 * DAY),
  });
  const almost = secret("g-one", "kv", "almost", {
    expiresAt: iso(NOW + 6 * DAY),
  });
  const disabled = secret("g-one", "kv", "disabled", {
    enabled: false,
    expiresAt: iso(NOW - DAY),
  });
  const disabledSoon = secret("g-one", "kv", "disabled-soon", {
    enabled: false,
    expiresAt: iso(NOW + DAY),
  });
  const forever = secret("g-one", "kv", "forever");
  const all = [
    later,
    forever,
    soon,
    disabled,
    expired,
    almost,
    disabledSoon,
    longExpired,
  ];

  test("returns enabled secrets expired or within the window, soonest first", () => {
    expect(
      expiringSecrets(all, NOW, 7).map((entry) => entry.secret.name),
    ).toEqual(["long-expired", "expired", "soon", "almost"]);
  });

  test("a wider window takes in later expiries", () => {
    expect(
      expiringSecrets(all, NOW, 14).map((entry) => entry.secret.name),
    ).toEqual(["long-expired", "expired", "soon", "almost", "later"]);
  });

  test("each entry carries the secret's expiry", () => {
    const [first] = expiringSecrets([soon], NOW, 7);
    expect(Date.parse(first?.expiresAt ?? "")).toBe(NOW + 3 * DAY);
    expect(first?.secret.id).toBe(soon.id);
  });

  test("disabled secrets and secrets without an expiry are never listed", () => {
    expect(expiringSecrets([disabled, disabledSoon, forever], NOW, 30)).toEqual(
      [],
    );
  });

  test("an empty input gives an empty list", () => {
    expect(expiringSecrets([], NOW, 7)).toEqual([]);
  });
});
