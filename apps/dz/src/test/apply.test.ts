import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  bucketFixture,
  changeFixture,
  groupFixture,
  postgresFixture,
  redisFixture,
} from "./fixtures";
import {
  apiError,
  bodyOf,
  FakeApi,
  isRecord,
  only,
  PREFIX,
  Sandbox,
  summarize,
} from "./harness";

setDefaultTimeout(40_000);

const P = "/resourceGroups/prod/providers";
const NEW_DB = `${P}/Deniz.Data/postgresDatabases/new-db`;
const CACHE = `${P}/Deniz.Data/redisCaches/cache`;
const ASSETS = `${P}/Deniz.Storage/buckets/assets`;
const OLD_DB = `${P}/Deniz.Data/postgresDatabases/old-db`;
const KEPT = `${P}/Deniz.Storage/buckets/kept`;

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  for (const name of ["prod", "staging", "dev", "nested"]) {
    api.addGroup(groupFixture(name));
  }
  api.addResource(redisFixture("prod", "cache", 'W/"4"'));
  api.addResource(bucketFixture("prod", "assets", 'W/"2"'));
  api.addResource(postgresFixture("prod", "old-db", 'W/"7"'));
  api.addResource(bucketFixture("prod", "kept", 'W/"1"'));
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

const FULL_MANIFEST = `group: prod
resources:
  - id: ${NEW_DB}
    operation: put
    properties:
      server: shared
      database: new_db
      username: null
  - id: ${CACHE}
    operation: patch
    properties:
      keyPrefix: "next:"
  - id: ${ASSETS}
    operation: delete
  - id: ${OLD_DB}
    operation: delete
  - id: ${KEPT}
    operation: put
    properties:
      bucket: prod-kept
`;

function fullPlan() {
  return summarize([
    changeFixture(NEW_DB, "Deniz.Data/postgresDatabases", "create", {
      operation: "put",
    }),
    changeFixture(CACHE, "Deniz.Data/redisCaches", "modify", {
      operation: "patch",
      etag: 'W/"4"',
    }),
    changeFixture(ASSETS, "Deniz.Storage/buckets", "delete", {
      etag: 'W/"2"',
      confirmationRequired: false,
    }),
    changeFixture(OLD_DB, "Deniz.Data/postgresDatabases", "delete", {
      etag: 'W/"7"',
      confirmationRequired: true,
    }),
    changeFixture(KEPT, "Deniz.Storage/buckets", "noChange", {
      etag: 'W/"1"',
    }),
  ]);
}

async function writeManifest(name: string, content: string): Promise<string> {
  const file = join(sandbox.root, name);
  await Bun.write(file, content);
  return file;
}

function whatIfGroups(): string[] {
  return api
    .platform("POST")
    .map(
      (r) =>
        /^\/platform\/v1\/resourceGroups\/([^/]+)\/whatIf$/.exec(r.path)?.[1],
    )
    .filter((g): g is string => g !== undefined);
}

function resourceWrites() {
  return api.writes().filter((r) => r.path.includes("/providers/"));
}

