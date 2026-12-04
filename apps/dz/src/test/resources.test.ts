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
import { join } from "node:path";
import type { ResourceReference } from "@repo/schemas/platform";

import {
  bucketFixture,
  changeFixture,
  domainFixture,
  groupFixture,
  postgresFixture,
  redisFixture,
  siteFixture,
} from "./fixtures";
import {
  apiError,
  bodyOf,
  errorLine,
  FakeApi,
  json,
  objectsIn,
  only,
  PREFIX,
  parseJson,
  Sandbox,
  summarize,
} from "./harness";

setDefaultTimeout(40_000);

const DB_PATH =
  "/resourceGroups/prod/providers/Deniz.Data/postgresDatabases/app-db";
const BUCKET_PATH =
  "/resourceGroups/prod/providers/Deniz.Storage/buckets/assets";

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addGroup(groupFixture("staging"));
  api.addResource(postgresFixture("prod", "app-db"));
  api.addResource(bucketFixture("prod", "assets"));
  api.addResource(siteFixture("prod", "web"));
  api.addResource(domainFixture("prod", "web", "www.example.com"));
  api.addResource(postgresFixture("staging", "stage-db"));
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

describe("resource ids", () => {
  test("show accepts a full /resourceGroups/... id", async () => {
    const result = await sandbox.run(api, ["resource", "show", DB_PATH]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", DB_PATH)).toHaveLength(1);
    expect(result.stdout).toContain("app-db");
  });

  test("a Provider/type/name id is completed with -g", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "show",
      "Deniz.Data/postgresDatabases/app-db",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", DB_PATH)).toHaveLength(1);
  });

  test("a child id Provider/type/name/child/name is completed with -g", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "show",
      "Deniz.Web/sites/web/domains/www.example.com",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform(
        "GET",
        "/resourceGroups/prod/providers/Deniz.Web/sites/web/domains/www.example.com",
      ),
    ).toHaveLength(1);
  });

  test("show -o json prints the resource exactly as the API returned it", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "show",
      DB_PATH,
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual(postgresFixture("prod", "app-db"));
  });
});

describe("resource list", () => {
  test("with -g lists that group only", async () => {
    const result = await sandbox.run(api, ["resource", "list", "-g", "prod"]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", "/resourceGroups/prod/resources")).toHaveLength(
      1,
    );
    expect(
      api.platform("GET", "/resourceGroups/staging/resources"),
    ).toHaveLength(0);
    expect(result.stdout).toContain("app-db");
    expect(result.stdout).not.toContain("stage-db");
  });

  test("without a group walks every group", async () => {
    const result = await sandbox.run(api, ["resource", "list"]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", "/resourceGroups/prod/resources")).toHaveLength(
      1,
    );
    expect(
      api.platform("GET", "/resourceGroups/staging/resources"),
    ).toHaveLength(1);
    expect(result.stdout).toContain("app-db");
    expect(result.stdout).toContain("stage-db");
  });

  test("--type, --children and --deleted become query parameters", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "list",
      "-g",
      "prod",
      "--type",
      "Deniz.Web/sites/domains",
      "--children",
      "--deleted",
    ]);
    expect(result.exitCode).toBe(0);
    const query = only(
      api.platform("GET", "/resourceGroups/prod/resources"),
    ).query;
    expect(query.get("type")).toBe("Deniz.Web/sites/domains");
    expect(query.get("children")).toBe("true");
    expect(query.get("deleted")).toBe("true");
  });

  test("an empty group prints - in table mode", async () => {
    api.addGroup(groupFixture("empty"));
    const result = await sandbox.run(api, ["resource", "list", "-g", "empty"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("-");
  });
});

