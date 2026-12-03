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
import type { ActivityEntry } from "@repo/schemas/platform";

import { groupFixture, postgresFixture } from "./fixtures";
import {
  apiError,
  bodyOf,
  errorLine,
  FakeApi,
  PREFIX,
  parseJson,
  Sandbox,
  SYSTEM,
} from "./harness";

setDefaultTimeout(30_000);

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  for (const name of ["prod", "staging", "web"]) {
    api.addGroup(groupFixture(name));
    api.addResource(postgresFixture(name, `${name}-db`));
  }
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function listedGroups(): string[] {
  return api
    .platform("GET")
    .map(
      (r) =>
        /^\/platform\/v1\/resourceGroups\/([^/]+)\/resources$/.exec(
          r.path,
        )?.[1],
    )
    .filter((g): g is string => g !== undefined);
}

describe("dz config", () => {
  test("a configured group is the default for commands", async () => {
    const set = await sandbox.run(api, ["config", "set", "group", "staging"], {
      auth: "none",
    });
    expect(set.exitCode).toBe(0);
    const result = await sandbox.run(api, ["resource", "list"]);
    expect(result.exitCode).toBe(0);
    expect(listedGroups()).toEqual(["staging"]);
  });

  test("DZ_GROUP overrides the configured group", async () => {
    await sandbox.run(api, ["config", "set", "group", "staging"], {
      auth: "none",
    });
    const result = await sandbox.run(api, ["resource", "list"], {
      env: { DZ_GROUP: "web" },
    });
    expect(result.exitCode).toBe(0);
    expect(listedGroups()).toEqual(["web"]);
  });

  test("-g overrides DZ_GROUP", async () => {
    const result = await sandbox.run(api, ["resource", "list", "-g", "prod"], {
      env: { DZ_GROUP: "web" },
    });
    expect(result.exitCode).toBe(0);
    expect(listedGroups()).toEqual(["prod"]);
  });

  test("--group is the long form of -g", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "list",
      "--group",
      "staging",
    ]);
    expect(result.exitCode).toBe(0);
    expect(listedGroups()).toEqual(["staging"]);
  });

  test("setting a key without a value clears it", async () => {
    await sandbox.run(api, ["config", "set", "group", "staging"], {
      auth: "none",
    });
    const clear = await sandbox.run(api, ["config", "set", "group"], {
      auth: "none",
    });
    expect(clear.exitCode).toBe(0);
    const result = await sandbox.run(api, ["resource", "list"]);
    expect(result.exitCode).toBe(0);
    expect(listedGroups().sort()).toEqual(["prod", "staging", "web"]);
  });

  test("config list shows what was set", async () => {
    await sandbox.run(api, ["config", "set", "group", "staging"], {
      auth: "none",
    });
    await sandbox.run(api, ["config", "set", "client-id", "my-native"], {
      auth: "none",
    });
    const result = await sandbox.run(api, ["config", "list"], { auth: "none" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("staging");
    expect(result.stdout).toContain("my-native");
  });

  test("a configured api-url is used when DZ_API_URL is unset", async () => {
    await sandbox.run(api, ["config", "set", "api-url", api.url], {
      auth: "none",
    });
    const result = await sandbox.run(api, ["group", "list"], {
      env: { DZ_API_URL: undefined },
    });
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", "/resourceGroups")).toHaveLength(1);
  });

  test("DZ_API_URL overrides the configured api-url", async () => {
    await sandbox.run(api, ["config", "set", "api-url", "http://127.0.0.1:9"], {
      auth: "none",
    });
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", "/resourceGroups")).toHaveLength(1);
  });
});

