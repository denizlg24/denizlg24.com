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

import { groupFixture } from "./fixtures";
import {
  apiError,
  errorLine,
  FakeApi,
  PREFIX,
  parseJson,
  Sandbox,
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
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

describe("global behaviour", () => {
  test("--version prints dz 0.1.0", async () => {
    const result = await sandbox.run(api, ["--version"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("dz 0.1.0");
  });

  test("an unknown command is a usage error", async () => {
    const result = await sandbox.run(api, ["frobnicate"]);
    expect(result.exitCode).toBe(2);
  });

  test("an unknown subcommand is a usage error", async () => {
    const result = await sandbox.run(api, ["group", "frobnicate"]);
    expect(result.exitCode).toBe(2);
  });

  test("an unknown flag is a usage error", async () => {
    const result = await sandbox.run(api, ["group", "list", "--bogus"]);
    expect(result.exitCode).toBe(2);
    expect(api.apiRequests()).toHaveLength(0);
  });

  test("a missing positional argument is a usage error", async () => {
    const result = await sandbox.run(api, ["group", "show"]);
    expect(result.exitCode).toBe(2);
    expect(api.apiRequests()).toHaveLength(0);
  });

  test("an unknown output format is a usage error", async () => {
    const result = await sandbox.run(api, ["group", "list", "-o", "xml"]);
    expect(result.exitCode).toBe(2);
  });

  test("a bare noun lists its subcommands and exits 2", async () => {
    const result = await sandbox.run(api, ["group"]);
    expect(result.exitCode).toBe(2);
    const text = result.stdout + result.stderr;
    for (const sub of [
      "list",
      "show",
      "create",
      "delete",
      "lock",
      "activity",
    ]) {
      expect(text).toContain(sub);
    }
  });

  test("a bare noun with --help exits 0", async () => {
    const result = await sandbox.run(api, ["vault", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).toContain("secret reveal");
  });

  test("every platform request carries x-platform-caller: cli and a bearer token", async () => {
    api.addGroup(groupFixture("prod"));
    api.addGroup(groupFixture("staging"));
    const result = await sandbox.run(api, ["resource", "list"]);
    expect(result.exitCode).toBe(0);
    const requests = api.apiRequests();
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.headers.get("x-platform-caller")).toBe("cli");
      expect(request.headers.get("authorization") ?? "").toMatch(
        /^Bearer \S+$/,
      );
    }
  });

  test("an API error prints error: CODE: message on stderr and exits 1", async () => {
    api.on("GET", `${PREFIX}/resourceGroups/ghost`, () =>
      apiError(404, "GROUP_NOT_FOUND", "Resource group ghost not found"),
    );
    const result = await sandbox.run(api, ["group", "show", "ghost"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("GROUP_NOT_FOUND", "Resource group ghost not found"),
    );
  });

  test("with -o json an API error is a JSON error object on stderr", async () => {
    api.on("GET", `${PREFIX}/resourceGroups/ghost`, () =>
      apiError(404, "GROUP_NOT_FOUND", "Resource group ghost not found"),
    );
    const result = await sandbox.run(api, [
      "group",
      "show",
      "ghost",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(1);
    expect(parseJson(result.stderr)).toMatchObject({
      error: {
        code: "GROUP_NOT_FOUND",
        message: "Resource group ghost not found",
      },
    });
  });

  test("signed out with no client credentials fails NOT_SIGNED_IN", async () => {
    api.addGroup(groupFixture("prod"));
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("NOT_SIGNED_IN");
  });

  test("with -o json a list prints the API envelope", async () => {
    const prod = groupFixture("prod", { env: "production" });
    const web = groupFixture("web");
    api.addGroup(prod);
    api.addGroup(web);
    const result = await sandbox.run(api, ["group", "list", "-o", "json"]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual({
      value: [prod, web],
      nextCursor: null,
    });
  });

  test("-o yaml carries the same data as -o json", async () => {
    api.addGroup(groupFixture("prod", { env: "production" }));
    api.addGroup(groupFixture("web"));
    const asJson = await sandbox.run(api, ["group", "list", "-o", "json"]);
    const asYaml = await sandbox.run(api, ["group", "list", "-o", "yaml"]);
    expect(asYaml.exitCode).toBe(0);
    expect(Bun.YAML.parse(asYaml.stdout)).toEqual(parseJson(asJson.stdout));
  });

  test("-o tsv prints tab-separated rows naming each item", async () => {
    api.addGroup(groupFixture("prod"));
    api.addGroup(groupFixture("web"));
    const result = await sandbox.run(api, ["group", "list", "-o", "tsv"]);
    expect(result.exitCode).toBe(0);
    const rows = result.stdout
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split("\t"));
    expect(rows.some((row) => row.includes("prod"))).toBe(true);
    expect(rows.some((row) => row.includes("web"))).toBe(true);
    expect(rows.every((row) => row.length > 1)).toBe(true);
  });

  test("an empty list prints - in table mode", async () => {
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("-");
  });

  test("table mode names every listed group", async () => {
    api.addGroup(groupFixture("prod"));
    api.addGroup(groupFixture("web"));
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("prod");
    expect(result.stdout).toContain("web");
  });
});
