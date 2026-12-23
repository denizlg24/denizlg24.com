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
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Lock, Resource, SettingValue } from "@repo/schemas/platform";
import { z } from "zod";

import {
  bucketFixture,
  domainFixture,
  groupFixture,
  postgresFixture,
  redisFixture,
  secretFixture,
  settingsFixture,
  siteFixture,
  vaultFixture,
} from "./fixtures";
import {
  bodyOf,
  FakeApi,
  isRecord,
  only,
  Sandbox,
  type StoredResource,
  SYSTEM,
} from "./harness";
import {
  attribute,
  callOf,
  type HclBlock,
  type HclBody,
  type HclValue,
  leadingComment,
  parseHcl,
  plain,
  refOf,
  resourceBlocks,
  stringOf,
} from "./hcl-reader";

setDefaultTimeout(40_000);

type Of<T extends Resource["type"]> = Extract<Resource, { type: T }>;

const GROUP = "shop";
const P = `/resourceGroups/${GROUP}/providers`;
const SITE_ID = `${P}/Deniz.Web/sites/web-app`;
const SETTINGS_ID = `${SITE_ID}/settings/default`;
const DOMAIN_IDS = [
  `${SITE_ID}/domains/shop.example.com`,
  `${SITE_ID}/domains/shop-example.com`,
  `${SITE_ID}/domains/shop.example-com`,
];
const POSTGRES_ID = `${P}/Deniz.Data/postgresDatabases/app-db`;
const MONGO_ID = `${P}/Deniz.Data/mongoDatabases/docs-db`;
const REDIS_ID = `${P}/Deniz.Data/redisCaches/cache`;
const BUCKET_ID = `${P}/Deniz.Storage/buckets/assets`;
const MEILI_ID = `${P}/Deniz.Search/meiliIndexes/search`;
const VAULT_ID = `${P}/Deniz.KeyVault/vaults/shop-kv`;
const SECRET_ID = `${VAULT_ID}/secrets/api-key`;
const MANAGED_SECRET_ID = `${VAULT_ID}/secrets/app-db-password`;
const GROUP_IMPORT_ID = `/resourceGroups/${GROUP}`;
const LOCK_IMPORT_IDS = [
  `/resourceGroups/${GROUP}/locks/CanNotDelete`,
  `/resourceGroups/${GROUP}/locks/ReadOnly`,
];

/** Names of the resources whose types have no Terraform resource. */
const UNMAPPED_NAMES = [
  "staging-slot",
  "preview-slot",
  "dep-0001",
  "signing-key",
  "web-identity",
  "ci-principal",
  "www-record",
  "relay-endpoint",
  "products-source",
];

/** The unmapped types in the fixture and how many resources each has. */
const UNMAPPED_TYPE_COUNTS: Record<string, number> = {
  "Deniz.Web/sites/slots": 2,
  "Deniz.Web/sites/deployments": 1,
  "Deniz.KeyVault/vaults/keys": 1,
  "Deniz.Identity/managedIdentities": 1,
  "Deniz.Identity/servicePrincipals": 1,
  "Deniz.Network/dnsRecords": 1,
  "Deniz.External/endpoints": 1,
  "Deniz.Search/meiliIndexes/sources": 1,
};

/** Every exportable resource id except the group and its locks. */
const EXPORTED_IDS = [
  SITE_ID,
  SETTINGS_ID,
  ...DOMAIN_IDS,
  POSTGRES_ID,
  MONGO_ID,
  REDIS_ID,
  BUCKET_ID,
  MEILI_ID,
  VAULT_ID,
  SECRET_ID,
];

const GROUP_REF = "deniz_resource_group.shop.name";
const SITE_REF = "deniz_site.web_app.name";
const VAULT_REF = "deniz_key_vault.shop_kv.name";

function envelope(id: string, name: string) {
  return {
    id,
    name,
    group: GROUP,
    tags: {},
    physicalName: null,
    provisioningState: "Succeeded" as const,
    provisioningError: null,
    etag: 'W/"1"',
    managedBy: null,
    systemData: SYSTEM,
  };
}

function typed<T extends Resource["type"]>(
  type: T,
  id: string,
  name: string,
  properties: Of<T>["properties"],
): StoredResource {
  return { ...envelope(id, name), type, properties };
}

function lockFixture(level: Lock["level"], notes: string | null): Lock {
  return {
    id: crypto.randomUUID(),
    scope: `/resourceGroups/${GROUP}`,
    level,
    notes,
    systemData: SYSTEM,
  };
}

