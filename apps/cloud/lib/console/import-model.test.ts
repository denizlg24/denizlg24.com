import { describe, expect, test } from "bun:test";

import {
  createSiteBody,
  deriveGroupName,
  deriveSiteName,
  directoryTrail,
  effectiveValue,
  firstFreeName,
  groupTagsFromName,
  type ImportForm,
  importProperties,
  normalizeDirectory,
  overrideValue,
  parentDirectory,
  siteIssues,
  slugifyName,
} from "./import-model";

const NONE: ReadonlySet<string> = new Set();

function form(overrides: Partial<ImportForm> = {}): ImportForm {
  return {
    owner: "denizlg24",
    repo: "shortn",
    branch: "main",
    rootDirectory: "/apps/api/",
    framework: "nextjs",
    projectSlug: "shortn",
    overrides: {
      installCommand: { enabled: true, value: "  bun install  " },
      buildCommand: { enabled: false, value: "bun run build" },
      startCommand: { enabled: true, value: "   " },
      dockerfilePath: { enabled: true, value: "docker/Dockerfile" },
    },
    healthPath: "/healthz",
    memoryReservationMb: 512,
    memoryLimitMb: 1024,
    cpuLimit: 1.5,
    ...overrides,
  };
}

describe("slugifyName", () => {
  test.each([
    ["denizlg24.com", "denizlg24-com"],
    ["42-App", "app"],
    ["shortn", "shortn"],
    ["My  Cool__Repo!", "my-cool-repo"],
    ["-shortn", "shortn"],
    ["Web.App", "web-app"],
  ])("%s becomes %s", (input, expected) => {
    expect(slugifyName(input)).toBe(expected);
  });

  test("a one-character result gets -site", () => {
    expect(slugifyName("x")).toBe("x-site");
    expect(slugifyName("A")).toBe("a-site");
    expect(slugifyName("1x")).toBe("x-site");
  });

  test.each([
    ["empty", ""],
    ["digits only", "123"],
    ["punctuation only", "---"],
    ["a dot", "."],
  ])("nothing usable (%s) gives an empty string", (_label, input) => {
    expect(slugifyName(input)).toBe("");
  });

  test("cuts to 63 characters", () => {
    expect(slugifyName("a".repeat(70))).toBe("a".repeat(63));
  });

  test("trims a trailing dash left by the cut", () => {
    expect(slugifyName(`${"a".repeat(62)}.b`)).toBe("a".repeat(62));
  });
});

describe("firstFreeName", () => {
  test.each([
    ["empty", ""],
    ["upper case", "Shortn"],
    ["one character", "a"],
    ["a leading digit", "1ab"],
    ["64 characters", "a".repeat(64)],
    ["an underscore", "a_b"],
  ])("an invalid base (%s) gives an empty string", (_label, base) => {
    expect(firstFreeName(base, NONE)).toBe("");
  });

  test("a free base is returned as is", () => {
    expect(firstFreeName("shortn", new Set(["other"]))).toBe("shortn");
  });

  test("a taken base gets -2", () => {
    expect(firstFreeName("shortn", new Set(["shortn"]))).toBe("shortn-2");
  });

  test("counts up past taken suffixes", () => {
    expect(
      firstFreeName("shortn", new Set(["shortn", "shortn-2", "shortn-3"])),
    ).toBe("shortn-4");
  });

  test("shortens the base so the result stays within 63 characters", () => {
    const base = "a".repeat(63);
    const result = firstFreeName(base, new Set([base]));
    expect(result).toBe(`${"a".repeat(61)}-2`);
    expect(result.length).toBe(63);
  });

  test("trims a dash the shortening leaves at the end of the base", () => {
    const base = `${"a".repeat(60)}-bb`;
    expect(firstFreeName(base, new Set([base]))).toBe(`${"a".repeat(60)}-2`);
  });

  test("a two-digit suffix shortens the base further", () => {
    const base = "a".repeat(63);
    const taken = new Set([base]);
    for (let n = 2; n <= 9; n++) taken.add(`${"a".repeat(61)}-${n}`);
    expect(firstFreeName(base, taken)).toBe(`${"a".repeat(60)}-10`);
  });
});

