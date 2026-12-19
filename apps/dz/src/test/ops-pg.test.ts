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
import type {
  Resource as LegacyResource,
  ResourceCredentials,
} from "@repo/schemas/cloud";

import { groupFixture, operationFixture, postgresFixture } from "./fixtures";
import { errorLine, FakeApi, json, only, parseJson, Sandbox } from "./harness";

setDefaultTimeout(40_000);

const OP = "3f2a9c1e-7b4d-4e8f-9a6b-1c2d3e4f5a6b";
const LEGACY_ID = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const PASSWORD = "s3cr3t-pw-do-not-print";

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function opPolls(): number {
  return api.platform("GET", `/operations/${OP}`).length;
}

describe("dz op", () => {
  test("show -o json prints the operation", async () => {
    const operation = operationFixture(OP, "Running");
    api.addOperation(operation);
    const result = await sandbox.run(api, ["op", "show", OP, "-o", "json"]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual(operation);
  });

  test("wait polls until Succeeded and exits 0", async () => {
    api.addOperation(operationFixture(OP, "Accepted"), [
      "Running",
      "Running",
      "Succeeded",
    ]);
    const result = await sandbox.run(api, ["op", "wait", OP]);
    expect(result.exitCode).toBe(0);
    expect(opPolls()).toBe(3);
  });

  test("wait exits 1 with the error code when the operation Failed", async () => {
    api.addOperation(operationFixture(OP, "Running"), ["Failed"], {
      code: "QUOTA_EXCEEDED",
      message: "No room on the engine",
    });
    const result = await sandbox.run(api, ["op", "wait", OP]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("QUOTA_EXCEEDED", "No room on the engine"),
    );
  });

  test("wait exits 1 when the operation was Canceled", async () => {
    api.addOperation(operationFixture(OP, "Running"), ["Canceled"], {
      code: "OPERATION_CANCELED",
      message: "Superseded",
    });
    const result = await sandbox.run(api, ["op", "wait", OP]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("OPERATION_CANCELED");
  });

  test("wait on an already finished operation returns at once", async () => {
    api.addOperation({
      ...operationFixture(OP, "Succeeded"),
      endedAt: "2026-12-01T10:00:05.000Z",
    });
    const result = await sandbox.run(api, ["op", "wait", OP]);
    expect(result.exitCode).toBe(0);
    expect(opPolls()).toBe(1);
  });

  test("wait --timeout gives up on an operation that never settles", async () => {
    api.addOperation(
      operationFixture(OP, "Running"),
      Array.from({ length: 1000 }, () => "Running" as const),
    );
    const started = Date.now();
    const result = await sandbox.run(api, ["op", "wait", OP, "--timeout", "1"]);
    expect(result.exitCode).toBe(1);
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

function legacyRow(id: string, name: string, database: string): LegacyResource {
  return {
    id,
    kind: "postgres",
    name,
    engine: "postgres-17",
    bucket: null,
    database,
    username: `${database}_user`,
    connectionCount: 1,
    createdAt: "2026-10-01T10:00:00.000Z",
  };
}

function credentials(id: string): ResourceCredentials {
  return {
    resourceId: id,
    kind: "postgres",
    url: `postgres://shop_user:${PASSWORD}@pg.internal.example:5433/shop`,
    host: "pg.internal.example",
    port: 5433,
    username: "shop_user",
    password: PASSWORD,
    database: "shop",
    bucket: null,
    accessKeyId: null,
    secretAccessKey: null,
    apiKey: null,
  };
}

describe("dz pg connect --print", () => {
  beforeEach(() => {
    api.addResource(postgresFixture("prod", "shop"));
    api.on("POST", `/api/deploy/resources/${LEGACY_ID}/credentials`, () =>
      json(200, { data: credentials(LEGACY_ID) }),
    );
  });

  test("prints host, port, database and user, never the password", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, {
        data: { resources: [legacyRow(LEGACY_ID, "shop", "shop")] },
      }),
    );
    const result = await sandbox.run(api, [
      "pg",
      "connect",
      "shop",
      "-g",
      "prod",
      "--print",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("pg.internal.example");
    expect(result.stdout).toContain("5433");
    expect(result.stdout).toContain("shop");
    expect(result.stdout).toContain("shop_user");
    expect(result.stdout + result.stderr).not.toContain(PASSWORD);
  });

  test("with -o json still never prints the password", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, {
        data: { resources: [legacyRow(LEGACY_ID, "shop", "shop")] },
      }),
    );
    const result = await sandbox.run(api, [
      "pg",
      "connect",
      "shop",
      "-g",
      "prod",
      "--print",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(PASSWORD);
  });

  test("looks the database up by kind=postgres and search, then reveals that row's credentials", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, {
        data: { resources: [legacyRow(LEGACY_ID, "shop", "shop")] },
      }),
    );
    await sandbox.run(api, ["pg", "connect", "shop", "-g", "prod", "--print"]);
    const lookup = only(
      api.requests.filter((r) => r.path === "/api/deploy/resources"),
    );
    expect(lookup.method).toBe("GET");
    expect(lookup.query.get("kind")).toBe("postgres");
    expect(lookup.query.get("search")).toBe("shop");
    expect(
      api.requests.filter(
        (r) => r.path === `/api/deploy/resources/${LEGACY_ID}/credentials`,
      ),
    ).toHaveLength(1);
  });

  test("legacy deploy requests carry the caller header and a bearer token", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, {
        data: { resources: [legacyRow(LEGACY_ID, "shop", "shop")] },
      }),
    );
    await sandbox.run(api, ["pg", "connect", "shop", "-g", "prod", "--print"]);
    const legacy = api.requests.filter((r) => r.path.startsWith("/api/deploy"));
    expect(legacy.length).toBeGreaterThan(0);
    for (const request of legacy) {
      expect(request.headers.get("x-platform-caller")).toBe("cli");
      expect(request.headers.get("authorization") ?? "").toMatch(
        /^Bearer \S+$/,
      );
    }
  });

  test("no matching database fails DATABASE_NOT_FOUND", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, { data: { resources: [] } }),
    );
    const result = await sandbox.run(api, [
      "pg",
      "connect",
      "shop",
      "-g",
      "prod",
      "--print",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("DATABASE_NOT_FOUND");
  });

  test("more than one matching database fails AMBIGUOUS_DATABASE", async () => {
    api.on("GET", "/api/deploy/resources", () =>
      json(200, {
        data: {
          resources: [
            legacyRow(LEGACY_ID, "shop", "shop"),
            legacyRow("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", "shop", "shop"),
          ],
        },
      }),
    );
    const result = await sandbox.run(api, [
      "pg",
      "connect",
      "shop",
      "-g",
      "prod",
      "--print",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("AMBIGUOUS_DATABASE");
    expect(
      api.requests.filter((r) => r.path.endsWith("/credentials")),
    ).toHaveLength(0);
  });
});