describe("resource put", () => {
  test("--set parses JSON values and keeps other values as strings; --tag sets tags", async () => {
    api.on(
      "PUT",
      `${PREFIX}/resourceGroups/prod/providers/Deniz.Data/redisCaches/cache`,
      () => json(201, redisFixture("prod", "cache")),
    );
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Data/redisCaches/cache",
      "-g",
      "prod",
      "--set",
      "server=shared",
      "--set",
      "port=6380",
      "--set",
      "enabled=true",
      "--set",
      'labels=["a","b"]',
      "--tag",
      "env=prod",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.Data/redisCaches/cache",
      ),
    );
    expect(bodyOf(put)).toEqual({
      tags: { env: "prod" },
      properties: {
        server: "shared",
        port: 6380,
        enabled: true,
        labels: ["a", "b"],
      },
    });
  });

  test("-f reads a YAML body", async () => {
    const file = join(sandbox.root, "body.yaml");
    await Bun.write(
      file,
      "tags:\n  team: core\nproperties:\n  bucket: prod-media\n",
    );
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Storage/buckets/media",
      "-g",
      "prod",
      "-f",
      file,
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.Storage/buckets/media",
      ),
    );
    expect(bodyOf(put)).toEqual({
      tags: { team: "core" },
      properties: { bucket: "prod-media" },
    });
  });

  test("-f - reads a JSON body from stdin", async () => {
    const result = await sandbox.run(
      api,
      [
        "resource",
        "put",
        "Deniz.Storage/buckets/media",
        "-g",
        "prod",
        "-f",
        "-",
      ],
      { stdin: JSON.stringify({ properties: { bucket: "from-stdin" } }) },
    );
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.Storage/buckets/media",
      ),
    );
    expect(bodyOf(put)).toMatchObject({ properties: { bucket: "from-stdin" } });
  });

  test("--set adds to the properties read from -f", async () => {
    const file = join(sandbox.root, "body.json");
    await Bun.write(file, JSON.stringify({ properties: { bucket: "b1" } }));
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Storage/buckets/media",
      "-g",
      "prod",
      "-f",
      file,
      "--set",
      "region=eu",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.Storage/buckets/media",
      ),
    );
    expect(bodyOf(put)).toMatchObject({
      properties: { bucket: "b1", region: "eu" },
    });
  });

  test("--create sends If-None-Match: *", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Storage/buckets/media",
      "-g",
      "prod",
      "--set",
      "bucket=x",
      "--create",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.Storage/buckets/media",
      ),
    );
    expect(put.headers.get("if-none-match")).toBe("*");
  });

  test("--create on an existing resource fails with the API's code", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "put",
      BUCKET_PATH,
      "--set",
      "bucket=x",
      "--create",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("RESOURCE_EXISTS");
  });

  test("--if-match sends If-Match", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "put",
      BUCKET_PATH,
      "--set",
      "bucket=x",
      "--if-match",
      'W/"2"',
    ]);
    expect(result.exitCode).toBe(0);
    expect(only(api.platform("PUT", BUCKET_PATH)).headers.get("if-match")).toBe(
      'W/"2"',
    );
  });

  test("-o json prints the written resource", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "put",
      BUCKET_PATH,
      "--set",
      "bucket=renamed",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toMatchObject({
      id: BUCKET_PATH,
      properties: { bucket: "renamed" },
      etag: 'W/"3"',
    });
  });
});

describe("resource patch", () => {
  test("reads the etag first and sends it as If-Match", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "patch",
      BUCKET_PATH,
      "--set",
      "bucket=patched",
    ]);
    expect(result.exitCode).toBe(0);
    const ordered = api
      .platform()
      .filter((r) => r.path === `${PREFIX}${BUCKET_PATH}`);
    expect(ordered.map((r) => r.method)).toEqual(["GET", "PATCH"]);
    const patch = only(api.platform("PATCH", BUCKET_PATH));
    expect(patch.headers.get("if-match")).toBe('W/"2"');
    expect(bodyOf(patch)).toMatchObject({
      properties: { bucket: "patched" },
    });
  });

  test("--if-match skips the read and uses the given etag", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "patch",
      BUCKET_PATH,
      "--set",
      "bucket=patched",
      "--if-match",
      'W/"2"',
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", BUCKET_PATH)).toHaveLength(0);
    expect(
      only(api.platform("PATCH", BUCKET_PATH)).headers.get("if-match"),
    ).toBe('W/"2"');
  });

  test("with nothing to change is a usage error and sends no PATCH", async () => {
    const result = await sandbox.run(api, ["resource", "patch", BUCKET_PATH]);
    expect(result.exitCode).toBe(2);
    expect(api.platform("PATCH")).toHaveLength(0);
  });

  test("a tag-only patch sends the tags", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "patch",
      BUCKET_PATH,
      "--tag",
      "tier=hot",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("PATCH", BUCKET_PATH)))).toMatchObject({
      tags: { tier: "hot" },
    });
  });
});