function seed(api: FakeApi): void {
  api.addGroup(groupFixture(GROUP, { env: "prod" }));

  api.addResource({
    ...siteFixture(GROUP, "web-app", {
      framework: "nextjs",
      runtime: "bun",
      runtimeVersion: "1.4",
      rootDirectory: null,
      memoryLimitMb: null,
      memoryReservationMb: 512,
      cpuLimit: 2.5,
      autoDeploy: false,
      pausedAt: "2026-11-20T10:00:00.000Z",
    }),
    tags: { team: "core" },
    physicalName: "forge-web-app",
  });
  api.addResource(
    settingsFixture(GROUP, "web-app", "default", {
      DATABASE_URL: {
        kind: "resource",
        resource: "app-db",
        property: "connectionString",
      },
      API_KEY: { kind: "vault", vault: "shop-kv", secret: "api-key" },
      GREETING: { kind: "plain", value: "hello" },
      DB_HOST_PORT: {
        kind: "template",
        template: "${@resource(app-db).host}:${@resource(app-db).port}",
      },
      LITERAL_DOLLAR: { kind: "plain", value: "cost ${not-a-ref} today" },
      QUOTED: { kind: "plain", value: 'say "hi" \\ bye' },
      nextPublicApi: { kind: "plain", value: "https://api.example.com" },
    }),
  );
  api.addResource(domainFixture(GROUP, "web-app", "shop.example.com", true));
  api.addResource(domainFixture(GROUP, "web-app", "shop-example.com"));
  const redirecting = domainFixture(GROUP, "web-app", "shop.example-com");
  api.addResource({
    ...redirecting,
    properties: {
      ...redirecting.properties,
      redirectTo: "shop.example.com",
      status: "pending",
      origin: "generated",
    },
  });

  const postgres = postgresFixture(GROUP, "app-db");
  api.addResource({
    ...postgres,
    physicalName: "proj_app_db",
    properties: { ...postgres.properties, username: "app_user" },
  });
  api.addResource(
    typed("Deniz.Data/mongoDatabases", MONGO_ID, "docs-db", {
      server: "shared",
      placement: "host",
      database: "docs_db",
      username: "docs_user",
    }),
  );
  const redis = redisFixture(GROUP, "cache");
  api.addResource({
    ...redis,
    properties: { ...redis.properties, username: "cache_user" },
  });
  api.addResource(bucketFixture(GROUP, "assets"));
  api.addResource(
    typed("Deniz.Search/meiliIndexes", MEILI_ID, "search", {
      indexPrefix: "shop_",
      keyUid: "uid-123",
    }),
  );
  const vault = vaultFixture(GROUP, "shop-kv");
  api.addResource({
    ...vault,
    properties: { softDeleteRetentionDays: 30, purgeProtection: true },
  });
  const secret = secretFixture(GROUP, "shop-kv", "api-key");
  api.addResource({
    ...secret,
    properties: {
      ...secret.properties,
      contentType: "text/plain",
      expiresAt: "2027-01-01T00:00:00.000Z",
      notBefore: null,
      currentVersion: 4,
    },
  });
  api.addResource({
    ...secretFixture(GROUP, "shop-kv", "app-db-password"),
    managedBy: POSTGRES_ID,
  });

  api.addResource(
    typed(
      "Deniz.Web/sites/slots",
      `${SITE_ID}/slots/staging-slot`,
      "staging-slot",
      { kind: "environment", gitRef: "staging" },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Web/sites/slots",
      `${SITE_ID}/slots/preview-slot`,
      "preview-slot",
      { kind: "preview", gitRef: null },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Web/sites/deployments",
      `${SITE_ID}/deployments/dep-0001`,
      "dep-0001",
      {
        kind: "production",
        status: "ready",
        gitRef: "main",
        gitSha: "0123456789abcdef0123456789abcdef01234567",
        hostname: "web-app.example.com",
      },
    ),
  );
  api.addResource(
    typed(
      "Deniz.KeyVault/vaults/keys",
      `${VAULT_ID}/keys/signing-key`,
      "signing-key",
      { algorithm: "Ed25519", enabled: true },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Identity/managedIdentities",
      `${P}/Deniz.Identity/managedIdentities/web-identity`,
      "web-identity",
      { clientId: null },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Identity/servicePrincipals",
      `${P}/Deniz.Identity/servicePrincipals/ci-principal`,
      "ci-principal",
      { clientId: "abc", description: null },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Network/dnsRecords",
      `${P}/Deniz.Network/dnsRecords/www-record`,
      "www-record",
      { recordType: "CNAME", content: "web-app.example.com", proxied: true },
    ),
  );
  api.addResource(
    typed(
      "Deniz.External/endpoints",
      `${P}/Deniz.External/endpoints/relay-endpoint`,
      "relay-endpoint",
      { consumer: "relay", projectSlug: null },
    ),
  );
  api.addResource(
    typed(
      "Deniz.Search/meiliIndexes/sources",
      `${MEILI_ID}/sources/products-source`,
      "products-source",
      { sourceType: "postgres", indexUid: "shop_products", syncEnabled: true },
    ),
  );

  api.locks.set(GROUP, [
    lockFixture("CanNotDelete", "keep"),
    lockFixture("ReadOnly", null),
  ]);
}

const FILES = [
  "main.tf",
  "imports.tf",
  "backend.tf",
  "versions.tf",
  "variables.tf",
  "settings.auto.tfvars",
  ".gitignore",
] as const;
type TfFile = (typeof FILES)[number];
type HclFile = Exclude<TfFile, ".gitignore">;
const HCL_FILES: HclFile[] = FILES.filter(
  (file): file is HclFile => file !== ".gitignore",
);
const WITHOUT_VALUES: TfFile[] = FILES.filter(
  (file) => file !== "settings.auto.tfvars",
);
/** The files that must never carry a plain settings value. */
const VALUE_FREE: TfFile[] = [
  "main.tf",
  "imports.tf",
  "backend.tf",
  "versions.tf",
  "variables.tf",
];

const SETTINGS_LABEL = "web_app_default";
const SETTINGS_VAR = `${SETTINGS_LABEL}_values`;

/** The fixture's plain settings values, decoded. */
const PLAIN_VALUES: Record<string, string> = {
  GREETING: "hello",
  LITERAL_DOLLAR: "cost ${not-a-ref} today",
  QUOTED: 'say "hi" \\ bye',
  nextPublicApi: "https://api.example.com",
};

/** The fixture's reference settings values, in their string forms. */
const REFERENCE_VALUES: Record<string, string> = {
  DATABASE_URL: "@resource(app-db).connectionString",
  API_KEY: "@vault(shop-kv/api-key)",
  DB_HOST_PORT: "${@resource(app-db).host}:${@resource(app-db).port}",
};

/** Substrings only a plain value of the fixture contains. */
const PLAIN_MARKERS = ["hello", "not-a-ref", "say ", "api.example.com"];

/** Splits `--format tf` stdout on its `# ---- <file> ----` separator lines. */
function sections(stdout: string): {
  names: string[];
  text: Map<string, string>;
} {
  const separator = /^# ---- (\S+) ----$/gm;
  const marks = [...stdout.matchAll(separator)];
  const text = new Map<string, string>();
  marks.forEach((mark, index) => {
    const start = (mark.index ?? 0) + mark[0].length;
    const end = marks[index + 1]?.index ?? stdout.length;
    text.set(mark[1] ?? "", stdout.slice(start, end));
  });
  return { names: marks.map((mark) => mark[1] ?? ""), text };
}

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  seed(api);
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

async function exportTf(extra: string[] = []): Promise<Map<TfFile, string>> {
  const result = await sandbox.run(api, [
    "group",
    "export",
    "-g",
    GROUP,
    "--format",
    "tf",
    ...extra,
  ]);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const { text } = sections(result.stdout);
  const files = new Map<TfFile, string>();
  for (const file of FILES) {
    const content = text.get(file);
    if (content !== undefined) files.set(file, content);
  }
  return files;
}

function fileOf(files: Map<TfFile, string>, file: TfFile): string {
  const content = files.get(file);
  if (content === undefined) throw new Error(`stdout has no ${file}`);
  return content;
}

async function exportedHcl(file: HclFile): Promise<HclBody> {
  const files = await exportTf();
  return parseHcl(fileOf(files, file));
}