describe("dz apply planning", () => {
  test("posts the manifest's resources and mode to the group's whatIf", async () => {
    const file = await writeManifest(
      "m.yaml",
      `group: prod
mode: complete
resources:
  - id: ${KEPT}
    operation: put
    properties:
      bucket: prod-kept
`,
    );
    const result = await sandbox.run(api, ["apply", "-f", file, "--what-if"]);
    expect(result.exitCode).toBe(0);
    const plan = only(api.platform("POST", "/resourceGroups/prod/whatIf"));
    expect(bodyOf(plan)).toMatchObject({
      mode: "complete",
      resources: [
        { id: KEPT, operation: "put", properties: { bucket: "prod-kept" } },
      ],
    });
  });

  test("--what-if prints the plan, writes nothing and exits 0", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, ["apply", "-f", file, "--what-if"]);
    expect(result.exitCode).toBe(0);
    expect(api.writes()).toHaveLength(0);
    expect(result.stdout).toContain("new-db");
    expect(result.stdout).toContain("old-db");
  });

  test("--what-if --detailed-exitcode exits 3 when the plan has changes", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, [
      "apply",
      "-f",
      file,
      "--what-if",
      "--detailed-exitcode",
    ]);
    expect(result.exitCode).toBe(3);
    expect(api.writes()).toHaveLength(0);
  });

  test("--what-if --detailed-exitcode exits 0 when nothing changes", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(KEPT, "Deniz.Storage/buckets", "noChange", {
          etag: 'W/"1"',
        }),
      ]);
    const file = await writeManifest(
      "m.yaml",
      `group: prod
resources:
  - id: ${KEPT}
    operation: put
    properties:
      bucket: prod-kept
`,
    );
    const result = await sandbox.run(api, [
      "apply",
      "-f",
      file,
      "--what-if",
      "--detailed-exitcode",
    ]);
    expect(result.exitCode).toBe(0);
  });

  test("a plan with no changes exits 0 without --yes and writes nothing", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(KEPT, "Deniz.Storage/buckets", "noChange", {
          etag: 'W/"1"',
        }),
      ]);
    const file = await writeManifest(
      "m.yaml",
      `group: prod
resources:
  - id: ${KEPT}
    operation: put
    properties:
      bucket: prod-kept
`,
    );
    const result = await sandbox.run(api, ["apply", "-f", file]);
    expect(result.exitCode).toBe(0);
    expect(api.writes()).toHaveLength(0);
  });

  test("a blocked change fails APPLY_BLOCKED and writes nothing, even with --yes", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(NEW_DB, "Deniz.Data/postgresDatabases", "create"),
        changeFixture(ASSETS, "Deniz.Storage/buckets", "delete", {
          blockedBy: { code: "RESOURCE_LOCKED", message: "prod is locked" },
        }),
      ]);
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("APPLY_BLOCKED");
    expect(api.writes()).toHaveLength(0);
  });

  test("changes off a terminal without --yes are a usage error", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, ["apply", "-f", file]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("a directory applies every yaml, yml and json file in it, not nested ones", async () => {
    const dir = join(sandbox.root, "manifests");
    await mkdir(join(dir, "sub"), { recursive: true });
    const entry = (group: string, name: string) =>
      `${JSON.stringify({
        group,
        resources: [
          {
            id: `/resourceGroups/${group}/providers/Deniz.Storage/buckets/${name}`,
            operation: "put",
            properties: { bucket: name },
          },
        ],
      })}\n`;
    await Bun.write(join(dir, "a.yaml"), entry("prod", "a-bucket"));
    await Bun.write(join(dir, "b.yml"), entry("staging", "b-bucket"));
    await Bun.write(join(dir, "c.json"), entry("dev", "c-bucket"));
    await Bun.write(join(dir, "notes.txt"), "not a manifest {");
    await Bun.write(join(dir, "sub", "d.yaml"), entry("nested", "d-bucket"));
    const result = await sandbox.run(api, ["apply", "-f", dir, "--what-if"]);
    expect(result.exitCode).toBe(0);
    expect(whatIfGroups().sort()).toEqual(["dev", "prod", "staging"]);
  });

  test("-f - reads the manifest from stdin", async () => {
    const result = await sandbox.run(api, ["apply", "-f", "-", "--what-if"], {
      stdin: `group: prod
resources:
  - id: ${KEPT}
    operation: put
    properties:
      bucket: prod-kept
`,
    });
    expect(result.exitCode).toBe(0);
    expect(
      bodyOf(only(api.platform("POST", "/resourceGroups/prod/whatIf"))),
    ).toMatchObject({ resources: [{ id: KEPT }] });
  });

  test("a missing group is planned as a create and nothing is written under --what-if", async () => {
    const file = await writeManifest(
      "m.yaml",
      `group: fresh
tags:
  env: dev
resources:
  - id: /resourceGroups/fresh/providers/Deniz.Storage/buckets/media
    operation: put
    properties:
      bucket: fresh-media
`,
    );
    const result = await sandbox.run(api, [
      "apply",
      "-f",
      file,
      "--what-if",
      "--detailed-exitcode",
    ]);
    expect(result.exitCode).toBe(3);
    expect(api.writes()).toHaveLength(0);
    expect(result.stdout).toContain("fresh");
  });
});

