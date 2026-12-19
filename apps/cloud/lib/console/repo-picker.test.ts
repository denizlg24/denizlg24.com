import { describe, expect, test } from "bun:test";

import {
  compareByPushed,
  filterRepositories,
  importedAs,
  matchesRepository,
  type PickableRepository,
  recentRepositories,
  repositoryOwners,
} from "./repo-picker";

function repo(
  owner: string,
  name: string,
  options: {
    description?: string | null;
    pushedAt?: string | null;
    private?: boolean;
    sites?: { group: string; name: string }[];
  } = {},
): PickableRepository {
  return {
    owner,
    name,
    fullName: `${owner}/${name}`,
    description: options.description ?? null,
    pushedAt: options.pushedAt ?? null,
    private: options.private ?? false,
    sites: options.sites ?? [],
  };
}

const SHORTN = repo("denizlg24", "shortn", {
  description: "URL shortener",
  pushedAt: "2026-12-01T10:00:00.000Z",
  sites: [
    { group: "shortn-prod", name: "shortn-api" },
    { group: "shortn-prod", name: "shortn-web" },
  ],
});
const MONOREPO = repo("denizlg24", "denizlg24.com", {
  description: "Life OS monorepo",
  pushedAt: "2026-12-07T09:00:00.000Z",
  private: true,
  sites: [{ group: "web-prod", name: "web" }],
});
const WIDGETS = repo("Acme", "widgets", { pushedAt: null });
const ZETA = repo("acme", "Zeta", {
  description: "Zeta Tools",
  pushedAt: "not-a-date",
  private: true,
});
const ALPHA = repo("denizlg24", "alpha", {
  pushedAt: "2026-12-01T10:00:00.000Z",
});

const ALL: readonly PickableRepository[] = [
  SHORTN,
  MONOREPO,
  WIDGETS,
  ZETA,
  ALPHA,
];

function names(repos: readonly PickableRepository[]): string[] {
  return repos.map((r) => r.fullName);
}

function keep(filter: Parameters<typeof matchesRepository>[1]): string[] {
  return names(ALL.filter((r) => matchesRepository(r, filter)));
}

describe("matchesRepository", () => {
  test("an empty filter keeps every repository", () => {
    expect(keep({})).toEqual(names(ALL));
  });

  test("owners keeps the listed owners, case-insensitively", () => {
    expect(keep({ owners: ["ACME"] })).toEqual(["Acme/widgets", "acme/Zeta"]);
  });

  test("an empty owners list keeps every owner", () => {
    expect(keep({ owners: [] })).toEqual(names(ALL));
  });

  test("usage new keeps repositories no site builds from", () => {
    expect(keep({ usage: "new" })).toEqual([
      "Acme/widgets",
      "acme/Zeta",
      "denizlg24/alpha",
    ]);
  });

  test("usage imported keeps repositories with at least one site", () => {
    expect(keep({ usage: "imported" })).toEqual([
      "denizlg24/shortn",
      "denizlg24/denizlg24.com",
    ]);
  });

  test("a null usage keeps every repository", () => {
    expect(keep({ usage: null })).toEqual(names(ALL));
  });

  test("visibility public keeps public repositories only", () => {
    expect(keep({ visibility: "public" })).toEqual([
      "denizlg24/shortn",
      "Acme/widgets",
      "denizlg24/alpha",
    ]);
  });

  test("visibility private keeps private repositories only", () => {
    expect(keep({ visibility: "private" })).toEqual([
      "denizlg24/denizlg24.com",
      "acme/Zeta",
    ]);
  });

  test("the query matches the full name case-insensitively after trimming", () => {
    expect(keep({ query: "  SHORT  " })).toEqual(["denizlg24/shortn"]);
    expect(keep({ query: "acme/w" })).toEqual(["Acme/widgets"]);
  });

  test("the query matches the description", () => {
    expect(keep({ query: "monorepo" })).toEqual(["denizlg24/denizlg24.com"]);
    expect(keep({ query: "tools" })).toEqual(["acme/Zeta"]);
  });

  test("a blank query matches every repository", () => {
    expect(keep({ query: "" })).toEqual(names(ALL));
    expect(keep({ query: "   " })).toEqual(names(ALL));
  });

  test("filters combine", () => {
    expect(keep({ owners: ["denizlg24"], usage: "new" })).toEqual([
      "denizlg24/alpha",
    ]);
    expect(
      keep({ owners: ["acme"], visibility: "private", query: "zeta" }),
    ).toEqual(["acme/Zeta"]);
  });
});

