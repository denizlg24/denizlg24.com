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

import {
  domainFixture,
  groupFixture,
  postgresFixture,
  settingsFixture,
  siteFixture,
} from "./fixtures";
import {
  bodyOf,
  FakeApi,
  isRecord,
  only,
  parseJson,
  type RecordedRequest,
  Sandbox,
} from "./harness";

setDefaultTimeout(40_000);

const SITE = "/resourceGroups/prod/providers/Deniz.Web/sites/web";
const NEW_SITE = "/resourceGroups/prod/providers/Deniz.Web/sites/blog";
const DOMAIN = `${SITE}/domains/www.example.com`;
const SETTINGS = `${SITE}/settings/default`;

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addResource(siteFixture("prod", "web"));
  api.addResource(siteFixture("prod", "docs"));
  api.addResource(postgresFixture("prod", "app-db"));
  api.addResource(domainFixture("prod", "web", "www.example.com", true));
  api.addResource(domainFixture("prod", "web", "example.com"));
  api.addResource(domainFixture("prod", "docs", "docs.example.com"));
  api.addResource(
    settingsFixture("prod", "web", "default", {
      NODE_ENV: { kind: "plain", value: "production" },
      OLD_FLAG: { kind: "plain", value: "1" },
    }),
  );
  api.defaults = (type, name) => {
    if (type === "Deniz.Web/sites") {
      const {
        projectSlug: _slug,
        repository: _repo,
        ...rest
      } = siteFixture("prod", name).properties;
      return rest;
    }
    if (type === "Deniz.Web/sites/domains") {
      const { hostname: _host, ...rest } = domainFixture(
        "prod",
        "x",
        name,
      ).properties;
      return { ...rest, hostname: name, isPrimary: false };
    }
    return {};
  };
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function writesTo(path: string): RecordedRequest[] {
  return api.writes().filter((r) => r.path === `/platform/v1${path}`);
}

function propertiesOf(request: RecordedRequest): Record<string, unknown> {
  const body = bodyOf(request);
  if (!isRecord(body) || !isRecord(body.properties)) {
    throw new Error(`request has no properties: ${request.body}`);
  }
  return body.properties;
}