describe("deriveSiteName", () => {
  test("at the root it is the repository slug", () => {
    expect(deriveSiteName("shortn", "", NONE)).toBe("shortn");
    expect(deriveSiteName("denizlg24.com", "", NONE)).toBe("denizlg24-com");
  });

  test("in a directory it is the slug plus the last segment", () => {
    expect(deriveSiteName("denizlg24.com", "apps/cloud", NONE)).toBe(
      "denizlg24-com-cloud",
    );
  });

  test("the last segment is slugified", () => {
    expect(deriveSiteName("shortn", "apps/Web.App", NONE)).toBe(
      "shortn-web-app",
    );
  });

  test("a segment equal to the slug is not repeated", () => {
    expect(deriveSiteName("shortn", "apps/shortn", NONE)).toBe("shortn");
  });

  test("a segment that already ends the slug is not repeated", () => {
    expect(deriveSiteName("macros-api", "services/api", NONE)).toBe(
      "macros-api",
    );
  });

  test("an unusable repository name falls back to the segment", () => {
    expect(deriveSiteName("42", "apps/web", NONE)).toBe("web");
  });

  test("is made unique against taken names", () => {
    expect(deriveSiteName("shortn", "", new Set(["shortn"]))).toBe("shortn-2");
    expect(
      deriveSiteName(
        "denizlg24.com",
        "apps/cloud",
        new Set(["denizlg24-com-cloud"]),
      ),
    ).toBe("denizlg24-com-cloud-2");
  });
});

describe("deriveGroupName", () => {
  test("is the slug plus -prod", () => {
    expect(deriveGroupName("shortn")).toBe("shortn-prod");
    expect(deriveGroupName("denizlg24.com")).toBe("denizlg24-com-prod");
  });

  test("a one-character repository uses its -site slug", () => {
    expect(deriveGroupName("x")).toBe("x-site-prod");
  });

  test("shortens the slug so the whole name fits 63 characters", () => {
    expect(deriveGroupName("a".repeat(70))).toBe(`${"a".repeat(58)}-prod`);
  });

  test("an unusable name gives an empty string", () => {
    expect(deriveGroupName("42")).toBe("");
    expect(deriveGroupName("")).toBe("");
  });
});

describe("groupTagsFromName", () => {
  test.each([
    ["a-b-prod", { product: "a-b", stage: "prod" }],
    ["shortn-prod", { product: "shortn", stage: "prod" }],
    ["shortn-staging", { product: "shortn", stage: "staging" }],
    ["shortn-dev", { product: "shortn", stage: "dev" }],
    ["shortn-preview", { product: "shortn", stage: "preview" }],
    ["shortn-test", { product: "shortn", stage: "test" }],
  ])("%s reads its product and stage", (name, expected) => {
    expect(groupTagsFromName(name)).toEqual(expected);
  });

  test.each(["shortn", "shortn-qa", "prod", "shortn-prod-old", "shortnprod"])(
    "%s gets no tags",
    (name) => {
      expect(groupTagsFromName(name)).toEqual({});
    },
  );
});

describe("overrideValue", () => {
  test("is null when the override is off", () => {
    expect(overrideValue({ enabled: false, value: "bun install" })).toBeNull();
  });

  test("is null when the trimmed value is empty", () => {
    expect(overrideValue({ enabled: true, value: "" })).toBeNull();
    expect(overrideValue({ enabled: true, value: "   " })).toBeNull();
  });

  test("is the trimmed value when on", () => {
    expect(overrideValue({ enabled: true, value: "  bun install  " })).toBe(
      "bun install",
    );
  });
});

describe("effectiveValue", () => {
  test("an active override decides", () => {
    expect(
      effectiveValue("bun install", { enabled: true, value: " pnpm i " }),
    ).toEqual({ value: "pnpm i", source: "override" });
  });

  test("an override that is off leaves the preset", () => {
    expect(
      effectiveValue("bun install", { enabled: false, value: "pnpm i" }),
    ).toEqual({ value: "bun install", source: "preset" });
  });

  test("an empty override leaves the preset, even when it detected nothing", () => {
    expect(effectiveValue(null, { enabled: true, value: "  " })).toEqual({
      value: null,
      source: "preset",
    });
  });
});

describe("normalizeDirectory", () => {
  test.each([
    ["apps/web", "apps/web"],
    ["/apps/web/", "apps/web"],
    ["apps//web", "apps/web"],
    ["///a///b///", "a/b"],
    ["", ""],
    ["/", ""],
    ["//", ""],
  ])("%s becomes %s", (input, expected) => {
    expect(normalizeDirectory(input)).toBe(expected);
  });
});

describe("parentDirectory", () => {
  test.each([
    ["apps/web", "apps"],
    ["a/b/c", "a/b"],
    ["apps", ""],
    ["", ""],
  ])("the parent of %s is %s", (input, expected) => {
    expect(parentDirectory(input)).toBe(expected);
  });
});

describe("directoryTrail", () => {
  test.each([
    ["a/b", ["", "a", "a/b"]],
    ["apps", ["", "apps"]],
    ["", [""]],
  ])("the trail of %s is %j", (input, expected) => {
    expect(directoryTrail(input)).toEqual(expected);
  });
});

