import { describe, expect, test } from "bun:test";

import { RESOURCE_REFERENCE_PROPERTIES } from "@repo/schemas/platform";

import {
  type Completion,
  completeReference,
  completeVaultReference,
  type ReferenceCatalog,
} from "./reference-complete";

const catalog: ReferenceCatalog = {
  vaults: [
    { name: "kv", secrets: ["jwt-secret", "db-pass"] },
    { name: "shared", secrets: ["stripe-key"] },
    { name: "shortn", secrets: [] },
  ],
  resources: [{ name: "db-main", detail: "Postgres" }, { name: "cache" }],
};

function atEnd(text: string): Completion | null {
  return completeReference(text, text.length, catalog);
}

function inserts(completion: Completion | null): string[] {
  return (completion?.items ?? []).map((item) => item.insert).sort();
}

function apply(text: string, completion: Completion, insert: string): string {
  return text.slice(0, completion.from) + insert + text.slice(completion.to);
}

describe("completeReference: @", () => {
  test("a bare @ offers @vault( and @resource(", () => {
    const completion = atEnd("@");
    expect(completion).not.toBeNull();
    expect(inserts(completion)).toEqual(["@resource(", "@vault("].sort());
  });

  test("the range covers the @ being typed", () => {
    const completion = atEnd("@");
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(1);
  });
});

describe("completeReference: vault names", () => {
  test("@vault(sh offers the vaults matching sh, inserting @vault(name/", () => {
    expect(inserts(atEnd("@vault(sh"))).toEqual([
      "@vault(shared/",
      "@vault(shortn/",
    ]);
  });

  test("an empty vault name offers every vault", () => {
    expect(inserts(atEnd("@vault("))).toEqual([
      "@vault(kv/",
      "@vault(shared/",
      "@vault(shortn/",
    ]);
  });

  test("the range covers the whole reference being typed", () => {
    const completion = atEnd("@vault(sh");
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(9);
  });
});

describe("completeReference: secrets", () => {
  test("@vault(kv/jw offers that vault's matching secrets as a closed reference", () => {
    expect(inserts(atEnd("@vault(kv/jw"))).toEqual(["@vault(kv/jwt-secret)"]);
  });

  test("an empty secret name offers every secret of that vault only", () => {
    expect(inserts(atEnd("@vault(kv/"))).toEqual([
      "@vault(kv/db-pass)",
      "@vault(kv/jwt-secret)",
    ]);
  });

  test("the range covers the whole reference being typed", () => {
    const completion = atEnd("@vault(kv/jw");
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(12);
  });
});

describe("completeReference: resources", () => {
  test("@resource(db offers matching resources, inserting @resource(name).", () => {
    expect(inserts(atEnd("@resource(db"))).toEqual(["@resource(db-main)."]);
  });

  test("an empty resource name offers every resource", () => {
    expect(inserts(atEnd("@resource("))).toEqual([
      "@resource(cache).",
      "@resource(db-main).",
    ]);
  });

  test("@resource(db-main).co offers the matching properties as the whole reference", () => {
    expect(inserts(atEnd("@resource(db-main).co"))).toEqual([
      "@resource(db-main).connectionString",
    ]);
  });

  test("an empty property offers every reference property", () => {
    expect(inserts(atEnd("@resource(db-main)."))).toEqual(
      RESOURCE_REFERENCE_PROPERTIES.map(
        (property) => `@resource(db-main).${property}`,
      ).sort(),
    );
  });

  test("the range covers the whole reference being typed", () => {
    const completion = atEnd("@resource(db-main).co");
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe("@resource(db-main).co".length);
  });
});

