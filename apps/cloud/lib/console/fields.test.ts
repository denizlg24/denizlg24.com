import { describe, expect, test } from "bun:test";

import {
  type DraftResult,
  draftText,
  editableFields,
  type FieldSpec,
  fieldKey,
  parseDraft,
  patchAtPath,
  valueAtPath,
} from "./fields";
import { site } from "./test-fixtures";

const SITE_FIELD_KEYS = [
  "repository.owner",
  "repository.name",
  "repository.productionBranch",
  "rootDirectory",
  "framework",
  "builder",
  "runtime",
  "runtimeVersion",
  "installCommand",
  "buildCommand",
  "startCommand",
  "dockerfilePath",
  "healthPath",
  "healthTimeoutMs",
  "memoryReservationMb",
  "memoryLimitMb",
  "cpuLimit",
  "autoDeploy",
  "previewDeploys",
];

function siteField(key: string): FieldSpec {
  const field = editableFields("Deniz.Web/sites").find(
    (f) => fieldKey(f.path) === key,
  );
  if (!field) throw new Error(`no editable site field ${key}`);
  return field;
}

function expectRejected(result: DraftResult): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
}

const siteProperties = site("shortn-prod", "shortn-api").properties;

describe("editableFields", () => {
  test("sites edit exactly the repository, build, runtime, health, resources and deploy fields", () => {
    const keys = editableFields("Deniz.Web/sites").map((f) => fieldKey(f.path));
    expect([...keys].sort()).toEqual([...SITE_FIELD_KEYS].sort());
  });

  test("site fields are not listed twice", () => {
    const keys = editableFields("Deniz.Web/sites").map((f) => fieldKey(f.path));
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("a site's own current values pass each field's schema", () => {
    for (const field of editableFields("Deniz.Web/sites")) {
      const current = valueAtPath(siteProperties, field.path);
      expect(field.schema.safeParse(current).success).toBe(true);
    }
  });

  test("the site's projectSlug and pausedAt are not editable", () => {
    const keys = editableFields("Deniz.Web/sites").map((f) => fieldKey(f.path));
    expect(keys).not.toContain("projectSlug");
    expect(keys).not.toContain("pausedAt");
  });
});

describe("fieldKey", () => {
  test("joins the path with dots", () => {
    expect(fieldKey(["repository", "productionBranch"])).toBe(
      "repository.productionBranch",
    );
    expect(fieldKey(["healthPath"])).toBe("healthPath");
    expect(fieldKey(["a", "b", "c"])).toBe("a.b.c");
  });
});

describe("valueAtPath", () => {
  const properties = {
    healthPath: "/health",
    repository: { owner: "denizlg24", name: "repo" },
    nothing: null,
    zero: 0,
  };

  test("reads a top-level value", () => {
    expect(valueAtPath(properties, ["healthPath"])).toBe("/health");
    expect(valueAtPath(properties, ["zero"])).toBe(0);
    expect(valueAtPath(properties, ["nothing"])).toBeNull();
  });

  test("reads a nested value", () => {
    expect(valueAtPath(properties, ["repository", "owner"])).toBe("denizlg24");
  });

  test("a missing step is undefined", () => {
    expect(valueAtPath(properties, ["missing"])).toBeUndefined();
    expect(valueAtPath(properties, ["repository", "missing"])).toBeUndefined();
    expect(valueAtPath(properties, ["missing", "owner"])).toBeUndefined();
  });

  test("a step through a non-object is undefined", () => {
    expect(valueAtPath(properties, ["healthPath", "length"])).toBeUndefined();
    expect(valueAtPath(properties, ["nothing", "x"])).toBeUndefined();
    expect(valueAtPath(properties, ["zero", "x"])).toBeUndefined();
  });
});

describe("patchAtPath", () => {
  test("a top-level field patches just that key", () => {
    expect(patchAtPath(siteProperties, ["healthPath"], "/ready")).toEqual({
      healthPath: "/ready",
    });
  });

  test("a top-level field can be set to null", () => {
    expect(patchAtPath(siteProperties, ["memoryLimitMb"], null)).toEqual({
      memoryLimitMb: null,
    });
  });

  test("a nested field sends the whole parent with one value replaced", () => {
    expect(
      patchAtPath(siteProperties, ["repository", "productionBranch"], "dev"),
    ).toEqual({
      repository: { owner: "denizlg24", name: "repo", productionBranch: "dev" },
    });
  });

  test("a field two levels down keeps every sibling at each level", () => {
    const properties = { a: { x: 1, b: { c: 1, d: 2 } }, other: true };
    expect(patchAtPath(properties, ["a", "b", "c"], 9)).toEqual({
      a: { x: 1, b: { c: 9, d: 2 } },
    });
  });

  test("an empty path is an empty patch", () => {
    expect(patchAtPath(siteProperties, [], "x")).toEqual({});
  });

  test("does not modify the properties it was given", () => {
    const properties = { repository: { owner: "o", name: "n" } };
    patchAtPath(properties, ["repository", "name"], "changed");
    expect(properties).toEqual({ repository: { owner: "o", name: "n" } });
  });
});

describe("draftText", () => {
  test("null and undefined are empty", () => {
    expect(draftText(null)).toBe("");
    expect(draftText(undefined)).toBe("");
  });

  test("anything else is its string form", () => {
    expect(draftText("main")).toBe("main");
    expect(draftText(0)).toBe("0");
    expect(draftText(1.5)).toBe("1.5");
    expect(draftText(false)).toBe("false");
    expect(draftText(true)).toBe("true");
    expect(draftText("")).toBe("");
  });
});

describe("parseDraft", () => {
  test("blank on a nullable number is null", () => {
    expect(parseDraft(siteField("memoryLimitMb"), "")).toEqual({
      ok: true,
      value: null,
    });
  });

  test("blank on a nullable text is null", () => {
    expect(parseDraft(siteField("rootDirectory"), "")).toEqual({
      ok: true,
      value: null,
    });
    expect(parseDraft(siteField("framework"), "")).toEqual({
      ok: true,
      value: null,
    });
  });

  test("blank on a nullable enum is null", () => {
    expect(parseDraft(siteField("runtime"), "")).toEqual({
      ok: true,
      value: null,
    });
  });

  test("blank on a non-nullable number is Required", () => {
    expect(parseDraft(siteField("memoryReservationMb"), "")).toEqual({
      ok: false,
      message: "Required",
    });
    expect(parseDraft(siteField("cpuLimit"), "")).toEqual({
      ok: false,
      message: "Required",
    });
  });

  test.each(["abc", "12abc", "Infinity", "-Infinity", "NaN"])(
    "the non-finite number %p is A number",
    (draft) => {
      expect(parseDraft(siteField("memoryReservationMb"), draft)).toEqual({
        ok: false,
        message: "A number",
      });
      expect(parseDraft(siteField("memoryLimitMb"), draft)).toEqual({
        ok: false,
        message: "A number",
      });
    },
  );

  test("a number draft parses to the number", () => {
    expect(parseDraft(siteField("memoryReservationMb"), "512")).toEqual({
      ok: true,
      value: 512,
    });
    expect(parseDraft(siteField("memoryLimitMb"), "1024")).toEqual({
      ok: true,
      value: 1024,
    });
    expect(parseDraft(siteField("cpuLimit"), "0.5")).toEqual({
      ok: true,
      value: 0.5,
    });
  });

  test("a number the schema refuses is rejected with a message", () => {
    expectRejected(parseDraft(siteField("memoryReservationMb"), "1.5"));
  });

  test("a health timeout inside 5000 to 600000 parses to the number", () => {
    for (const [draft, value] of [
      ["5000", 5_000],
      ["90000", 90_000],
      ["600000", 600_000],
    ] as const) {
      expect(parseDraft(siteField("healthTimeoutMs"), draft)).toEqual({
        ok: true,
        value,
      });
    }
  });

  test("a health timeout outside 5000 to 600000 or fractional is rejected", () => {
    for (const draft of ["4999", "600001", "0", "90000.5"]) {
      expectRejected(parseDraft(siteField("healthTimeoutMs"), draft));
    }
  });

  test("a blank health timeout is Required", () => {
    expect(parseDraft(siteField("healthTimeoutMs"), "")).toEqual({
      ok: false,
      message: "Required",
    });
  });

  test("a boolean is true only for true", () => {
    const field = siteField("autoDeploy");
    expect(parseDraft(field, "true")).toEqual({ ok: true, value: true });
    expect(parseDraft(field, "false")).toEqual({ ok: true, value: false });
    expect(parseDraft(field, "")).toEqual({ ok: true, value: false });
    expect(parseDraft(field, "yes")).toEqual({ ok: true, value: false });
  });

  test("text passes through when the schema accepts it", () => {
    expect(parseDraft(siteField("rootDirectory"), "apps/web")).toEqual({
      ok: true,
      value: "apps/web",
    });
    expect(
      parseDraft(siteField("repository.productionBranch"), "release"),
    ).toEqual({ ok: true, value: "release" });
  });

  test("an enum accepts its options and refuses anything else", () => {
    const builder = siteField("builder");
    for (const option of ["auto", "dockerfile", "nixpacks"]) {
      expect(parseDraft(builder, option)).toEqual({ ok: true, value: option });
    }
    expectRejected(parseDraft(builder, "bogus"));
    expect(parseDraft(siteField("runtime"), "bun")).toEqual({
      ok: true,
      value: "bun",
    });
    expectRejected(parseDraft(siteField("runtime"), "deno"));
  });

  test("an accepted value always satisfies the field's schema", () => {
    const drafts = ["", "0", "1", "512", "true", "auto", "bun", "/health"];
    for (const field of editableFields("Deniz.Web/sites")) {
      for (const draft of drafts) {
        const result = parseDraft(field, draft);
        if (result.ok) {
          expect(field.schema.safeParse(result.value).success).toBe(true);
        }
      }
    }
  });

  test("a draft of a value's own text parses back to that value", () => {
    for (const field of editableFields("Deniz.Web/sites")) {
      const current = valueAtPath(siteProperties, field.path);
      expect(parseDraft(field, draftText(current))).toEqual({
        ok: true,
        value: current,
      });
    }
  });
});