describe("dz apply --yes", () => {
  test("applies creates and modifies in order, then deletes in reverse order", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(result.exitCode).toBe(0);
    expect(
      resourceWrites().map((r) => `${r.method} ${r.path.slice(PREFIX.length)}`),
    ).toEqual([
      `PUT ${NEW_DB}`,
      `PATCH ${CACHE}`,
      `DELETE ${OLD_DB}`,
      `DELETE ${ASSETS}`,
    ]);
  });

  test("a create sends If-None-Match: * and the manifest's properties", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    const put = only(api.platform("PUT", NEW_DB));
    expect(put.headers.get("if-none-match")).toBe("*");
    expect(bodyOf(put)).toMatchObject({
      properties: { server: "shared", database: "new_db", username: null },
    });
  });

  test("a modify carries the what-if etag as If-Match", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    const patch = only(api.platform("PATCH", CACHE));
    expect(patch.headers.get("if-match")).toBe('W/"4"');
    expect(bodyOf(patch)).toMatchObject({ properties: { keyPrefix: "next:" } });
  });

  test("deletes carry the what-if etag as If-Match", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(only(api.platform("DELETE", OLD_DB)).headers.get("if-match")).toBe(
      'W/"7"',
    );
    expect(only(api.platform("DELETE", ASSETS)).headers.get("if-match")).toBe(
      'W/"2"',
    );
  });

  test("a delete sends ?confirm=<name> only when the plan says confirmation is required", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(only(api.platform("DELETE", OLD_DB)).query.get("confirm")).toBe(
      "old-db",
    );
    expect(only(api.platform("DELETE", ASSETS)).query.has("confirm")).toBe(
      false,
    );
  });

  test("a noChange item is not written", async () => {
    api.whatIf = () => fullPlan();
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(api.writes().filter((r) => r.path.endsWith(KEPT))).toHaveLength(0);
  });

  test("stops at the first failed write and exits 1", async () => {
    api.whatIf = () => fullPlan();
    api.on("PUT", `${PREFIX}${NEW_DB}`, () =>
      apiError(409, "PHYSICAL_NAME_TAKEN", "new_db is taken"),
    );
    const file = await writeManifest("m.yaml", FULL_MANIFEST);
    const result = await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("PHYSICAL_NAME_TAKEN");
    expect(resourceWrites().map((r) => r.method)).toEqual(["PUT"]);
  });

  test("a missing group is created with the manifest's tags before its resources", async () => {
    const file = await writeManifest(
      "m.yaml",
      `group: fresh
tags:
  env: dev
resources:
  - id: /resourceGroups/fresh/providers/Deniz.Storage/buckets/media
    operation: put
    properties:
      bucket: fresh-media
`,
    );
    const result = await sandbox.run(api, ["apply", "-f", file, "--yes"]);
    expect(result.exitCode).toBe(0);
    const writes = api.writes();
    const groupPut = writes.findIndex(
      (r) => r.method === "PUT" && r.path === `${PREFIX}/resourceGroups/fresh`,
    );
    const resourcePut = writes.findIndex(
      (r) =>
        r.method === "PUT" &&
        r.path ===
          `${PREFIX}/resourceGroups/fresh/providers/Deniz.Storage/buckets/media`,
    );
    expect(groupPut).toBeGreaterThanOrEqual(0);
    expect(resourcePut).toBeGreaterThan(groupPut);
    const body = bodyOf(writes[groupPut] ?? only([]));
    expect(isRecord(body) ? body.tags : undefined).toEqual({ env: "dev" });
    expect(writes[resourcePut]?.headers.get("if-none-match")).toBe("*");
  });
});
