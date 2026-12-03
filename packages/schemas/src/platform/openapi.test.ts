import { describe, expect, test } from "bun:test";

import { buildPlatformOpenApiDocument } from "./index";

const RESOURCE_PATH =
  "/resourceGroups/{group}/providers/{provider}/{type}/{name}";
const CHILD_PATH = `${RESOURCE_PATH}/{childType}/{childName}`;

function collectRefs(node: unknown, into: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, into);
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") into.push(value);
      else collectRefs(value, into);
    }
  }
  return into;
}

describe("buildPlatformOpenApiDocument", () => {
  const doc = buildPlatformOpenApiDocument();
  const paths = Object.keys(doc.paths);

  test("declares OpenAPI 3.1.0", () => {
    expect(doc.openapi).toBe("3.1.0");
  });

  test("documents the group paths", () => {
    expect(paths).toContain("/resourceGroups");
    expect(paths).toContain("/resourceGroups/{group}");
    expect(paths).toContain("/resourceGroups/{group}/resources");
  });

  test("documents the resource and child resource paths", () => {
    expect(paths).toContain(RESOURCE_PATH);
    expect(paths).toContain(CHILD_PATH);
  });

  test("documents the references path of a resource", () => {
    expect(paths).toContain(`${RESOURCE_PATH}/references`);
  });

  test("every $ref points at an existing components schema", () => {
    const refs = collectRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    const prefix = "#/components/schemas/";
    for (const ref of refs) {
      expect(ref.startsWith(prefix)).toBe(true);
      expect(Object.keys(doc.components.schemas)).toContain(
        ref.slice(prefix.length),
      );
    }
  });

  test("declares a bearer security scheme", () => {
    const schemes = Object.values(doc.components.securitySchemes);
    const bearer = schemes.filter(
      (scheme) =>
        typeof scheme === "object" &&
        scheme !== null &&
        "type" in scheme &&
        scheme.type === "http" &&
        "scheme" in scheme &&
        typeof scheme.scheme === "string" &&
        scheme.scheme.toLowerCase() === "bearer",
    );
    expect(bearer.length).toBeGreaterThan(0);
  });

  test("every security requirement names a declared scheme", () => {
    const declared = Object.keys(doc.components.securitySchemes);
    const requirements = [
      ...doc.security,
      ...Object.values(doc.paths).flatMap((item) => item.get.security),
    ];
    for (const requirement of requirements) {
      for (const name of Object.keys(requirement))
        expect(declared).toContain(name);
    }
  });

  test("every templated path segment has a required path parameter", () => {
    for (const [path, item] of Object.entries(doc.paths)) {
      const templated = [...path.matchAll(/\{([^}]+)\}/g)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      );
      const declared = item.get.parameters
        .filter((parameter) => parameter.in === "path" && parameter.required)
        .map((parameter) => parameter.name);
      expect(declared.sort()).toEqual(templated.sort());
    }
  });

  test("operation ids are unique", () => {
    const ids = Object.values(doc.paths).map((item) => item.get.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
