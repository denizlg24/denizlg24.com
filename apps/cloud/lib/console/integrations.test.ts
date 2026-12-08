import { describe, expect, test } from "bun:test";

import {
  countByInstallation,
  githubAppSlug,
  githubInstallationSettingsUrl,
  repositorySelectionLabel,
} from "./integrations";

describe("githubAppSlug", () => {
  test("reads the slug from the app's install URL", () => {
    expect(
      githubAppSlug("https://github.com/apps/deniz-forge/installations/new"),
    ).toBe("deniz-forge");
  });

  test("reads the slug when further path segments follow it", () => {
    expect(
      githubAppSlug(
        "https://github.com/apps/deniz-forge/installations/new?state=abc",
      ),
    ).toBe("deniz-forge");
  });

  test("no install URL gives null", () => {
    expect(githubAppSlug(null)).toBeNull();
  });

  test.each([
    [""],
    ["not a url"],
    ["github.com/apps/deniz-forge/installations/new"],
    ["://"],
  ])("an invalid URL (%p) gives null", (raw) => {
    expect(githubAppSlug(raw)).toBeNull();
  });

  test.each([
    ["another host", "https://example.com/apps/deniz-forge/installations/new"],
    [
      "a look-alike host",
      "https://github.com.evil.example/apps/deniz-forge/installations/new",
    ],
    ["plain http", "http://github.com/apps/deniz-forge/installations/new"],
    ["a user page", "https://github.com/denizlg24"],
    ["a settings path", "https://github.com/settings/apps/deniz-forge"],
    ["apps under another segment", "https://github.com/x/apps/deniz-forge/new"],
    ["an empty slug", "https://github.com/apps//installations/new"],
  ])("a URL that is not a GitHub app URL (%s) gives null", (_, raw) => {
    expect(githubAppSlug(raw)).toBeNull();
  });
});

describe("githubInstallationSettingsUrl", () => {
  test("an organisation installation links to the organisation's settings", () => {
    expect(
      githubInstallationSettingsUrl({
        installationId: 4242,
        accountLogin: "acme",
        accountType: "Organization",
      }),
    ).toBe("https://github.com/organizations/acme/settings/installations/4242");
  });

  test.each([["organization"], ["ORGANIZATION"], ["OrGaNiZaTiOn"]])(
    "the organisation account type is matched in any case (%p)",
    (accountType) => {
      expect(
        githubInstallationSettingsUrl({
          installationId: 7,
          accountLogin: "acme",
          accountType,
        }),
      ).toBe("https://github.com/organizations/acme/settings/installations/7");
    },
  );

  test.each([["User"], ["Bot"], [""], [null]])(
    "any other account type (%p) links to the user's settings",
    (accountType) => {
      expect(
        githubInstallationSettingsUrl({
          installationId: 99,
          accountLogin: "denizlg24",
          accountType,
        }),
      ).toBe("https://github.com/settings/installations/99");
    },
  );
});

describe("repositorySelectionLabel", () => {
  test("all reads as All repositories", () => {
    expect(repositorySelectionLabel("all")).toBe("All repositories");
  });

  test("selected reads as Selected repositories", () => {
    expect(repositorySelectionLabel("selected")).toBe("Selected repositories");
  });

  test("null reads as a dash", () => {
    expect(repositorySelectionLabel(null)).toBe("—");
  });

  test.each([["none"], ["All"], [""], ["some_future_value"]])(
    "any other value (%p) is returned unchanged",
    (selection) => {
      expect(repositorySelectionLabel(selection)).toBe(selection);
    },
  );
});

describe("countByInstallation", () => {
  test("no repositories gives an empty map", () => {
    expect(countByInstallation([]).size).toBe(0);
  });

  test("counts repositories per installation", () => {
    const counts = countByInstallation([
      { installationId: 1 },
      { installationId: 2 },
      { installationId: 1 },
      { installationId: 3 },
      { installationId: 1 },
    ]);
    expect([...counts.entries()].sort(([a], [b]) => a - b)).toEqual([
      [1, 3],
      [2, 1],
      [3, 1],
    ]);
  });

  test("an installation with no repositories has no entry", () => {
    const counts = countByInstallation([{ installationId: 5 }]);
    expect(counts.has(6)).toBe(false);
    expect(counts.get(6)).toBeUndefined();
  });

  test("ignores other fields on the repositories", () => {
    const repos = [
      { installationId: 10, fullName: "denizlg24/a" },
      { installationId: 10, fullName: "denizlg24/b" },
    ];
    const counts = countByInstallation(repos);
    expect(counts.get(10)).toBe(2);
    expect(counts.size).toBe(1);
  });
});