describe("resource delete, recover, purge", () => {
  test("delete sends ?confirm=<name> and prints {id, deleted:true}", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "delete",
      DB_PATH,
      "--confirm",
      "app-db",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const del = only(api.platform("DELETE", DB_PATH));
    expect(del.query.get("confirm")).toBe("app-db");
    expect(parseJson(result.stdout)).toEqual({ id: DB_PATH, deleted: true });
  });

  test("delete with a mismatched --confirm is a usage error", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "delete",
      DB_PATH,
      "--confirm",
      "other-db",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("delete without --confirm off a terminal is a usage error", async () => {
    const result = await sandbox.run(api, ["resource", "delete", DB_PATH]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("delete of a child confirms with the child's name", async () => {
    const id =
      "/resourceGroups/prod/providers/Deniz.Web/sites/web/domains/www.example.com";
    const result = await sandbox.run(api, [
      "resource",
      "delete",
      id,
      "--confirm",
      "www.example.com",
    ]);
    expect(result.exitCode).toBe(0);
    expect(only(api.platform("DELETE", id)).query.get("confirm")).toBe(
      "www.example.com",
    );
  });

  test("recover POSTs to the resource's recover action", async () => {
    api.resources.delete(DB_PATH);
    api.deleted.set(DB_PATH, postgresFixture("prod", "app-db"));
    const result = await sandbox.run(api, ["resource", "recover", DB_PATH]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("POST", `${DB_PATH}/recover`)).toHaveLength(1);
  });

  test("purge POSTs with ?confirm=<name>", async () => {
    api.resources.delete(DB_PATH);
    api.deleted.set(DB_PATH, postgresFixture("prod", "app-db"));
    const result = await sandbox.run(api, [
      "resource",
      "purge",
      DB_PATH,
      "--confirm",
      "app-db",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      only(api.platform("POST", `${DB_PATH}/purge`)).query.get("confirm"),
    ).toBe("app-db");
  });

  test("purge with a mismatched --confirm is a usage error", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "purge",
      DB_PATH,
      "--confirm",
      "nope",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });
});

describe("long-running writes", () => {
  test("a 202 is polled through Operation-Location to Succeeded, then the resource is re-read", async () => {
    api.asyncWrites = true;
    const id =
      "/resourceGroups/prod/providers/Deniz.Data/postgresDatabases/new-db";
    const result = await sandbox.run(api, [
      "resource",
      "put",
      id,
      "--set",
      "server=shared",
      "--set",
      "database=new_db",
      "--set",
      "username=null",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const polls = api
      .platform("GET")
      .filter((r) => r.path.includes("/operations/"));
    expect(polls).toHaveLength(2);
    const reads = api.platform("GET", id);
    expect(reads.length).toBeGreaterThanOrEqual(1);
    const lastPoll = polls.at(-1);
    const lastRead = reads.at(-1);
    expect(
      lastPoll &&
        lastRead &&
        api.requests.indexOf(lastRead) > api.requests.indexOf(lastPoll),
    ).toBe(true);
    const printed = objectsIn(parseJson(result.stdout)).filter(
      (o) => o.id === id,
    );
    expect(printed.length).toBeGreaterThan(0);
    for (const resource of printed) {
      expect(resource).toMatchObject({
        provisioningState: "Succeeded",
        properties: { server: "shared", database: "new_db" },
      });
    }
  });

  test("an operation that ends Failed exits 1 with the operation's error code", async () => {
    api.asyncWrites = true;
    api.asyncPlan = ["Running", "Failed"];
    api.asyncError = { code: "PROVISION_FAILED", message: "engine refused" };
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Data/postgresDatabases/new-db",
      "-g",
      "prod",
      "--set",
      "server=shared",
      "--set",
      "database=new_db",
      "--set",
      "username=null",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("PROVISION_FAILED", "engine refused"),
    );
  });

  test("an operation that ends Canceled exits 1 with the operation's error code", async () => {
    api.asyncWrites = true;
    api.asyncPlan = ["Canceled"];
    api.asyncError = { code: "OPERATION_CANCELED", message: "superseded" };
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Data/postgresDatabases/new-db",
      "-g",
      "prod",
      "--set",
      "server=shared",
      "--set",
      "database=new_db",
      "--set",
      "username=null",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("OPERATION_CANCELED");
  });

  test("--no-wait prints the operation without polling", async () => {
    api.asyncWrites = true;
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Data/postgresDatabases/new-db",
      "-g",
      "prod",
      "--set",
      "server=shared",
      "--set",
      "database=new_db",
      "--set",
      "username=null",
      "--no-wait",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const [operationId] = [...api.operations.keys()];
    expect(
      api.platform("GET").filter((r) => r.path.includes("/operations/")),
    ).toHaveLength(0);
    const operations = objectsIn(parseJson(result.stdout)).filter(
      (o) => o.id === operationId,
    );
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ status: "Accepted" });
  });

  test("an asynchronous delete waits for the operation and prints {id, deleted:true}", async () => {
    api.asyncWrites = true;
    const result = await sandbox.run(api, [
      "resource",
      "delete",
      DB_PATH,
      "--confirm",
      "app-db",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform("GET").filter((r) => r.path.includes("/operations/")),
    ).toHaveLength(2);
    expect(parseJson(result.stdout)).toEqual({ id: DB_PATH, deleted: true });
  });

  test("--timeout gives up on an operation that never settles", async () => {
    api.asyncWrites = true;
    api.asyncPlan = Array.from({ length: 1000 }, () => "Running" as const);
    const started = Date.now();
    const result = await sandbox.run(api, [
      "resource",
      "put",
      "Deniz.Data/postgresDatabases/new-db",
      "-g",
      "prod",
      "--set",
      "server=shared",
      "--set",
      "database=new_db",
      "--set",
      "username=null",
      "--timeout",
      "1",
    ]);
    expect(result.exitCode).toBe(1);
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

describe("resource what-if", () => {
  test("posts a put plan for the resource to the group's whatIf", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "what-if",
      BUCKET_PATH,
      "--set",
      "bucket=renamed",
    ]);
    expect(result.exitCode).toBe(0);
    const plan = only(api.platform("POST", "/resourceGroups/prod/whatIf"));
    expect(bodyOf(plan)).toMatchObject({
      resources: [
        {
          id: BUCKET_PATH,
          operation: "put",
          properties: { bucket: "renamed" },
        },
      ],
    });
    expect(api.writes()).toHaveLength(0);
  });

  test("--op delete plans a delete", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "what-if",
      BUCKET_PATH,
      "--op",
      "delete",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      bodyOf(only(api.platform("POST", "/resourceGroups/prod/whatIf"))),
    ).toMatchObject({ resources: [{ id: BUCKET_PATH, operation: "delete" }] });
  });

  test("--detailed-exitcode exits 3 when the plan has changes", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(BUCKET_PATH, "Deniz.Storage/buckets", "modify"),
      ]);
    const result = await sandbox.run(api, [
      "resource",
      "what-if",
      BUCKET_PATH,
      "--set",
      "bucket=renamed",
      "--detailed-exitcode",
    ]);
    expect(result.exitCode).toBe(3);
  });

  test("--detailed-exitcode exits 0 when nothing would change", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(BUCKET_PATH, "Deniz.Storage/buckets", "noChange"),
      ]);
    const result = await sandbox.run(api, [
      "resource",
      "what-if",
      BUCKET_PATH,
      "--set",
      "bucket=prod-assets",
      "--detailed-exitcode",
    ]);
    expect(result.exitCode).toBe(0);
  });

  test("without --detailed-exitcode a plan with changes exits 0", async () => {
    api.whatIf = () =>
      summarize([
        changeFixture(BUCKET_PATH, "Deniz.Storage/buckets", "modify"),
      ]);
    const result = await sandbox.run(api, [
      "resource",
      "what-if",
      BUCKET_PATH,
      "--set",
      "bucket=renamed",
    ]);
    expect(result.exitCode).toBe(0);
  });
});