describe("filterRepositories", () => {
  const PUSHED_DESC = [
    "denizlg24/denizlg24.com",
    "denizlg24/alpha",
    "denizlg24/shortn",
    "Acme/widgets",
    "acme/Zeta",
  ];

  test("defaults to newest push first, ties by full name, never-pushed and unparseable last", () => {
    expect(names(filterRepositories(ALL, {}))).toEqual(PUSHED_DESC);
  });

  test("pushed descending is the default sort", () => {
    expect(
      names(filterRepositories(ALL, {}, { key: "pushed", desc: true })),
    ).toEqual(PUSHED_DESC);
  });

  test("pushed ascending is the exact reverse of pushed descending", () => {
    expect(
      names(filterRepositories(ALL, {}, { key: "pushed", desc: false })),
    ).toEqual([...PUSHED_DESC].reverse());
  });

  test("name ascending is full name A to Z, case-insensitive", () => {
    expect(
      names(filterRepositories(ALL, {}, { key: "name", desc: false })),
    ).toEqual([
      "Acme/widgets",
      "acme/Zeta",
      "denizlg24/alpha",
      "denizlg24/denizlg24.com",
      "denizlg24/shortn",
    ]);
  });

  test("name descending reverses it", () => {
    expect(
      names(filterRepositories(ALL, {}, { key: "name", desc: true })),
    ).toEqual([
      "denizlg24/shortn",
      "denizlg24/denizlg24.com",
      "denizlg24/alpha",
      "acme/Zeta",
      "Acme/widgets",
    ]);
  });

  test("filters before sorting", () => {
    expect(
      names(
        filterRepositories(ALL, { usage: "new" }, { key: "name", desc: false }),
      ),
    ).toEqual(["Acme/widgets", "acme/Zeta", "denizlg24/alpha"]);
  });

  test("does not mutate the input", () => {
    const input = [...ALL];
    const before = names(input);
    filterRepositories(input, {}, { key: "name", desc: false });
    filterRepositories(input, {});
    expect(names(input)).toEqual(before);
  });

  test("an empty list stays empty", () => {
    expect(filterRepositories([], { query: "x" })).toEqual([]);
  });
});

describe("compareByPushed", () => {
  test("sorts the same as pushed descending", () => {
    expect(names([...ALL].sort(compareByPushed))).toEqual(
      names(filterRepositories(ALL, {}, { key: "pushed", desc: true })),
    );
    expect(names([...ALL].reverse().sort(compareByPushed))).toEqual([
      "denizlg24/denizlg24.com",
      "denizlg24/alpha",
      "denizlg24/shortn",
      "Acme/widgets",
      "acme/Zeta",
    ]);
  });
});

describe("repositoryOwners", () => {
  test("counts repositories per owner, most first, ties A to Z", () => {
    const repos = [
      repo("zeta", "a"),
      repo("gamma", "a"),
      repo("beta", "a"),
      repo("alpha", "a"),
      repo("gamma", "b"),
      repo("zeta", "b"),
      repo("beta", "b"),
      repo("gamma", "c"),
    ];
    expect(repositoryOwners(repos)).toEqual([
      { owner: "gamma", count: 3 },
      { owner: "beta", count: 2 },
      { owner: "zeta", count: 2 },
      { owner: "alpha", count: 1 },
    ]);
  });

  test("is empty for no repositories", () => {
    expect(repositoryOwners([])).toEqual([]);
  });
});

describe("recentRepositories", () => {
  test("returns the limit most recently pushed, newest first", () => {
    expect(names(recentRepositories(ALL, 2))).toEqual([
      "denizlg24/denizlg24.com",
      "denizlg24/alpha",
    ]);
  });

  test("defaults to five", () => {
    const many = [
      ...ALL,
      repo("x", "one", { pushedAt: "2026-11-01T00:00:00.000Z" }),
      repo("x", "two", { pushedAt: "2026-10-01T00:00:00.000Z" }),
    ];
    expect(names(recentRepositories(many))).toEqual([
      "denizlg24/denizlg24.com",
      "denizlg24/alpha",
      "denizlg24/shortn",
      "x/one",
      "x/two",
    ]);
  });

  test("a limit of zero gives nothing", () => {
    expect(recentRepositories(ALL, 0)).toEqual([]);
  });

  test("a negative limit gives nothing", () => {
    expect(recentRepositories(ALL, -1)).toEqual([]);
  });

  test("a limit above the count gives every repository", () => {
    expect(recentRepositories(ALL, 50).length).toBe(ALL.length);
  });

  test("does not mutate the input", () => {
    const input = [...ALL];
    const before = names(input);
    recentRepositories(input, 3);
    expect(names(input)).toEqual(before);
  });
});

describe("importedAs", () => {
  test("names every site as group/name, in input order", () => {
    expect(importedAs(SHORTN)).toEqual([
      "shortn-prod/shortn-api",
      "shortn-prod/shortn-web",
    ]);
  });

  test("is empty for a repository with no sites", () => {
    expect(importedAs(ALPHA)).toEqual([]);
  });
});