function blockFor(main: HclBody, type: string, label: string): HclBlock {
  const found = resourceBlocks(main, type).filter(
    (block) => block.labels[1] === label,
  );
  return only(found);
}

function attributeNames(block: HclBlock): string[] {
  return [...block.body.attributes.keys()].sort();
}

function withoutTags(names: string[]): string[] {
  return names.filter((name) => name !== "tags");
}

function domainBlocks(main: HclBody): HclBlock[] {
  return resourceBlocks(main, "deniz_site_domain");
}

async function exportTo(out: string, extra: string[] = []) {
  return await sandbox.run(api, [
    "group",
    "export",
    "-g",
    GROUP,
    "--format",
    "tf",
    "--out",
    out,
    ...extra,
  ]);
}

describe("dz group export --format tf output", () => {
  test("stdout carries the seven files in order, each after a separator line", async () => {
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "tf",
    ]);
    expect(result.exitCode).toBe(0);
    const { names, text } = sections(result.stdout);
    expect(names).toEqual([...FILES]);
    for (const file of HCL_FILES) {
      expect(() => parseHcl(text.get(file) ?? "")).not.toThrow();
    }
  });

  test("--out writes the seven files and they hold what stdout would", async () => {
    const out = join(sandbox.root, "infra", GROUP);
    const result = await exportTo(out);
    expect(result.exitCode).toBe(0);
    const printed = await exportTf();
    for (const file of FILES) {
      const path = join(out, file);
      expect({ file, exists: existsSync(path) }).toEqual({
        file,
        exists: true,
      });
      expect({ file, text: (await Bun.file(path).text()).trim() }).toEqual({
        file,
        text: fileOf(printed, file).trim(),
      });
    }
    expect((await sandbox.filesUnder(out)).length).toBe(FILES.length);
  });

  test("re-running --out overwrites every generated file", async () => {
    const out = join(sandbox.root, "infra", GROUP);
    for (const file of FILES) {
      await Bun.write(
        join(out, file),
        "# stale content from an older export\n",
      );
    }
    const result = await exportTo(out);
    expect(result.exitCode).toBe(0);
    const printed = await exportTf();
    for (const file of FILES) {
      const text = await Bun.file(join(out, file)).text();
      expect({ file, stale: text.includes("stale content") }).toEqual({
        file,
        stale: false,
      });
      expect({ file, text: text.trim() }).toEqual({
        file,
        text: fileOf(printed, file).trim(),
      });
    }
  });

  test("--no-values leaves settings.auto.tfvars out of stdout", async () => {
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "tf",
      "--no-values",
    ]);
    expect(result.exitCode).toBe(0);
    expect(sections(result.stdout).names).toEqual(WITHOUT_VALUES);
    for (const marker of PLAIN_MARKERS) {
      expect({ marker, found: result.stdout.includes(marker) }).toEqual({
        marker,
        found: false,
      });
    }
  });

  test("--no-values with --out writes every file but settings.auto.tfvars", async () => {
    const out = join(sandbox.root, "infra", GROUP);
    const result = await exportTo(out, ["--no-values"]);
    expect(result.exitCode).toBe(0);
    for (const file of WITHOUT_VALUES) {
      expect({ file, exists: existsSync(join(out, file)) }).toEqual({
        file,
        exists: true,
      });
    }
    expect(existsSync(join(out, "settings.auto.tfvars"))).toBe(false);
  });

  test("--no-values changes nothing else in the export", async () => {
    const full = await exportTf();
    const reduced = await exportTf(["--no-values"]);
    for (const file of WITHOUT_VALUES) {
      expect({ file, text: fileOf(reduced, file) }).toEqual({
        file,
        text: fileOf(full, file),
      });
    }
  });

  test("an unknown format is a usage error with exit code 2", async () => {
    const out = join(sandbox.root, "nope");
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "yaml",
      "--out",
      out,
    ]);
    expect(result.exitCode).toBe(2);
    expect(await sandbox.filesUnder(out)).toEqual([]);
  });

  test("every generated HCL file parses under tofu fmt", async () => {
    const tofu = Bun.which("tofu");
    if (tofu === null) return;
    const files = await exportTf();
    for (const file of HCL_FILES) {
      const proc = Bun.spawn([tofu, "fmt", "-no-color", "-"], {
        stdin: new Blob([fileOf(files, file)]),
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stderr, code] = await Promise.all([
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect({ file, code, stderr }).toEqual({ file, code: 0, stderr: "" });
    }
  });

  test(".gitignore lists values, state, plans, the lock file and dz's override", async () => {
    const files = await exportTf();
    const lines = fileOf(files, ".gitignore")
      .split("\n")
      .map((line) => line.trim());
    for (const pattern of [
      "*.auto.tfvars",
      ".terraform/",
      ".terraform.lock.hcl",
      "*.tfstate*",
      "*.tfplan",
      "zzz_dz_override.tf",
    ]) {
      expect(lines).toContain(pattern);
    }
  });
});

describe("main.tf blocks", () => {
  test("holds exactly one resource group, named after the group with its tags", async () => {
    const main = await exportedHcl("main.tf");
    const group = only(resourceBlocks(main, "deniz_resource_group"));
    expect(group.labels[1]).toBe("shop");
    expect(stringOf(attribute(group, "name"))).toBe(GROUP);
    expect(plain(attribute(group, "tags"))).toEqual({ env: "prod" });
  });

  test("maps each exportable platform type to its Terraform type", async () => {
    const main = await exportedHcl("main.tf");
    const counts = new Map<string, number>();
    for (const block of resourceBlocks(main)) {
      const type = block.labels[0] ?? "";
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({
      deniz_resource_group: 1,
      deniz_site: 1,
      deniz_site_settings: 1,
      deniz_site_domain: 3,
      deniz_postgres_database: 1,
      deniz_mongo_database: 1,
      deniz_redis_cache: 1,
      deniz_bucket: 1,
      deniz_meili_index: 1,
      deniz_key_vault: 1,
      deniz_key_vault_secret: 1,
      deniz_lock: 2,
    });
  });

  test("a top-level resource's label is its name with non-alphanumerics replaced by underscores", async () => {
    const main = await exportedHcl("main.tf");
    const label = (type: string) => only(resourceBlocks(main, type)).labels[1];
    expect(label("deniz_site")).toBe("web_app");
    expect(label("deniz_postgres_database")).toBe("app_db");
    expect(label("deniz_mongo_database")).toBe("docs_db");
    expect(label("deniz_redis_cache")).toBe("cache");
    expect(label("deniz_bucket")).toBe("assets");
    expect(label("deniz_meili_index")).toBe("search");
    expect(label("deniz_key_vault")).toBe("shop_kv");
  });

  test("a child resource's label is <parent name>_<own name>, both underscored", async () => {
    const main = await exportedHcl("main.tf");
    const label = (type: string) => only(resourceBlocks(main, type)).labels[1];
    expect(label("deniz_site_settings")).toBe("web_app_default");
    expect(label("deniz_key_vault_secret")).toBe("shop_kv_api_key");
  });

  test("labels that collide get _2 and _3 suffixes", async () => {
    const main = await exportedHcl("main.tf");
    const labels = domainBlocks(main)
      .map((block) => block.labels[1])
      .sort();
    expect(labels).toEqual([
      "web_app_shop_example_com",
      "web_app_shop_example_com_2",
      "web_app_shop_example_com_3",
    ]);
  });

  test("every resource except locks references the group by name", async () => {
    const main = await exportedHcl("main.tf");
    for (const block of resourceBlocks(main)) {
      const type = block.labels[0];
      if (type === "deniz_resource_group" || type === "deniz_lock") continue;
      expect({
        block: block.labels,
        group: refOf(attribute(block, "group")),
      }).toEqual({ block: block.labels, group: GROUP_REF });
      expect(block.body.attributes.has("resource_group_name")).toBe(false);
    }
  });

  test("settings and domains reference their site, secrets their vault", async () => {
    const main = await exportedHcl("main.tf");
    expect(
      refOf(
        attribute(only(resourceBlocks(main, "deniz_site_settings")), "site"),
      ),
    ).toBe(SITE_REF);
    for (const domain of domainBlocks(main)) {
      expect(refOf(attribute(domain, "site"))).toBe(SITE_REF);
      expect(domain.body.attributes.has("site_name")).toBe(false);
    }
    const secret = only(resourceBlocks(main, "deniz_key_vault_secret"));
    expect(refOf(attribute(secret, "vault"))).toBe(VAULT_REF);
    expect(secret.body.attributes.has("vault_name")).toBe(false);
  });

  test("settings and domains have no name; every other resource has its own", async () => {
    const main = await exportedHcl("main.tf");
    const expected: Record<string, string> = {
      deniz_site: "web-app",
      deniz_postgres_database: "app-db",
      deniz_mongo_database: "docs-db",
      deniz_redis_cache: "cache",
      deniz_bucket: "assets",
      deniz_meili_index: "search",
      deniz_key_vault: "shop-kv",
      deniz_key_vault_secret: "api-key",
    };
    for (const [type, name] of Object.entries(expected)) {
      expect(
        stringOf(attribute(only(resourceBlocks(main, type)), "name")),
      ).toBe(name);
    }
    expect(
      only(resourceBlocks(main, "deniz_site_settings")).body.attributes.has(
        "name",
      ),
    ).toBe(false);
    for (const domain of domainBlocks(main)) {
      expect(domain.body.attributes.has("name")).toBe(false);
    }
  });

  test("physical_name is never emitted", async () => {
    const main = await exportedHcl("main.tf");
    for (const block of resourceBlocks(main)) {
      expect(block.body.attributes.has("physical_name")).toBe(false);
    }
  });

  test("types with no Terraform mapping get no block", async () => {
    const main = await exportedHcl("main.tf");
    for (const block of resourceBlocks(main)) {
      const name = block.body.attributes.get("name");
      if (name?.kind === "string") {
        expect(UNMAPPED_NAMES).not.toContain(name.value);
      }
      expect(UNMAPPED_NAMES.map((n) => n.replaceAll("-", "_"))).not.toContain(
        block.labels[1],
      );
    }
  });

  test("main.tf opens with a comment listing each unmapped type with its count", async () => {
    const files = await exportTf();
    const lines = leadingComment(fileOf(files, "main.tf")).split("\n");
    for (const [type, count] of Object.entries(UNMAPPED_TYPE_COUNTS)) {
      const line = lines.find((entry) => entry.includes(type));
      expect({ type, line }).toEqual({ type, line: expect.any(String) });
      expect(line ?? "").toMatch(new RegExp(`\\b${count}\\b`));
    }
  });

  test("a secret managed by another resource is not exported", async () => {
    const files = await exportTf();
    const main = parseHcl(fileOf(files, "main.tf"));
    const names = resourceBlocks(main, "deniz_key_vault_secret").map((block) =>
      stringOf(attribute(block, "name")),
    );
    expect(names).toEqual(["api-key"]);
    expect(fileOf(files, "imports.tf")).not.toContain(MANAGED_SECRET_ID);
  });
});

describe("attributes", () => {
  test("a site's attributes are its snake_cased properties, without nulls or paused_at", async () => {
    const main = await exportedHcl("main.tf");
    const site = blockFor(main, "deniz_site", "web_app");
    expect(attributeNames(site)).toEqual(
      [
        "name",
        "group",
        "tags",
        "project_slug",
        "repository",
        "framework",
        "builder",
        "runtime",
        "runtime_version",
        "health_path",
        "health_timeout_ms",
        "memory_reservation_mb",
        "cpu_limit",
        "auto_deploy",
        "preview_deploys",
        "production_trigger",
      ].sort(),
    );
    const values = Object.fromEntries(
      [...site.body.attributes].map(([key, value]) => [key, plain(value)]),
    );
    expect(values).toEqual({
      name: "web-app",
      group: `ref:${GROUP_REF}`,
      tags: { team: "core" },
      project_slug: "web-app",
      repository: {
        owner: "denizlg24",
        name: "web-app",
        production_branch: "main",
      },
      framework: "nextjs",
      builder: "auto",
      runtime: "bun",
      runtime_version: "1.4",
      health_path: "/",
      health_timeout_ms: 90_000,
      memory_reservation_mb: 512,
      cpu_limit: 2.5,
      auto_deploy: false,
      preview_deploys: true,
      production_trigger: "push",
    });
  });

  test("a domain carries hostname, mode, is_primary and redirect_to, never status or origin", async () => {
    const main = await exportedHcl("main.tf");
    const byHost = new Map(
      domainBlocks(main).map((block) => [
        stringOf(attribute(block, "hostname")),
        block,
      ]),
    );
    expect([...byHost.keys()].sort()).toEqual(
      ["shop.example.com", "shop-example.com", "shop.example-com"].sort(),
    );
    const primary = byHost.get("shop.example.com");
    const redirecting = byHost.get("shop.example-com");
    if (primary === undefined || redirecting === undefined) {
      throw new Error("missing domain blocks");
    }
    expect(withoutTags(attributeNames(primary))).toEqual(
      ["group", "site", "hostname", "mode", "is_primary"].sort(),
    );
    expect(plain(attribute(primary, "mode"))).toBe("zone_record");
    expect(plain(attribute(primary, "is_primary"))).toBe(true);
    expect(withoutTags(attributeNames(redirecting))).toEqual(
      ["group", "site", "hostname", "mode", "is_primary", "redirect_to"].sort(),
    );
    expect(plain(attribute(redirecting, "redirect_to"))).toBe(
      "shop.example.com",
    );
    expect(plain(attribute(redirecting, "is_primary"))).toBe(false);
  });

  test("postgres and mongo databases carry server and placement only", async () => {
    const main = await exportedHcl("main.tf");
    const postgres = blockFor(main, "deniz_postgres_database", "app_db");
    expect(withoutTags(attributeNames(postgres))).toEqual(
      ["name", "group", "server", "placement"].sort(),
    );
    expect(plain(attribute(postgres, "server"))).toBe("shared");
    expect(plain(attribute(postgres, "placement"))).toBe("platform");
    const mongo = blockFor(main, "deniz_mongo_database", "docs_db");
    expect(withoutTags(attributeNames(mongo))).toEqual(
      ["name", "group", "server", "placement"].sort(),
    );
    expect(plain(attribute(mongo, "placement"))).toBe("host");
  });

  test("a redis cache carries server and placement, never key_prefix or username", async () => {
    const main = await exportedHcl("main.tf");
    const redis = blockFor(main, "deniz_redis_cache", "cache");
    expect(withoutTags(attributeNames(redis))).toEqual(
      ["name", "group", "server", "placement"].sort(),
    );
  });

  test("a bucket carries its bucket name", async () => {
    const main = await exportedHcl("main.tf");
    const bucket = blockFor(main, "deniz_bucket", "assets");
    expect(withoutTags(attributeNames(bucket))).toEqual(
      ["name", "group", "bucket"].sort(),
    );
    expect(plain(attribute(bucket, "bucket"))).toBe("shop-assets");
  });

  test("a meili index carries index_prefix, never key_uid", async () => {
    const main = await exportedHcl("main.tf");
    const index = blockFor(main, "deniz_meili_index", "search");
    expect(withoutTags(attributeNames(index))).toEqual(
      ["name", "group", "index_prefix"].sort(),
    );
    expect(plain(attribute(index, "index_prefix"))).toBe("shop_");
  });

  test("a key vault carries its retention and purge protection", async () => {
    const main = await exportedHcl("main.tf");
    const vault = blockFor(main, "deniz_key_vault", "shop_kv");
    expect(withoutTags(attributeNames(vault))).toEqual(
      [
        "name",
        "group",
        "soft_delete_retention_days",
        "purge_protection",
      ].sort(),
    );
    expect(plain(attribute(vault, "soft_delete_retention_days"))).toBe(30);
    expect(plain(attribute(vault, "purge_protection"))).toBe(true);
  });

  test("a secret has no value attribute and no current_version", async () => {
    const main = await exportedHcl("main.tf");
    const secret = only(resourceBlocks(main, "deniz_key_vault_secret"));
    expect(withoutTags(attributeNames(secret))).toEqual(
      [
        "name",
        "group",
        "vault",
        "content_type",
        "enabled",
        "expires_at",
      ].sort(),
    );
    expect(plain(attribute(secret, "content_type"))).toBe("text/plain");
    expect(plain(attribute(secret, "enabled"))).toBe(true);
    expect(plain(attribute(secret, "expires_at"))).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  test("a secret ignores changes to value_wo and value_wo_version", async () => {
    const main = await exportedHcl("main.tf");
    const secret = only(resourceBlocks(main, "deniz_key_vault_secret"));
    const lifecycle = only(
      secret.body.blocks.filter((block) => block.type === "lifecycle"),
    );
    expect(plain(attribute(lifecycle, "ignore_changes"))).toEqual([
      "ref:value_wo",
      "ref:value_wo_version",
    ]);
  });

  test("group locks carry scope, level and notes and nothing else", async () => {
    const main = await exportedHcl("main.tf");
    const locks = resourceBlocks(main, "deniz_lock");
    const byLevel = new Map(
      locks.map((block) => [stringOf(attribute(block, "level")), block]),
    );
    const keep = byLevel.get("CanNotDelete");
    const readOnly = byLevel.get("ReadOnly");
    if (keep === undefined || readOnly === undefined) {
      throw new Error("missing lock blocks");
    }
    expect(attributeNames(keep)).toEqual(["level", "notes", "scope"]);
    expect(refOf(attribute(keep, "scope"))).toBe(
      "deniz_resource_group.shop.id",
    );
    expect(plain(attribute(keep, "notes"))).toBe("keep");
    expect(attributeNames(readOnly)).toEqual(["level", "scope"]);
    expect(refOf(attribute(readOnly, "scope"))).toBe(
      "deniz_resource_group.shop.id",
    );
  });
});

function decodedObject(value: HclValue): Record<string, string> {
  if (value.kind !== "object")
    throw new Error(`expected an object, got ${value.kind}`);
  return Object.fromEntries(
    [...value.entries].map(([key, entry]) => [key, stringOf(entry)]),
  );
}

function settingsBlock(main: HclBody, label: string): HclBlock {
  return blockFor(main, "deniz_site_settings", label);
}

function variableBlocks(body: HclBody): HclBlock[] {
  return body.blocks.filter((block) => block.type === "variable");
}

/** Replaces the main settings document of the fixture's site. */
function reseedSettings(values: Record<string, SettingValue>): void {
  api.addResource(settingsFixture(GROUP, "web-app", "default", values));
}

function addSiteWithSettings(
  name: string,
  values: Record<string, SettingValue>,
): void {
  api.addResource(siteFixture(GROUP, name));
  api.addResource(settingsFixture(GROUP, name, "default", values));
}

const REFERENCE_SETTINGS: Record<string, SettingValue> = {
  DATABASE_URL: {
    kind: "resource",
    resource: "app-db",
    property: "connectionString",
  },
  API_KEY: { kind: "vault", vault: "shop-kv", secret: "api-key" },
  DB_HOST_PORT: {
    kind: "template",
    template: "${@resource(app-db).host}:${@resource(app-db).port}",
  },
};

describe("settings values in main.tf", () => {
  async function values() {
    const files = await exportTf();
    const main = parseHcl(fileOf(files, "main.tf"));
    const settings = only(resourceBlocks(main, "deniz_site_settings"));
    return { values: attribute(settings, "values"), settings };
  }

  test("settings carry site and values only", async () => {
    const { settings } = await values();
    expect(withoutTags(attributeNames(settings))).toEqual(
      ["group", "site", "values"].sort(),
    );
  });

  test("mixed settings merge the settings variable with the inline reference entries", async () => {
    const { values: expr } = await values();
    const args = callOf(expr, "merge");
    expect(args).toHaveLength(2);
    const [variable, inline] = args;
    if (variable === undefined || inline === undefined) {
      throw new Error("merge has fewer than two arguments");
    }
    expect(refOf(variable)).toBe(`var.${SETTINGS_VAR}`);
    expect(decodedObject(inline)).toEqual(REFERENCE_VALUES);
  });

  test("a literal ${ in a reference template is escaped as $${ so Terraform never interpolates it", async () => {
    const { values: expr } = await values();
    const inline = callOf(expr, "merge")[1];
    if (inline?.kind !== "object") throw new Error("no inline reference map");
    const template = inline.entries.get("DB_HOST_PORT");
    if (template?.kind !== "string") throw new Error("template missing");
    expect(template.interpolates).toBe(false);
    expect(template.raw).toBe(
      "$${@resource(app-db).host}:$${@resource(app-db).port}",
    );
  });

  test("plain values appear in none of main, imports, backend, versions or variables", async () => {
    const files = await exportTf();
    for (const file of VALUE_FREE) {
      const text = fileOf(files, file);
      for (const marker of PLAIN_MARKERS) {
        expect({ file, marker, found: text.includes(marker) }).toEqual({
          file,
          marker,
          found: false,
        });
      }
    }
  });

  test("settings with only plain values use the variable directly", async () => {
    reseedSettings({
      GREETING: { kind: "plain", value: "hello" },
      nextPublicApi: { kind: "plain", value: "https://api.example.com" },
    });
    const main = parseHcl(fileOf(await exportTf(), "main.tf"));
    expect(
      refOf(attribute(settingsBlock(main, SETTINGS_LABEL), "values")),
    ).toBe(`var.${SETTINGS_VAR}`);
  });

  test("settings with only references keep an inline map", async () => {
    reseedSettings(REFERENCE_SETTINGS);
    const main = parseHcl(fileOf(await exportTf(), "main.tf"));
    expect(
      decodedObject(attribute(settingsBlock(main, SETTINGS_LABEL), "values")),
    ).toEqual(REFERENCE_VALUES);
  });
});

describe("variables.tf and settings.auto.tfvars", () => {
  test("variables.tf declares <label>_values as a sensitive map(string)", async () => {
    const variables = await exportedHcl("variables.tf");
    const variable = only(variableBlocks(variables));
    expect(variable.labels).toEqual([SETTINGS_VAR]);
    expect(plain(attribute(variable, "type"))).toEqual({
      call: "map",
      args: ["ref:string"],
    });
    expect(plain(attribute(variable, "sensitive"))).toBe(true);
  });

  test("settings.auto.tfvars assigns exactly the plain values to <label>_values", async () => {
    const tfvars = await exportedHcl("settings.auto.tfvars");
    expect(tfvars.blocks).toEqual([]);
    expect([...tfvars.attributes.keys()]).toEqual([SETTINGS_VAR]);
    const assigned = tfvars.attributes.get(SETTINGS_VAR);
    if (assigned === undefined) throw new Error("no assignment");
    expect(decodedObject(assigned)).toEqual(PLAIN_VALUES);
  });

  test("a literal ${ in a plain value never interpolates in settings.auto.tfvars", async () => {
    const tfvars = await exportedHcl("settings.auto.tfvars");
    const assigned = tfvars.attributes.get(SETTINGS_VAR);
    if (assigned?.kind !== "object") throw new Error("no assignment");
    const literal = assigned.entries.get("LITERAL_DOLLAR");
    if (literal?.kind !== "string") throw new Error("LITERAL_DOLLAR missing");
    expect(literal.interpolates).toBe(false);
    expect(literal.value).toBe("cost ${not-a-ref} today");
  });

  test("with no plain values anywhere, variables.tf and settings.auto.tfvars are empty", async () => {
    reseedSettings(REFERENCE_SETTINGS);
    const files = await exportTf();
    expect(fileOf(files, "variables.tf").trim()).toBe("");
    expect(fileOf(files, "settings.auto.tfvars").trim()).toBe("");
  });

  test("each settings resource gets its own variable only when it has plain values", async () => {
    reseedSettings({
      ...REFERENCE_SETTINGS,
      GREETING: { kind: "plain", value: "hello" },
    });
    addSiteWithSettings("docs", {
      GREETING: { kind: "plain", value: "hi from docs" },
      nextPublicApi: { kind: "plain", value: "https://docs.example.com" },
    });
    addSiteWithSettings("worker", {
      API_KEY: { kind: "vault", vault: "shop-kv", secret: "api-key" },
    });
    const files = await exportTf();
    const main = parseHcl(fileOf(files, "main.tf"));
    const variables = parseHcl(fileOf(files, "variables.tf"));
    const tfvars = parseHcl(fileOf(files, "settings.auto.tfvars"));

    expect(
      variableBlocks(variables)
        .map((block) => block.labels[0])
        .sort(),
    ).toEqual(["docs_default_values", "web_app_default_values"]);
    for (const variable of variableBlocks(variables)) {
      expect(plain(attribute(variable, "sensitive"))).toBe(true);
    }
    expect(
      Object.fromEntries(
        [...tfvars.attributes].map(([key, value]) => [
          key,
          decodedObject(value),
        ]),
      ),
    ).toEqual({
      web_app_default_values: { GREETING: "hello" },
      docs_default_values: {
        GREETING: "hi from docs",
        nextPublicApi: "https://docs.example.com",
      },
    });

    const webApp = callOf(
      attribute(settingsBlock(main, "web_app_default"), "values"),
      "merge",
    );
    expect(plain(webApp[0] ?? { kind: "null" })).toBe(
      "ref:var.web_app_default_values",
    );
    expect(decodedObject(webApp[1] ?? { kind: "null" })).toEqual(
      REFERENCE_VALUES,
    );
    expect(
      refOf(attribute(settingsBlock(main, "docs_default"), "values")),
    ).toBe("var.docs_default_values");
    expect(
      decodedObject(attribute(settingsBlock(main, "worker_default"), "values")),
    ).toEqual({ API_KEY: "@vault(shop-kv/api-key)" });
  });
});

describe("settings documents Terraform does not manage", () => {
  const SLOT_DOCUMENTS = ["production", "preview", "staging"];
  const SLOT_MARKER = "slot-only-value";

  beforeEach(() => {
    for (const slot of SLOT_DOCUMENTS) {
      api.addResource(
        settingsFixture(GROUP, "web-app", slot, {
          [`ONLY_${slot.toUpperCase()}`]: {
            kind: "plain",
            value: `${SLOT_MARKER}-${slot}`,
          },
        }),
      );
    }
  });

  test("only the default document gets a block, a variable and an import", async () => {
    const files = await exportTf();
    const main = parseHcl(fileOf(files, "main.tf"));
    expect(
      resourceBlocks(main, "deniz_site_settings").map(
        (block) => block.labels[1],
      ),
    ).toEqual([SETTINGS_LABEL]);
    expect(
      variableBlocks(parseHcl(fileOf(files, "variables.tf"))).map(
        (block) => block.labels[0],
      ),
    ).toEqual([SETTINGS_VAR]);
    const imported = parseHcl(fileOf(files, "imports.tf"))
      .blocks.map((block) => stringOf(attribute(block, "id")))
      .filter((id) => id.includes("/settings/"));
    expect(imported).toEqual([SETTINGS_ID]);
  });

  test("no exported file carries a slot document's keys or values", async () => {
    const files = await exportTf();
    for (const [file, text] of files) {
      expect({ file, leaks: /slot-only-value|ONLY_/.test(text) }).toEqual({
        file,
        leaks: false,
      });
    }
  });

  test("they are counted under Not exported in main.tf's opening comment", async () => {
    const comment = leadingComment(fileOf(await exportTf(), "main.tf"));
    const start = comment.indexOf("Not exported");
    expect(start).toBeGreaterThanOrEqual(0);
    const line = comment
      .slice(start)
      .split("\n")
      .find((entry) => entry.includes("Deniz.Web/sites/settings"));
    expect(line ?? "").toMatch(/\b3\b/);
  });

  test("the JSON manifest lists only the default document", async () => {
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const manifest = manifestSchema.parse(JSON.parse(result.stdout));
    expect(
      manifest.resources
        .map((entry) => entry.id)
        .filter((id) => id.includes("/settings/")),
    ).toEqual([SETTINGS_ID]);
    expect(result.stdout).not.toContain(SLOT_MARKER);
  });
});

test("with only a default document, no settings are reported as not exported", async () => {
  const comment = leadingComment(fileOf(await exportTf(), "main.tf"));
  expect(comment).not.toContain("Deniz.Web/sites/settings");
});

describe("imports.tf", () => {
  async function importsAndMain() {
    const files = await exportTf();
    return {
      imports: parseHcl(fileOf(files, "imports.tf")).blocks.filter(
        (block) => block.type === "import",
      ),
      main: parseHcl(files.get("main.tf") ?? ""),
    };
  }

  test("has one import per exported resource, the group and each group lock", async () => {
    const { imports, main } = await importsAndMain();
    const ids = imports.map((block) => stringOf(attribute(block, "id"))).sort();
    expect(ids).toEqual(
      [...EXPORTED_IDS, GROUP_IMPORT_ID, ...LOCK_IMPORT_IDS].sort(),
    );
    expect(imports).toHaveLength(resourceBlocks(main).length);
  });

  test("each import targets the block describing the resource with that id", async () => {
    const { imports, main } = await importsAndMain();
    const targets = new Set<string>();
    for (const block of imports) {
      const id = stringOf(attribute(block, "id"));
      const to = refOf(attribute(block, "to"));
      targets.add(to);
      const [type, label] = to.split(".");
      const target = blockFor(main, type ?? "", label ?? "");
      const last = id.split("/").at(-1) ?? "";
      switch (type) {
        case "deniz_resource_group":
          expect(id).toBe(GROUP_IMPORT_ID);
          expect(stringOf(attribute(target, "name"))).toBe(GROUP);
          break;
        case "deniz_lock":
          expect(stringOf(attribute(target, "level"))).toBe(last);
          break;
        case "deniz_site_domain":
          expect(stringOf(attribute(target, "hostname"))).toBe(last);
          break;
        case "deniz_site_settings":
          expect(id).toBe(SETTINGS_ID);
          break;
        default:
          expect({ to, name: stringOf(attribute(target, "name")) }).toEqual({
            to,
            name: last,
          });
      }
    }
    expect(targets.size).toBe(imports.length);
  });
});

describe("backend.tf and versions.tf", () => {
  test("backend.tf configures the http backend against the group's state address", async () => {
    const backendFile = await exportedHcl("backend.tf");
    const terraform = only(
      backendFile.blocks.filter((block) => block.type === "terraform"),
    );
    const backend = only(
      terraform.body.blocks.filter((block) => block.type === "backend"),
    );
    expect(backend.labels).toEqual(["http"]);
    const address = `${api.url}/platform/v1/tfstate/${GROUP}`;
    const values = Object.fromEntries(
      [...backend.body.attributes].map(([key, value]) => [key, plain(value)]),
    );
    expect(values).toEqual({
      address,
      lock_address: `${address}/lock`,
      unlock_address: `${address}/unlock`,
      lock_method: "POST",
      unlock_method: "POST",
    });
  });

  test("backend.tf carries no credentials, headers or nested blocks", async () => {
    const files = await exportTf();
    const text = fileOf(files, "backend.tf");
    const terraform = only(
      parseHcl(text).blocks.filter((block) => block.type === "terraform"),
    );
    const backend = only(
      terraform.body.blocks.filter((block) => block.type === "backend"),
    );
    expect(backend.body.blocks).toEqual([]);
    for (const banned of ["username", "password", "headers", "Authorization"]) {
      expect({ banned, found: text.includes(banned) }).toEqual({
        banned,
        found: false,
      });
    }
  });

  test("versions.tf requires the deniz provider from its registry source", async () => {
    const versions = await exportedHcl("versions.tf");
    const terraform = only(
      versions.blocks.filter((block) => block.type === "terraform"),
    );
    const required = only(
      terraform.body.blocks.filter(
        (block) => block.type === "required_providers",
      ),
    );
    const deniz = attribute(required, "deniz");
    if (deniz.kind !== "object") throw new Error("deniz is not an object");
    expect(plain(deniz.entries.get("source") ?? { kind: "null" })).toBe(
      "registry.denizlg24.com/denizlg24/deniz",
    );
  });
});

const manifestSchema = z.object({
  group: z.string(),
  tags: z.record(z.string(), z.string()),
  mode: z.string(),
  resources: z.array(
    z.object({
      id: z.string(),
      tags: z.record(z.string(), z.string()),
      properties: z.record(z.string(), z.unknown()),
    }),
  ),
});

describe("dz group export --format json", () => {
  async function manifestFromStdout() {
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    const parsed: unknown = JSON.parse(result.stdout);
    return { parsed, manifest: manifestSchema.parse(parsed) };
  }

  function propertiesOf(
    manifest: z.infer<typeof manifestSchema>,
    id: string,
  ): Record<string, unknown> {
    return only(manifest.resources.filter((r) => r.id === id)).properties;
  }

  test("prints a manifest of the group with incremental mode when there is no --out", async () => {
    const { manifest } = await manifestFromStdout();
    expect(manifest.group).toBe(GROUP);
    expect(manifest.tags).toEqual({ env: "prod" });
    expect(manifest.mode).toBe("incremental");
  });

  test("each resource entry is exactly id, tags and properties", async () => {
    const { parsed } = await manifestFromStdout();
    if (!isRecord(parsed) || !Array.isArray(parsed.resources)) {
      throw new Error("manifest has no resources array");
    }
    for (const entry of parsed.resources) {
      if (!isRecord(entry)) throw new Error("resource entry is not an object");
      expect(Object.keys(entry).sort()).toEqual(["id", "properties", "tags"]);
    }
  });

  test("--out writes <group>.json holding the same manifest", async () => {
    const out = join(sandbox.root, "manifests");
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "json",
      "--out",
      out,
    ]);
    expect(result.exitCode).toBe(0);
    const written = manifestSchema.parse(
      JSON.parse(await Bun.file(join(out, `${GROUP}.json`)).text()),
    );
    const { manifest } = await manifestFromStdout();
    expect(written).toEqual(manifest);
  });

  test("lists the exported resources without secrets or unmapped types", async () => {
    const { manifest } = await manifestFromStdout();
    expect(manifest.resources.map((r) => r.id).sort()).toEqual(
      EXPORTED_IDS.filter((id) => id !== SECRET_ID).sort(),
    );
  });

  test("leaves out every read-only property", async () => {
    const { manifest } = await manifestFromStdout();
    expect(Object.keys(propertiesOf(manifest, SITE_ID))).not.toContain(
      "pausedAt",
    );
    for (const id of DOMAIN_IDS) {
      const keys = Object.keys(propertiesOf(manifest, id));
      expect(keys).not.toContain("status");
      expect(keys).not.toContain("origin");
    }
    for (const id of [POSTGRES_ID, MONGO_ID]) {
      const keys = Object.keys(propertiesOf(manifest, id));
      expect(keys).not.toContain("database");
      expect(keys).not.toContain("username");
    }
    const redis = Object.keys(propertiesOf(manifest, REDIS_ID));
    expect(redis).not.toContain("keyPrefix");
    expect(redis).not.toContain("username");
    expect(Object.keys(propertiesOf(manifest, MEILI_ID))).not.toContain(
      "keyUid",
    );
  });

  test("keeps writable properties under their platform names", async () => {
    const { manifest } = await manifestFromStdout();
    expect(propertiesOf(manifest, SITE_ID)).toMatchObject({
      projectSlug: "web-app",
      repository: {
        owner: "denizlg24",
        name: "web-app",
        productionBranch: "main",
      },
      memoryReservationMb: 512,
      autoDeploy: false,
    });
    expect(propertiesOf(manifest, VAULT_ID)).toMatchObject({
      softDeleteRetentionDays: 30,
      purgeProtection: true,
    });
  });

  test("still carries the settings' plain values", async () => {
    const { manifest } = await manifestFromStdout();
    const strings = new Set<string>();
    const visit = (node: unknown): void => {
      if (typeof node === "string") strings.add(node);
      else if (Array.isArray(node)) for (const item of node) visit(item);
      else if (isRecord(node))
        for (const child of Object.values(node)) visit(child);
    };
    visit(propertiesOf(manifest, SETTINGS_ID));
    for (const value of Object.values(PLAIN_VALUES)) {
      expect({ value, found: strings.has(value) }).toEqual({
        value,
        found: true,
      });
    }
  });

  test("--no-values has no effect on the json manifest", async () => {
    const { parsed } = await manifestFromStdout();
    const result = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "json",
      "--no-values",
    ]);
    expect(result.exitCode).toBe(0);
    const reduced: unknown = JSON.parse(result.stdout);
    expect(reduced).toEqual(parsed);
  });

  test("dz apply --what-if accepts the manifest and plans its resources", async () => {
    const out = join(sandbox.root, "manifests");
    const exported = await sandbox.run(api, [
      "group",
      "export",
      "-g",
      GROUP,
      "--format",
      "json",
      "--out",
      out,
    ]);
    expect(exported.exitCode).toBe(0);
    const file = join(out, `${GROUP}.json`);
    const manifest = manifestSchema.parse(
      JSON.parse(await Bun.file(file).text()),
    );
    const result = await sandbox.run(api, ["apply", "-f", file, "--what-if"]);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const plan = bodyOf(
      only(api.platform("POST", `/resourceGroups/${GROUP}/whatIf`)),
    );
    if (!isRecord(plan) || !Array.isArray(plan.resources)) {
      throw new Error("whatIf body has no resources");
    }
    expect(plan.mode).toBe("incremental");
    const planned = plan.resources.map((r) => (isRecord(r) ? r.id : null));
    expect(planned.sort()).toEqual(manifest.resources.map((r) => r.id).sort());
    expect(api.writes()).toHaveLength(0);
  });
});
