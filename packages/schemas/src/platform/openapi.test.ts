import { describe, expect, test } from "bun:test";

import {
  buildPlatformOpenApiDocument,
  PLATFORM_OPENAPI_VERSION,
} from "./index";

const RESOURCE_PATH =
  "/resourceGroups/{group}/providers/{provider}/{type}/{name}";
const CHILD_PATH = `${RESOURCE_PATH}/{childType}/{childName}`;
const SITE_PATH = "/resourceGroups/{group}/providers/Deniz.Web/sites/{name}";

const METHODS = ["get", "put", "patch", "post", "delete"] as const;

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
  const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      return operation === undefined ? [] : [{ path, method, operation }];
    }),
  );

  function methodsOf(path: string): string[] {
    const item = doc.paths[path];
    if (item === undefined) return [];
    return METHODS.filter((method) => item[method] !== undefined);
  }

  function pathMatching(pattern: RegExp): string {
    const found = paths.filter((path) => pattern.test(path));
    expect(found).toHaveLength(1);
    return found[0] ?? "";
  }

  test("declares OpenAPI 3.1.0", () => {
    expect(doc.openapi).toBe("3.1.0");
  });

  test("the contract version is 1.4.0 and is the document's info.version", () => {
    expect(PLATFORM_OPENAPI_VERSION).toBe("1.4.0");
    expect(doc.info.version).toBe("1.4.0");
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

  test("every path has at least one operation", () => {
    for (const path of paths) expect(methodsOf(path).length).toBeGreaterThan(0);
  });

  test("documents vault create-or-update as PUT", () => {
    const vault = pathMatching(
      /\/providers\/Deniz\.KeyVault\/vaults\/\{[^}]+\}$/,
    );
    expect(methodsOf(vault)).toContain("put");
  });

  test("documents vault rewrap as POST only", () => {
    const rewrap = pathMatching(/\/vaults\/\{[^}]+\}\/rewrap$/);
    expect(methodsOf(rewrap)).toEqual(["post"]);
  });

  test("documents the secret list as GET", () => {
    const list = pathMatching(/\/vaults\/\{[^}]+\}\/secrets$/);
    expect(methodsOf(list)).toContain("get");
  });

  test("documents secret PUT, PATCH and DELETE on the secret path", () => {
    const secret = pathMatching(/\/vaults\/\{[^}]+\}\/secrets\/\{[^}]+\}$/);
    const methods = methodsOf(secret);
    expect(methods).toContain("put");
    expect(methods).toContain("patch");
    expect(methods).toContain("delete");
  });

  test("documents reveal as POST only, never GET", () => {
    const reveal = pathMatching(
      /\/vaults\/\{[^}]+\}\/secrets\/\{[^}]+\}\/reveal$/,
    );
    expect(methodsOf(reveal)).toEqual(["post"]);
  });

  test("documents the version list and the version PATCH", () => {
    const versions = pathMatching(
      /\/vaults\/\{[^}]+\}\/secrets\/\{[^}]+\}\/versions$/,
    );
    expect(methodsOf(versions)).toContain("get");
    const version = pathMatching(
      /\/vaults\/\{[^}]+\}\/secrets\/\{[^}]+\}\/versions\/\{[^}]+\}$/,
    );
    expect(methodsOf(version)).toContain("patch");
  });

  test("documents console ticket minting as POST only on a site", () => {
    expect(methodsOf(`${SITE_PATH}/console/tickets`)).toEqual(["post"]);
  });

  test("documents the console WebSocket as a GET on a site", () => {
    const sockets = paths.filter(
      (path) =>
        path.startsWith(`${SITE_PATH}/console`) &&
        path !== `${SITE_PATH}/console/tickets`,
    );
    expect(sockets).toHaveLength(1);
    expect(methodsOf(sockets[0] ?? "")).toEqual(["get"]);
  });

  test("documents a site's runtime logs as GET only", () => {
    expect(methodsOf(`${SITE_PATH}/runtimeLogs`)).toEqual(["get"]);
  });

  test("documents a deployment's build logs as GET only", () => {
    expect(
      methodsOf(`${SITE_PATH}/deployments/{deploymentId}/buildLogs`),
    ).toEqual(["get"]);
  });

  test("documents deploy-now as POST only on a site", () => {
    expect(methodsOf(`${SITE_PATH}/deploy`)).toEqual(["post"]);
  });

  test("documents a 503 response on the site icon refresh", () => {
    const item = doc.paths[`${SITE_PATH}/icon`];
    expect(item).toBeDefined();
    const refreshes = METHODS.filter(
      (method) => method !== "get" && item?.[method] !== undefined,
    ).flatMap((method) => {
      const operation = item?.[method];
      return operation === undefined ? [] : [operation];
    });
    expect(refreshes).toHaveLength(1);
    expect(Object.keys(refreshes[0]?.responses ?? {})).toContain("503");
  });

  test("documents the GitHub connection as GET", () => {
    expect(methodsOf("/github/connection")).toContain("get");
  });

  test("documents the installation sync as POST only", () => {
    expect(methodsOf("/github/installations/sync")).toEqual(["post"]);
  });

  test("documents the repository list as GET", () => {
    expect(methodsOf("/github/repositories")).toContain("get");
  });

  test("documents a repository's branches, tree and detection as GET", () => {
    for (const leaf of ["branches", "tree", "detect"]) {
      expect(
        methodsOf(`/github/repositories/{owner}/{repo}/${leaf}`),
      ).toContain("get");
    }
  });

  test("documents repository badges as POST only", () => {
    expect(methodsOf("/github/badges")).toEqual(["post"]);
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

  test("every security requirement of every operation names a declared scheme", () => {
    const declared = Object.keys(doc.components.securitySchemes);
    const requirements = [
      ...doc.security,
      ...operations.flatMap(({ operation }) => operation.security),
    ];
    for (const requirement of requirements) {
      for (const name of Object.keys(requirement))
        expect(declared).toContain(name);
    }
  });

  test("every operation declares each templated path segment as a required path parameter", () => {
    for (const { path, operation } of operations) {
      const templated = [...path.matchAll(/\{([^}]+)\}/g)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      );
      const declared = operation.parameters
        .filter((parameter) => parameter.in === "path" && parameter.required)
        .map((parameter) => parameter.name);
      expect({ path, params: declared.sort() }).toEqual({
        path,
        params: templated.sort(),
      });
    }
  });

  test("operation ids are unique across every method", () => {
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(ids.length).toBeGreaterThan(paths.length);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
