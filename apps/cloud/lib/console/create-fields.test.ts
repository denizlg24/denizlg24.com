import { describe, expect, test } from "bun:test";
import { type Resource, siteCreateProperties } from "@repo/schemas/platform";

import {
  buildProperties,
  type CreateContext,
  type CreateField,
  createFields,
} from "./create-fields";
import {
  type CreatableType,
  createIssues,
  suggestPlacement,
} from "./create-model";
import { postgres, site } from "./test-fixtures";

function siteWithSlug(group: string, name: string, projectSlug: string) {
  const base = site(group, name);
  if (base.type !== "Deniz.Web/sites") throw new Error("site fixture");
  return { ...base, properties: { ...base.properties, projectSlug } };
}

function hostPostgres(group: string, name: string): Resource {
  const base = postgres(group, name);
  if (base.type !== "Deniz.Data/postgresDatabases") throw new Error("fixture");
  return {
    ...base,
    properties: { ...base.properties, server: "shared", placement: "host" },
  };
}

const CONTEXT: CreateContext = {
  group: "shortn-prod",
  groupTags: { product: "shortn", stage: "prod" },
  siblings: [siteWithSlug("shortn-prod", "shortn-web", "shortn-proj")],
  estate: [siteWithSlug("shortn-prod", "shortn-web", "shortn-proj")],
};

function fieldAt(fields: readonly CreateField[], path: string): CreateField {
  const field = fields.find((candidate) => candidate.path === path);
  if (field === undefined) throw new Error(`no field at ${path}`);
  return field;
}

const DATA_TYPES: CreatableType[] = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
];

describe("createFields", () => {
  test.each(DATA_TYPES)("%s has a server field starting on shared", (type) => {
    const fields = createFields(type, CONTEXT);
    expect(fieldAt(fields, "server").initial).toBe("shared");
  });

  test.each(DATA_TYPES)("%s has a placement field", (type) => {
    const fields = createFields(type, CONTEXT);
    expect(fields.some((field) => field.path === "placement")).toBe(true);
  });

  test("placement defaults to what the group's shared siblings use", () => {
    const context: CreateContext = {
      ...CONTEXT,
      siblings: [
        hostPostgres("shortn-prod", "a-db"),
        hostPostgres("shortn-prod", "b-db"),
      ],
    };
    const expected = suggestPlacement(
      "Deniz.Data/postgresDatabases",
      context.siblings,
      context.estate,
    );
    expect(expected.placement).toBe("host");
    const fields = createFields("Deniz.Data/postgresDatabases", context);
    expect(fieldAt(fields, "placement").initial).toBe("host");
  });

  test("a bucket's bucket field defaults to the group's project slug", () => {
    const fields = createFields("Deniz.Storage/buckets", CONTEXT);
    expect(fieldAt(fields, "bucket").initial).toBe("shortn-proj");
  });

  test("a search index's indexPrefix field defaults to the group's project slug", () => {
    const fields = createFields("Deniz.Search/meiliIndexes", CONTEXT);
    expect(fieldAt(fields, "indexPrefix").initial).toBe("shortn-proj");
  });

  test("a vault has softDeleteRetentionDays at 14 and purgeProtection off", () => {
    const fields = createFields("Deniz.KeyVault/vaults", CONTEXT);
    expect(fieldAt(fields, "softDeleteRetentionDays").initial).toBe("14");
    expect(fieldAt(fields, "purgeProtection").initial).toBe(false);
  });

  test("a site has fifteen fields at distinct paths within the site schema", () => {
    const fields = createFields("Deniz.Web/sites", CONTEXT);
    expect(fields.length).toBe(15);
    const paths = fields.map((field) => field.path);
    expect(new Set(paths).size).toBe(15);
    const keys = Object.keys(siteCreateProperties.shape);
    for (const path of paths) {
      const head = path.split(".")[0] ?? "";
      expect(keys).toContain(head);
      expect(head).not.toBe("pausedAt");
    }
  });

  test("a site's health timeout is a number field", () => {
    const field = fieldAt(
      createFields("Deniz.Web/sites", CONTEXT),
      "healthTimeoutMs",
    );
    expect(field.kind).toBe("number");
  });

  test("a site's health timeout left untouched builds the 90000 ms default", () => {
    const field = fieldAt(
      createFields("Deniz.Web/sites", CONTEXT),
      "healthTimeoutMs",
    );
    expect(buildProperties([field], {})).toEqual({ healthTimeoutMs: 90_000 });
  });

  test("a site's typed health timeout builds as a number", () => {
    const field = fieldAt(
      createFields("Deniz.Web/sites", CONTEXT),
      "healthTimeoutMs",
    );
    expect(buildProperties([field], { healthTimeoutMs: "240000" })).toEqual({
      healthTimeoutMs: 240_000,
    });
  });

  test("every field's path is unique for every creatable type", () => {
    for (const type of [
      "Deniz.Web/sites",
      ...DATA_TYPES,
      "Deniz.Storage/buckets",
      "Deniz.Search/meiliIndexes",
      "Deniz.KeyVault/vaults",
    ] as const) {
      const paths = createFields(type, CONTEXT).map((field) => field.path);
      expect(new Set(paths).size).toBe(paths.length);
    }
  });
});