describe("dz group", () => {
  test("show prints the group and its locks", async () => {
    api.locks.set("prod", [
      {
        id: "0b9c3a0e-6a52-4d7a-9a55-0f1f1f6d2a11",
        scope: "/resourceGroups/prod",
        level: "CanNotDelete",
        notes: "keep",
        systemData: SYSTEM,
      },
    ]);
    const result = await sandbox.run(api, ["group", "show", "prod"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("prod");
    expect(result.stdout).toContain("CanNotDelete");
    expect(api.platform("GET", "/resourceGroups/prod")).toHaveLength(1);
    expect(api.platform("GET", "/resourceGroups/prod/locks")).toHaveLength(1);
  });

  test("show -o json includes the lock", async () => {
    api.locks.set("prod", [
      {
        id: "0b9c3a0e-6a52-4d7a-9a55-0f1f1f6d2a11",
        scope: "/resourceGroups/prod",
        level: "ReadOnly",
        notes: null,
        systemData: SYSTEM,
      },
    ]);
    const result = await sandbox.run(api, [
      "group",
      "show",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const parsed = parseJson(result.stdout);
    expect(JSON.stringify(parsed)).toContain(
      "0b9c3a0e-6a52-4d7a-9a55-0f1f1f6d2a11",
    );
    expect(JSON.stringify(parsed)).toContain("/resourceGroups/prod");
  });

  test("create PUTs the group with If-None-Match: * and its tags", async () => {
    const result = await sandbox.run(api, [
      "group",
      "create",
      "fresh",
      "--tag",
      "env=dev",
      "--tag",
      "owner=deniz",
    ]);
    expect(result.exitCode).toBe(0);
    const puts = api.platform("PUT", "/resourceGroups/fresh");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.headers.get("if-none-match")).toBe("*");
    expect(bodyOf(puts[0] ?? fail())).toMatchObject({
      tags: { env: "dev", owner: "deniz" },
    });
  });

  test("create of an existing group passes the API error code through", async () => {
    const result = await sandbox.run(api, ["group", "create", "prod"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("RESOURCE_EXISTS", "Resource group prod already exists"),
    );
  });

  test("delete with a matching --confirm deletes and prints {id, deleted:true}", async () => {
    const result = await sandbox.run(api, [
      "group",
      "delete",
      "web",
      "--confirm",
      "web",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("DELETE", "/resourceGroups/web")).toHaveLength(1);
    expect(parseJson(result.stdout)).toEqual({
      id: "/resourceGroups/web",
      deleted: true,
    });
  });

  test("delete with a mismatched --confirm is a usage error and deletes nothing", async () => {
    const result = await sandbox.run(api, [
      "group",
      "delete",
      "web",
      "--confirm",
      "prod",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("delete without --confirm off a terminal is a usage error", async () => {
    const result = await sandbox.run(api, ["group", "delete", "web"]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("lock defaults to CanNotDelete and sends the notes", async () => {
    const result = await sandbox.run(api, [
      "group",
      "lock",
      "prod",
      "--notes",
      "production data",
    ]);
    expect(result.exitCode).toBe(0);
    const puts = api.platform("PUT", "/resourceGroups/prod/locks/CanNotDelete");
    expect(puts).toHaveLength(1);
    expect(bodyOf(puts[0] ?? fail())).toEqual({ notes: "production data" });
  });

  test("lock --level ReadOnly puts a ReadOnly lock", async () => {
    const result = await sandbox.run(api, [
      "group",
      "lock",
      "prod",
      "--level",
      "ReadOnly",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform("PUT", "/resourceGroups/prod/locks/ReadOnly"),
    ).toHaveLength(1);
  });

  test("lock --remove deletes the CanNotDelete lock by default", async () => {
    const result = await sandbox.run(api, [
      "group",
      "lock",
      "prod",
      "--remove",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform("DELETE", "/resourceGroups/prod/locks/CanNotDelete"),
    ).toHaveLength(1);
    expect(api.platform("PUT")).toHaveLength(0);
  });

  test("lock --remove --level ReadOnly deletes the ReadOnly lock", async () => {
    const result = await sandbox.run(api, [
      "group",
      "lock",
      "prod",
      "--remove",
      "--level",
      "ReadOnly",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform("DELETE", "/resourceGroups/prod/locks/ReadOnly"),
    ).toHaveLength(1);
  });

  test("activity forwards caller and since", async () => {
    api.activity = [activityEntry(0)];
    const result = await sandbox.run(api, [
      "group",
      "activity",
      "prod",
      "--caller",
      "cli",
      "--since",
      "2026-11-30T00:00:00Z",
    ]);
    expect(result.exitCode).toBe(0);
    const calls = api.platform("GET", "/resourceGroups/prod/activity");
    expect(calls).toHaveLength(1);
    const query = calls[0]?.query;
    expect(query?.get("caller")).toBe("cli");
    expect(query?.get("since")).toBe("2026-11-30T00:00:00Z");
    expect(result.stdout).toContain("act-0-write");
  });

  test("activity --limit shows at most that many entries, newest first", async () => {
    api.activity = Array.from({ length: 10 }, (_, index) =>
      activityEntry(index),
    );
    const result = await sandbox.run(api, [
      "group",
      "activity",
      "prod",
      "--limit",
      "7",
    ]);
    expect(result.exitCode).toBe(0);
    for (let index = 0; index < 10; index += 1) {
      const shown = result.stdout.includes(`act-${index}-write`);
      expect({ index, shown }).toEqual({ index, shown: index < 7 });
    }
  });

  test("show of a missing group passes the API error through", async () => {
    api.on("GET", `${PREFIX}/resourceGroups/ghost`, () =>
      apiError(404, "GROUP_NOT_FOUND", "nope"),
    );
    const result = await sandbox.run(api, ["group", "show", "ghost"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(errorLine("GROUP_NOT_FOUND", "nope"));
  });
});

function activityEntry(index: number): ActivityEntry {
  return {
    id: `6a1f7c55-1e1e-4a3a-8f88-5a1b2c3d4e${String(index).padStart(2, "0")}`,
    ts: `2026-12-01T09:${String(59 - index).padStart(2, "0")}:00.000Z`,
    caller: "cli",
    action: `act-${index}-write`,
    resourceId:
      "/resourceGroups/prod/providers/Deniz.Data/postgresDatabases/prod-db",
    group: "prod",
    beforeEtag: 'W/"1"',
    afterEtag: 'W/"2"',
    operationId: null,
  };
}

function fail(): never {
  throw new Error("expected a recorded request");
}