describe("site list and show", () => {
  test("list names the group's sites and nothing else", async () => {
    const result = await sandbox.run(api, ["site", "list", "-g", "prod"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("web");
    expect(result.stdout).toContain("docs");
    expect(result.stdout).not.toContain("app-db");
  });

  test("show -o json prints the site envelope", async () => {
    const result = await sandbox.run(api, [
      "site",
      "show",
      "web",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", SITE)).toHaveLength(1);
    expect(parseJson(result.stdout)).toEqual(siteFixture("prod", "web"));
  });
});

describe("site create", () => {
  test("PUTs the site with If-None-Match: *, slug defaulting to the name and the repo split", async () => {
    const result = await sandbox.run(api, [
      "site",
      "create",
      "blog",
      "-g",
      "prod",
      "--repo",
      "denizlg24/blog-src",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(NEW_SITE));
    expect(put.method).toBe("PUT");
    expect(put.headers.get("if-none-match")).toBe("*");
    const props = propertiesOf(put);
    expect(props.projectSlug).toBe("blog");
    expect(props.repository).toMatchObject({
      owner: "denizlg24",
      name: "blog-src",
    });
  });

  test("maps every flag onto its site property", async () => {
    const result = await sandbox.run(api, [
      "site",
      "create",
      "blog",
      "-g",
      "prod",
      "--repo",
      "denizlg24/blog-src",
      "--slug",
      "blog-project",
      "--branch",
      "release",
      "--root-dir",
      "apps/blog",
      "--framework",
      "nextjs",
      "--builder",
      "dockerfile",
      "--runtime",
      "bun",
      "--runtime-version",
      "1.4.4",
      "--health-path",
      "/healthz",
      "--memory-mb",
      "512",
      "--memory-limit-mb",
      "1024",
      "--cpu",
      "2.5",
      "--no-auto-deploy",
      "--no-preview-deploys",
      "--tag",
      "team=web",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(NEW_SITE));
    expect(bodyOf(put)).toMatchObject({
      tags: { team: "web" },
      properties: {
        projectSlug: "blog-project",
        repository: {
          owner: "denizlg24",
          name: "blog-src",
          productionBranch: "release",
        },
        rootDirectory: "apps/blog",
        framework: "nextjs",
        builder: "dockerfile",
        runtime: "bun",
        runtimeVersion: "1.4.4",
        healthPath: "/healthz",
        memoryReservationMb: 512,
        memoryLimitMb: 1024,
        cpuLimit: 2.5,
        autoDeploy: false,
        previewDeploys: false,
      },
    });
  });

  test("--auto-deploy and --preview-deploys set them true", async () => {
    const result = await sandbox.run(api, [
      "site",
      "create",
      "blog",
      "-g",
      "prod",
      "--repo",
      "denizlg24/blog",
      "--auto-deploy",
      "--preview-deploys",
    ]);
    expect(result.exitCode).toBe(0);
    expect(propertiesOf(only(writesTo(NEW_SITE)))).toMatchObject({
      autoDeploy: true,
      previewDeploys: true,
    });
  });

  test("without --repo is a usage error", async () => {
    const result = await sandbox.run(api, [
      "site",
      "create",
      "blog",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("of an existing site fails with the API's code", async () => {
    const result = await sandbox.run(api, [
      "site",
      "create",
      "web",
      "-g",
      "prod",
      "--repo",
      "denizlg24/web",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("RESOURCE_EXISTS");
  });

  test("an accepted create waits for the operation", async () => {
    api.asyncWrites = true;
    const result = await sandbox.run(api, [
      "site",
      "create",
      "blog",
      "-g",
      "prod",
      "--repo",
      "denizlg24/blog",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      api.platform("GET").filter((r) => r.path.includes("/operations/")).length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("site update", () => {
  test("reads the etag and merges --branch into the current repository", async () => {
    const result = await sandbox.run(api, [
      "site",
      "update",
      "web",
      "-g",
      "prod",
      "--branch",
      "develop",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", SITE).length).toBeGreaterThanOrEqual(1);
    const write = only(writesTo(SITE));
    expect(["PUT", "PATCH"]).toContain(write.method);
    expect(write.headers.get("if-match")).toBe('W/"3"');
    expect(propertiesOf(write).repository).toEqual({
      owner: "denizlg24",
      name: "web",
      productionBranch: "develop",
    });
  });

  test("--repo replaces owner and name but keeps the branch", async () => {
    const result = await sandbox.run(api, [
      "site",
      "update",
      "web",
      "-g",
      "prod",
      "--repo",
      "acme/website",
    ]);
    expect(result.exitCode).toBe(0);
    expect(propertiesOf(only(writesTo(SITE))).repository).toEqual({
      owner: "acme",
      name: "website",
      productionBranch: "main",
    });
  });

  test("a scalar flag is sent with the etag", async () => {
    const result = await sandbox.run(api, [
      "site",
      "update",
      "web",
      "-g",
      "prod",
      "--memory-mb",
      "768",
    ]);
    expect(result.exitCode).toBe(0);
    const write = only(writesTo(SITE));
    expect(write.headers.get("if-match")).toBe('W/"3"');
    expect(propertiesOf(write).memoryReservationMb).toBe(768);
  });
});

describe("site delete", () => {
  test("deletes with ?confirm=<name> and prints {id, deleted:true}", async () => {
    const result = await sandbox.run(api, [
      "site",
      "delete",
      "web",
      "-g",
      "prod",
      "--confirm",
      "web",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(only(api.platform("DELETE", SITE)).query.get("confirm")).toBe("web");
    expect(parseJson(result.stdout)).toEqual({ id: SITE, deleted: true });
  });

  test("a mismatched --confirm is a usage error", async () => {
    const result = await sandbox.run(api, [
      "site",
      "delete",
      "web",
      "-g",
      "prod",
      "--confirm",
      "docs",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });

  test("without --confirm off a terminal is a usage error", async () => {
    const result = await sandbox.run(api, [
      "site",
      "delete",
      "web",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });
});

describe("site domains", () => {
  test("list shows the site's domains and not another site's", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "list",
      "web",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("www.example.com");
    expect(result.stdout).toContain("example.com");
    expect(result.stdout).not.toContain("docs.example.com");
  });

  test("add PUTs the domain child with mode and primary", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "add",
      "web",
      "shop.example.com",
      "-g",
      "prod",
      "--mode",
      "custom_hostname",
      "--primary",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(`${SITE}/domains/shop.example.com`));
    expect(put.method).toBe("PUT");
    expect(propertiesOf(put)).toMatchObject({
      mode: "custom_hostname",
      isPrimary: true,
    });
  });

  test("update --primary makes the domain primary", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "update",
      "web",
      "example.com",
      "-g",
      "prod",
      "--primary",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      propertiesOf(only(writesTo(`${SITE}/domains/example.com`))),
    ).toMatchObject({
      isPrimary: true,
    });
  });

  test("update --redirect-to sets the redirect", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "update",
      "web",
      "example.com",
      "-g",
      "prod",
      "--redirect-to",
      "www.example.com",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      propertiesOf(only(writesTo(`${SITE}/domains/example.com`))),
    ).toMatchObject({
      redirectTo: "www.example.com",
    });
  });

  test("update --no-redirect clears the redirect", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "update",
      "web",
      "example.com",
      "-g",
      "prod",
      "--no-redirect",
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      propertiesOf(only(writesTo(`${SITE}/domains/example.com`))),
    ).toMatchObject({
      redirectTo: null,
    });
  });

  test("remove with --confirm <hostname> deletes the domain", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "remove",
      "web",
      "www.example.com",
      "-g",
      "prod",
      "--confirm",
      "www.example.com",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("DELETE", DOMAIN)).toHaveLength(1);
  });

  test("remove with a mismatched --confirm is a usage error", async () => {
    const result = await sandbox.run(api, [
      "site",
      "domains",
      "remove",
      "web",
      "www.example.com",
      "-g",
      "prod",
      "--confirm",
      "example.com",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });
});

describe("site settings", () => {
  test("get -o json prints the default settings document", async () => {
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "get",
      "web",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", SETTINGS)).toHaveLength(1);
    expect(parseJson(result.stdout)).toEqual(
      settingsFixture("prod", "web", "default", {
        NODE_ENV: { kind: "plain", value: "production" },
        OLD_FLAG: { kind: "plain", value: "1" },
      }),
    );
  });

  test("get --slot reads that settings document", async () => {
    api.addResource(settingsFixture("prod", "web", "staging", {}));
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "get",
      "web",
      "-g",
      "prod",
      "--slot",
      "staging",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", `${SITE}/settings/staging`)).toHaveLength(1);
  });

  test("set parses references and PUTs the whole map with If-Match", async () => {
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "set",
      "web",
      "-g",
      "prod",
      "DATABASE_URL=@resource(app-db).connectionString",
      "API_KEY=@vault(prod-kv/api-key)",
      "DB_HOSTPORT=${@resource(app-db).host}:${@resource(app-db).port}",
      "GREETING=hello=world",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(SETTINGS));
    expect(put.method).toBe("PUT");
    expect(put.headers.get("if-match")).toBe('W/"5"');
    expect(propertiesOf(put)).toEqual({
      values: {
        NODE_ENV: { kind: "plain", value: "production" },
        OLD_FLAG: { kind: "plain", value: "1" },
        DATABASE_URL: {
          kind: "resource",
          resource: "app-db",
          property: "connectionString",
        },
        API_KEY: { kind: "vault", vault: "prod-kv", secret: "api-key" },
        DB_HOSTPORT: {
          kind: "template",
          template: "${@resource(app-db).host}:${@resource(app-db).port}",
        },
        GREETING: { kind: "plain", value: "hello=world" },
      },
    });
  });

  test("set treats text that only resembles a reference as plain", async () => {
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "set",
      "web",
      "-g",
      "prod",
      "NOTE=@vault(missing-slash)",
    ]);
    expect(result.exitCode).toBe(0);
    expect(propertiesOf(only(writesTo(SETTINGS)))).toMatchObject({
      values: { NOTE: { kind: "plain", value: "@vault(missing-slash)" } },
    });
  });

  test("set overwrites an existing key", async () => {
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "set",
      "web",
      "-g",
      "prod",
      "NODE_ENV=staging",
    ]);
    expect(result.exitCode).toBe(0);
    expect(propertiesOf(only(writesTo(SETTINGS)))).toEqual({
      values: {
        NODE_ENV: { kind: "plain", value: "staging" },
        OLD_FLAG: { kind: "plain", value: "1" },
      },
    });
  });

  test("unset PUTs the map without the key and with If-Match", async () => {
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "unset",
      "web",
      "OLD_FLAG",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(SETTINGS));
    expect(put.headers.get("if-match")).toBe('W/"5"');
    expect(propertiesOf(put)).toEqual({
      values: { NODE_ENV: { kind: "plain", value: "production" } },
    });
  });

  test("set --slot writes that settings document", async () => {
    api.addResource(settingsFixture("prod", "web", "staging", {}, 'W/"9"'));
    const result = await sandbox.run(api, [
      "site",
      "settings",
      "set",
      "web",
      "-g",
      "prod",
      "--slot",
      "staging",
      "A=b",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(writesTo(`${SITE}/settings/staging`));
    expect(put.headers.get("if-match")).toBe('W/"9"');
    expect(propertiesOf(put)).toEqual({
      values: { A: { kind: "plain", value: "b" } },
    });
  });
});