describe("buildProperties", () => {
  const text = (path: string, initial = "", nullable = false): CreateField => ({
    kind: "text",
    path,
    label: path,
    initial,
    nullable,
  });
  const number = (
    path: string,
    initial = "",
    nullable = false,
  ): CreateField => ({ kind: "number", path, label: path, initial, nullable });
  const choice = (path: string, initial = ""): CreateField => ({
    kind: "choice",
    path,
    label: path,
    initial,
    choices: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
  });
  const toggle = (path: string, initial = false): CreateField => ({
    kind: "toggle",
    path,
    label: path,
    initial,
  });

  test("dotted paths build a nested object", () => {
    const fields = [
      text("projectSlug"),
      text("repository.owner"),
      text("repository.name"),
    ];
    expect(
      buildProperties(fields, {
        projectSlug: "shortn",
        "repository.owner": "denizlg24",
        "repository.name": "shortn",
      }),
    ).toEqual({
      projectSlug: "shortn",
      repository: { owner: "denizlg24", name: "shortn" },
    });
  });

  test("toggles are booleans", () => {
    const fields = [toggle("autoDeploy"), toggle("previewDeploys", true)];
    expect(
      buildProperties(fields, { autoDeploy: true, previewDeploys: false }),
    ).toEqual({ autoDeploy: true, previewDeploys: false });
  });

  test("a number that parses becomes a number", () => {
    const fields = [number("memoryReservationMb"), number("cpuLimit")];
    expect(
      buildProperties(fields, { memoryReservationMb: "512", cpuLimit: "1.5" }),
    ).toEqual({ memoryReservationMb: 512, cpuLimit: 1.5 });
  });

  test("a number that does not parse stays text", () => {
    expect(buildProperties([number("cpuLimit")], { cpuLimit: "lots" })).toEqual(
      { cpuLimit: "lots" },
    );
  });

  test("an empty nullable number is null", () => {
    expect(
      buildProperties([number("memoryLimitMb", "", true)], {
        memoryLimitMb: "",
      }),
    ).toEqual({ memoryLimitMb: null });
  });

  test("an empty nullable text is null", () => {
    expect(
      buildProperties([text("rootDirectory", "", true)], { rootDirectory: "" }),
    ).toEqual({ rootDirectory: null });
  });

  test("an empty text that is not nullable stays an empty string", () => {
    expect(buildProperties([text("healthPath")], { healthPath: "" })).toEqual({
      healthPath: "",
    });
  });

  test("an empty choice is null", () => {
    expect(buildProperties([choice("runtime")], { runtime: "" })).toEqual({
      runtime: null,
    });
  });

  test("a chosen value is kept", () => {
    expect(buildProperties([choice("runtime")], { runtime: "b" })).toEqual({
      runtime: "b",
    });
  });

  test("a missing value uses the field's initial", () => {
    const fields = [
      text("healthPath", "/health"),
      toggle("autoDeploy", true),
      choice("runtime", "a"),
      number("memoryReservationMb", "256"),
    ];
    expect(buildProperties(fields, {})).toEqual({
      healthPath: "/health",
      autoDeploy: true,
      runtime: "a",
      memoryReservationMb: 256,
    });
  });

  test("a vault's default form builds 14 days without purge protection", () => {
    const fields = createFields("Deniz.KeyVault/vaults", CONTEXT);
    expect(buildProperties(fields, {})).toEqual({
      softDeleteRetentionDays: 14,
      purgeProtection: false,
    });
  });

  test("a vault's default form passes the create checks", () => {
    const fields = createFields("Deniz.KeyVault/vaults", CONTEXT);
    expect(
      createIssues(
        "Deniz.KeyVault/vaults",
        buildProperties(fields, {}),
        CONTEXT.groupTags,
      ),
    ).toEqual({});
  });

  test("a bucket's default form passes the create checks with the project slug", () => {
    const fields = createFields("Deniz.Storage/buckets", CONTEXT);
    const properties = buildProperties(fields, {});
    expect(properties.bucket).toBe("shortn-proj");
    expect(
      createIssues("Deniz.Storage/buckets", properties, CONTEXT.groupTags),
    ).toEqual({});
  });

  test("a postgres default form sends the shared server", () => {
    const fields = createFields("Deniz.Data/postgresDatabases", CONTEXT);
    expect(buildProperties(fields, {}).server).toBe("shared");
  });

  test("a site form filled with a repository passes the create checks", () => {
    const fields = createFields("Deniz.Web/sites", CONTEXT);
    const values: Record<string, string> = {};
    for (const field of fields) {
      if (field.path === "projectSlug") values[field.path] = "shortn-proj";
      if (field.path === "repository.owner") values[field.path] = "denizlg24";
      if (field.path === "repository.name") values[field.path] = "shortn";
      if (field.path === "repository.productionBranch")
        values[field.path] = "main";
    }
    const properties = buildProperties(fields, values);
    expect(properties.repository).toMatchObject({
      owner: "denizlg24",
      name: "shortn",
    });
    expect(
      createIssues("Deniz.Web/sites", properties, CONTEXT.groupTags),
    ).toEqual({});
  });
});