describe("importProperties", () => {
  test("builds the repository, fixed values and form values", () => {
    expect(importProperties(form())).toMatchObject({
      repository: {
        owner: "denizlg24",
        name: "shortn",
        productionBranch: "main",
      },
      rootDirectory: "apps/api",
      framework: "nextjs",
      builder: "auto",
      runtime: null,
      runtimeVersion: null,
      autoDeploy: true,
      previewDeploys: true,
      healthPath: "/healthz",
      memoryReservationMb: 512,
      memoryLimitMb: 1024,
      cpuLimit: 1.5,
    });
  });

  test("each override is sent as its override value", () => {
    expect(importProperties(form())).toMatchObject({
      installCommand: "bun install",
      buildCommand: null,
      startCommand: null,
      dockerfilePath: "docker/Dockerfile",
    });
  });

  test("the root directory is null", () => {
    expect(
      importProperties(form({ rootDirectory: "" })).rootDirectory,
    ).toBeNull();
    expect(
      importProperties(form({ rootDirectory: "/" })).rootDirectory,
    ).toBeNull();
  });

  test("a null framework and memory limit pass through", () => {
    const properties = importProperties(
      form({ framework: null, memoryLimitMb: null }),
    );
    expect(properties.framework).toBeNull();
    expect(properties.memoryLimitMb).toBeNull();
  });

  test("a feature branch becomes the production branch", () => {
    expect(
      importProperties(form({ branch: "release/v2" })).repository
        .productionBranch,
    ).toBe("release/v2");
  });
});

describe("createSiteBody", () => {
  test("carries only properties when there are no values", () => {
    const body = createSiteBody(form(), {});
    expect(body).toEqual({ properties: importProperties(form()) });
    expect("settings" in body).toBe(false);
  });

  test("carries the settings values when there are any", () => {
    const values = {
      MODE: { kind: "plain" as const, value: "production" },
      JWT: { kind: "vault" as const, vault: "kv", secret: "jwt" },
    };
    expect(createSiteBody(form(), values)).toEqual({
      properties: importProperties(form()),
      settings: { values },
    });
  });
});

describe("siteIssues", () => {
  test("a complete form has no issues", () => {
    expect(siteIssues(form())).toEqual({});
  });

  test("an empty project slug is valid", () => {
    expect(siteIssues(form({ projectSlug: "" }))).toEqual({});
  });

  test("a NaN memory reservation is an issue at memoryReservationMb", () => {
    const issues = siteIssues(form({ memoryReservationMb: Number.NaN }));
    expect(Object.keys(issues)).toEqual(["memoryReservationMb"]);
    expect((issues.memoryReservationMb ?? "").length).toBeGreaterThan(0);
  });

  test("a fractional memory limit is an issue at memoryLimitMb", () => {
    const issues = siteIssues(form({ memoryLimitMb: 1.5 }));
    expect(Object.keys(issues)).toEqual(["memoryLimitMb"]);
  });

  test("each failing path gets its own entry", () => {
    const issues = siteIssues(
      form({ memoryReservationMb: Number.NaN, cpuLimit: Number.NaN }),
    );
    expect(Object.keys(issues).sort()).toEqual([
      "cpuLimit",
      "memoryReservationMb",
    ]);
  });

  test("a memory limit below the reservation is an issue at memoryLimitMb", () => {
    const issues = siteIssues(
      form({ memoryReservationMb: 1024, memoryLimitMb: 512 }),
    );
    expect(Object.keys(issues)).toEqual(["memoryLimitMb"]);
    expect((issues.memoryLimitMb ?? "").length).toBeGreaterThan(0);
  });

  test("a memory limit one MB below the reservation is still an issue", () => {
    const issues = siteIssues(
      form({ memoryReservationMb: 512, memoryLimitMb: 511 }),
    );
    expect(Object.keys(issues)).toEqual(["memoryLimitMb"]);
  });

  test("a memory limit equal to the reservation is valid", () => {
    expect(
      siteIssues(form({ memoryReservationMb: 512, memoryLimitMb: 512 })),
    ).toEqual({});
  });

  test("a memory limit above the reservation is valid", () => {
    expect(
      siteIssues(form({ memoryReservationMb: 512, memoryLimitMb: 2048 })),
    ).toEqual({});
  });

  test("no memory limit adds no memoryLimitMb issue whatever the reservation", () => {
    expect(
      siteIssues(form({ memoryReservationMb: 4096, memoryLimitMb: null })),
    ).toEqual({});
  });
});