describe("completeReference: position", () => {
  test("only the text before the caret counts", () => {
    const text = "@vault(sh";
    expect(inserts(completeReference(text, 7, catalog))).toEqual([
      "@vault(kv/",
      "@vault(shared/",
      "@vault(shortn/",
    ]);
  });

  test("works inside a ${…} template", () => {
    const text = "postgres://${@resource(db";
    const completion = atEnd(text);
    expect(inserts(completion)).toEqual(["@resource(db-main)."]);
    expect(completion?.from).toBe(text.indexOf("@"));
    expect(completion?.to).toBe(text.length);
  });

  test("text after the caret inside a template does not stop completion", () => {
    const text = "x-${@resource(db}-y";
    const caret = text.indexOf("}");
    const completion = completeReference(text, caret, catalog);
    expect(inserts(completion)).toEqual(["@resource(db-main)."]);
    expect(completion?.from).toBe(text.indexOf("@"));
  });

  test("a reference after other text starts at its @", () => {
    const text = "prefix @vault(kv/jw";
    const completion = atEnd(text);
    expect(completion?.from).toBe(7);
    expect(completion?.to).toBe(text.length);
  });

  test("applying a suggestion yields the finished reference", () => {
    const text = "@resource(db-main).co";
    const completion = atEnd(text);
    expect(completion).not.toBeNull();
    if (completion === null) return;
    const [item] = completion.items;
    expect(item).toBeDefined();
    if (item === undefined) return;
    expect(apply(text, completion, item.insert)).toBe(
      "@resource(db-main).connectionString",
    );
  });

  test("applying a suggestion inside a template keeps the template around it", () => {
    const text = "postgres://${@vault(kv/jw";
    const completion = atEnd(text);
    expect(completion).not.toBeNull();
    if (completion === null) return;
    expect(apply(text, completion, "@vault(kv/jwt-secret)")).toBe(
      "postgres://${@vault(kv/jwt-secret)",
    );
  });
});

describe("completeReference: outside a reference", () => {
  test.each([
    ["plain text", "plain value", 11],
    ["empty text", "", 0],
    ["caret before the @", "@vault(kv", 0],
    ["after a closed vault reference", "@vault(kv/jwt-secret) ", 22],
  ])("returns null for %s", (_label, text, caret) => {
    expect(completeReference(text, caret, catalog)).toBeNull();
  });
});

function vaultAt(text: string, caret = text.length): string[] {
  return inserts(completeVaultReference(text, caret, catalog));
}

describe("completeVaultReference", () => {
  test("a bare @ offers only @vault(", () => {
    expect(vaultAt("@")).toEqual(["@vault("]);
  });

  test("vault names complete as with completeReference", () => {
    expect(vaultAt("@vault(sh")).toEqual(["@vault(shared/", "@vault(shortn/"]);
    expect(vaultAt("@vault(")).toEqual([
      "@vault(kv/",
      "@vault(shared/",
      "@vault(shortn/",
    ]);
  });

  test("secrets complete as a closed reference", () => {
    expect(vaultAt("@vault(kv/jw")).toEqual(["@vault(kv/jwt-secret)"]);
  });

  test("the range covers the reference being typed", () => {
    const completion = completeVaultReference("@vault(kv/jw", 12, catalog);
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(12);
  });

  test("only the text before the caret counts", () => {
    expect(vaultAt("@vault(kv/jwt-secret)", 9)).toEqual(["@vault(kv/"]);
    expect(vaultAt("@vault(x)", 1)).toEqual(["@vault("]);
  });

  test.each([
    ["an open resource reference", "@resource("],
    ["a resource name", "@resource(db"],
    ["a resource property", "@resource(db-main).co"],
    ["an empty property", "@resource(db-main)."],
  ])("completes nothing inside %s", (_label, text) => {
    expect(vaultAt(text)).toEqual([]);
  });

  test.each([
    ["plain text", "plain value", 11],
    ["empty text", "", 0],
    ["caret before the @", "@vault(kv", 0],
  ])("completes nothing for %s", (_label, text, caret) => {
    expect(vaultAt(text, caret)).toEqual([]);
  });
});