describe("resource activity and references", () => {
  test("activity reads the resource's activity with caller and since", async () => {
    const result = await sandbox.run(api, [
      "resource",
      "activity",
      DB_PATH,
      "--caller",
      "mcp",
      "--since",
      "2026-11-01T00:00:00Z",
    ]);
    expect(result.exitCode).toBe(0);
    const call = only(api.platform("GET", `${DB_PATH}/activity`));
    expect(call.query.get("caller")).toBe("mcp");
    expect(call.query.get("since")).toBe("2026-11-01T00:00:00Z");
  });

  test("references sends --direction and prints the edges", async () => {
    const edge: ResourceReference = {
      id: "f2b0c1d4-3a2b-4c5d-8e9f-0a1b2c3d4e5f",
      from: "/resourceGroups/prod/providers/Deniz.Web/sites/web",
      to: DB_PATH,
      kind: "connection",
      envPrefix: "",
      scope: "both",
      crossGroup: false,
      createdAt: "2026-11-01T10:00:00.000Z",
    };
    api.references.set(DB_PATH, [edge]);
    const result = await sandbox.run(api, [
      "resource",
      "references",
      DB_PATH,
      "--direction",
      "outbound",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      only(api.platform("GET", `${DB_PATH}/references`)).query.get("direction"),
    ).toBe("outbound");
    expect(JSON.stringify(parseJson(result.stdout))).toContain(edge.id);
  });

  test("an API error on a write is passed through", async () => {
    api.on("PUT", `${PREFIX}${BUCKET_PATH}`, () =>
      apiError(409, "RESOURCE_LOCKED", "Group prod is ReadOnly"),
    );
    const result = await sandbox.run(api, [
      "resource",
      "put",
      BUCKET_PATH,
      "--set",
      "bucket=x",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("RESOURCE_LOCKED", "Group prod is ReadOnly"),
    );
  });
});
