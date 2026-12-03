import { describe, expect, test } from "bun:test";

import { buildPlatformOpenApiDocument } from "./index";

const METHODS = ["get", "put", "patch", "post", "delete"] as const;
type Method = (typeof METHODS)[number];

const GROUP = "/resourceGroups/\\{[^}]+\\}";
const RESOURCE = `${GROUP}/providers/\\{[^}]+\\}/\\{[^}]+\\}/\\{[^}]+\\}`;
const CHILD = `${RESOURCE}/\\{[^}]+\\}/\\{[^}]+\\}`;
const PARAM = "\\{[^}]+\\}";

describe("buildPlatformOpenApiDocument covers the write surface", () => {
  const doc = buildPlatformOpenApiDocument();
  const paths = Object.keys(doc.paths);

  function methodsOf(path: string): Method[] {
    const item = doc.paths[path];
    if (item === undefined) return [];
    return METHODS.filter((method) => item[method] !== undefined);
  }

  function only(pattern: string): string {
    const regex = new RegExp(`^${pattern}$`);
    const found = paths.filter((path) => regex.test(path));
    expect({ pattern, found: found.length }).toEqual({ pattern, found: 1 });
    return found[0] ?? "";
  }

  const cases: [string, string, Method[]][] = [
    ["group", GROUP, ["put", "patch", "delete"]],
    ["resource", RESOURCE, ["put", "patch", "delete"]],
    ["child resource", CHILD, ["put", "patch", "delete"]],
    ["operation list", "/operations", ["get"]],
    ["operation poll", `/operations/${PARAM}`, ["get"]],
    ["what-if", `${GROUP}/whatIf`, ["post"]],
    ["group locks", `${GROUP}/locks`, ["get"]],
    ["group lock", `${GROUP}/locks/${PARAM}`, ["put", "delete"]],
    ["resource locks", `${RESOURCE}/locks`, ["get"]],
    ["resource lock", `${RESOURCE}/locks/${PARAM}`, ["put", "delete"]],
    ["child locks", `${CHILD}/locks`, ["get"]],
    ["child lock", `${CHILD}/locks/${PARAM}`, ["put", "delete"]],
    ["group activity", `${GROUP}/activity`, ["get"]],
    ["resource activity", `${RESOURCE}/activity`, ["get"]],
    ["child activity", `${CHILD}/activity`, ["get"]],
    ["recover", `${RESOURCE}/recover`, ["post"]],
    ["purge", `${RESOURCE}/purge`, ["post"]],
  ];

  for (const [label, pattern, methods] of cases) {
    test(`documents ${label} with ${methods.join(", ").toUpperCase()}`, () => {
      const path = only(pattern);
      const declared = methodsOf(path);
      for (const method of methods) {
        expect({ path, method, declared: declared.includes(method) }).toEqual({
          path,
          method,
          declared: true,
        });
      }
    });
  }

  test("the What-if path is a POST only", () => {
    expect(methodsOf(only(`${GROUP}/whatIf`))).toEqual(["post"]);
  });

  test("recover and purge are POST only", () => {
    expect(methodsOf(only(`${RESOURCE}/recover`))).toEqual(["post"]);
    expect(methodsOf(only(`${RESOURCE}/purge`))).toEqual(["post"]);
  });
});
