/**
 * Plan 039 §8 adoption gate against the real API: a throwaway stack of
 * containers, a locally booted apps/api, `dz group export --format tf` and the
 * deniz provider driven by OpenTofu. Imports must plan clean, apply must store
 * state through the API's tfstate backend, and a second plan must be clean.
 *
 *   bun run scripts/platform-terraform-e2e.ts
 *
 * Needs docker, go, tofu and bun on PATH. Never reads or writes any
 * environment but its own: every port is local and every container is removed
 * on exit. `PLATFORM_TF_E2E_KEEP=1` keeps the temp directory for inspection.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  authAccount,
  authUser,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  hashPassword,
  users,
} from "@repo/cloud-core";
import { oauthClientCredentialsSchema } from "@repo/schemas/cloud";
import { acceptedWriteSchema, operationSchema } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";
import { z } from "zod";

const ROOT = resolve(import.meta.dir, "../../..");
const API_DIR = resolve(ROOT, "apps/api");
const DZ_DIR = resolve(ROOT, "apps/dz");
const PROVIDER_DIR = resolve(ROOT, "apps/terraform-provider");
const MIGRATIONS_DIR = resolve(ROOT, "packages/cloud-core/drizzle");

const GROUP = "demo";
const PROJECT = "demo";
const SITE = "demo-web";
const SITE_ID = `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/${SITE}`;
const PROVIDER_VERSION = "0.1.0";
const PLAIN_VALUE = "plain-e2e-value-7c1f";

const run = randomBytes(3).toString("hex");
const work = mkdtempSync(join(tmpdir(), "platform-tf-e2e-"));
const containers: string[] = [];
const children: Array<{ kill(): void }> = [];

function log(message: string): void {
  console.log(`[e2e] ${message}`);
}

function fail(message: string): never {
  throw new Error(message);
}

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response("") });
  const { port } = server;
  server.stop(true);
  if (port === undefined) fail("no free port");
  return port;
}

interface Exec {
  code: number;
  out: string;
}

async function exec(
  cmd: string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    stdin?: string;
  } = {},
): Promise<Exec> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: stdout + stderr };
}

async function must(
  cmd: string[],
  options: Parameters<typeof exec>[1] = {},
): Promise<string> {
  const result = await exec(cmd, options);
  if (result.code !== 0) {
    fail(`${cmd.join(" ")} exited ${result.code}\n${result.out}`);
  }
  return result.out;
}

async function until(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    await Bun.sleep(500);
  }
}

async function startContainer(
  name: string,
  image: string,
  hostPort: number,
  containerPort: number,
  env: Record<string, string> = {},
  command: string[] = [],
): Promise<string> {
  const full = `ptfe2e-${run}-${name}`;
  const args = ["docker", "run", "-d", "--rm", "--name", full];
  for (const [key, value] of Object.entries(env)) {
    args.push("-e", `${key}=${value}`);
  }
  args.push("-p", `127.0.0.1:${hostPort}:${containerPort}`, image, ...command);
  await must(args);
  containers.push(full);
  return full;
}

interface Http {
  status: number;
  headers: Headers;
  text: string;
}

async function http(
  url: string,
  init: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Http> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

function expectStatus(response: Http, expected: number[], what: string): Http {
  if (!expected.includes(response.status)) {
    fail(
      `${what}: expected ${expected.join("/")}, got ${response.status}\n${response.text}`,
    );
  }
  return response;
}

const steps: Array<{ name: string; ok: boolean }> = [];

async function step<T>(name: string, body: () => Promise<T>): Promise<T> {
  log(`>> ${name}`);
  try {
    const result = await body();
    steps.push({ name, ok: true });
    log(`ok ${name}`);
    return result;
  } catch (error) {
    steps.push({ name, ok: false });
    log(`FAILED ${name}`);
    throw error;
  }
}

async function main(): Promise<void> {
  const ports = {
    pg: freePort(),
    redis: freePort(),
    mongo: freePort(),
    meili: freePort(),
    api: freePort(),
    agent: freePort(),
  };
  const meiliKey = `e2e-meili-${randomBytes(12).toString("hex")}`;
  const dbName = "denizcloud_e2e";
  const databaseUrl = `postgresql://postgres:pw@127.0.0.1:${ports.pg}/${dbName}`;
  const apiUrl = `http://127.0.0.1:${ports.api}`;
  const base = `${apiUrl}/platform/v1`;

  const pg = await step("start throwaway containers", async () => {
    const [pgName] = await Promise.all([
      startContainer("pg", "postgres:17", ports.pg, 5432, {
        POSTGRES_PASSWORD: "pw",
        POSTGRES_DB: dbName,
      }),
      // The Redis provisioner issues ACL SETUSER and saves, which needs an ACL file.
      startContainer("redis", "redis:7-alpine", ports.redis, 6379, {}, [
        "sh",
        "-c",
        "touch /data/users.acl && exec redis-server --aclfile /data/users.acl",
      ]),
      startContainer("mongo", "mongo:8.2", ports.mongo, 27017),
      startContainer("meili", "getmeili/meilisearch:v1.38", ports.meili, 7700, {
        MEILI_MASTER_KEY: meiliKey,
        MEILI_ENV: "development",
      }),
    ]);
    if (!pgName) fail("postgres container missing");
    await until("postgres", async () => {
      const probe = await exec([
        "docker",
        "exec",
        pgName,
        "psql",
        // The image's init server answers on the unix socket before restarting.
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        dbName,
        "-tAc",
        "select 1",
      ]);
      return probe.code === 0;
    });
    await until("meilisearch", async () => {
      const health = await fetch(`http://127.0.0.1:${ports.meili}/health`);
      return health.ok;
    });
    return pgName;
  });

  await step("apply every drizzle migration in order", async () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of files) {
      // Same as `sed 's/--> statement-breakpoint//'`: the marker goes, the
      // statement on its line stays.
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8").replaceAll(
        "--> statement-breakpoint",
        "",
      );
      const result = await exec(
        [
          "docker",
          "exec",
          "-i",
          pg,
          "psql",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "postgres",
          "-d",
          dbName,
        ],
        { stdin: sql },
      );
      if (result.code !== 0) fail(`migration ${file} failed\n${result.out}`);
    }
    log(`applied ${files.length} migrations`);
  });

  const kmsDir = join(work, "kms");
  mkdirSync(kmsDir, { mode: 0o700 });
  const keyFile = join(kmsDir, "root-1.key");
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  chmodSync(keyFile, 0o600);

  // The API only needs an agent that answers; site creation writes rows and
  // treats a failed first deployment as a warning.
  const agent = Bun.serve({
    port: ports.agent,
    hostname: "127.0.0.1",
    fetch: () => Response.json({}),
  });
  children.push({ kill: () => agent.stop(true) });

  await step("boot apps/api", async () => {
    const dataDir = join(work, "data");
    mkdirSync(join(dataDir, "ssd"), { recursive: true });
    mkdirSync(join(dataDir, "hdd"), { recursive: true });
    const proc = Bun.spawn(["bun", "src/index.ts"], {
      cwd: API_DIR,
      env: {
        ...process.env,
        PORT: String(ports.api),
        DATABASE_URL: databaseUrl,
        REDIS_ADMIN_URL: `redis://127.0.0.1:${ports.redis}`,
        MONGODB_URI: `mongodb://127.0.0.1:${ports.mongo}/e2e`,
        MONGODB_ADMIN_URI: `mongodb://127.0.0.1:${ports.mongo}/admin`,
        MEILISEARCH_URL: `http://127.0.0.1:${ports.meili}`,
        MEILI_MASTER_KEY: meiliKey,
        BETTER_AUTH_SECRET: `e2e-${randomBytes(24).toString("hex")}`,
        BETTER_AUTH_URL: apiUrl,
        // dz asks for its API URL as the audience; the loopback issuer would
        // otherwise select the localhost:3001 resource set.
        OAUTH_RESOURCE_API: apiUrl,
        S3_CREDENTIAL_ENCRYPTION_KEY: randomBytes(24).toString("hex"),
        DATABASE_CREDENTIAL_ENCRYPTION_KEY: randomBytes(24).toString("hex"),
        DEPLOY_ENV_ENCRYPTION_KEY: randomBytes(24).toString("hex"),
        JWT_SECRET: randomBytes(24).toString("hex"),
        TERMINAL_TICKET_SECRET: randomBytes(24).toString("hex"),
        SSD_STORAGE_PATH: join(dataDir, "ssd"),
        HDD_STORAGE_PATH: join(dataDir, "hdd"),
        PLATFORM_KMS_DIR: kmsDir,
        POSTGRES_EXTERNAL_HOST: `127.0.0.1:${ports.pg}`,
        POSTGRES_INTERNAL_HOST: `127.0.0.1:${ports.pg}`,
        DEPLOY_AGENT_URL: `http://127.0.0.1:${ports.agent}`,
        DEPLOY_AGENT_TOKEN: randomBytes(24).toString("hex"),
        // Nothing listens here; the metrics sampler logs and moves on.
        DOCKER_HOST: "tcp://127.0.0.1:1",
      },
      stdout: Bun.file(join(work, "api.log")),
      stderr: Bun.file(join(work, "api.log")),
    });
    children.push({ kill: () => proc.kill() });
    await until("api /healthz", async () => {
      const health = await fetch(`${apiUrl}/healthz`);
      return health.ok;
    });
    // The runtime is built on the first /api/* request.
    await until(
      "api runtime",
      async () => (await fetch(`${apiUrl}/api/me`)).status === 401,
      90_000,
    );
  });

  const clientId = { id: "", secret: "" };
  async function mintToken(): Promise<string> {
    const basic = Buffer.from(`${clientId.id}:${clientId.secret}`).toString(
      "base64",
    );
    const response = expectStatus(
      await http(`${apiUrl}/api/auth/oauth2/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${basic}`,
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          resource: apiUrl,
          scope: "superuser",
        }).toString(),
      }),
      [200],
      "token",
    );
    return z
      .object({ access_token: z.string() })
      .parse(JSON.parse(response.text)).access_token;
  }

  await step("superuser and client_credentials token", async () => {
    const db = createDb(databaseUrl, { max: 1 });
    try {
      const id = crypto.randomUUID();
      const username = "e2e-owner";
      const password = `e2e-${randomBytes(12).toString("hex")}`;
      const now = new Date();
      await db.insert(authUser).values({
        id,
        createdAt: now,
        displayUsername: username,
        email: `${username}@example.com`,
        emailVerified: false,
        name: username,
        realm: "cloud",
        role: "admin",
        status: "active",
        twoFactorEnabled: false,
        updatedAt: now,
        username,
      });
      await db.insert(authAccount).values({
        id: `credential:${id}`,
        accountId: id,
        issuer: CREDENTIAL_ACCOUNT_ISSUER,
        password: await hashPassword(password),
        providerId: "credential",
        userId: id,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(users).values({
        id,
        createdAt: now,
        email: `${username}@example.com`,
        passwordHash: await hashPassword(password),
        role: "superuser",
        status: "active",
        totpEnabled: true,
        updatedAt: now,
        username,
      });
      // TOTP is mandatory for sign-in to complete a session, so the factor is
      // switched on only after the credential sign-in below has its cookie.
      const signIn = await fetch(`${apiUrl}/api/auth/sign-in/username`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://auth.denizlg24.com",
        },
        body: JSON.stringify({ username, password }),
      });
      if (!signIn.ok) fail(`sign-in ${signIn.status}: ${await signIn.text()}`);
      const cookie = signIn.headers
        .getSetCookie()
        .map((entry) => entry.split(";", 1)[0])
        .join("; ");
      await db
        .update(authUser)
        .set({ twoFactorEnabled: true })
        .where(eq(authUser.id, id));
      const created = expectStatus(
        await http(`${apiUrl}/api/oauth/clients`, {
          method: "POST",
          cookie,
          headers: { origin: "https://auth.denizlg24.com" },
          body: JSON.stringify({
            kind: "service",
            name: "platform-terraform-e2e",
            resources: [apiUrl],
          }),
        }),
        [201],
        "create service client",
      );
      const credentials = oauthClientCredentialsSchema.parse(
        z.object({ data: z.unknown() }).parse(JSON.parse(created.text)).data,
      );
      if (credentials.clientSecret === null)
        fail("service client has no secret");
      clientId.id = credentials.clientId;
      clientId.secret = credentials.clientSecret;
      await mintToken();
    } finally {
      await db.$client.end();
    }
  });

  async function platform(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Http> {
    return http(`${base}${path}`, {
      method,
      token: await mintToken(),
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "x-platform-caller": "portal" },
    });
  }

  /** A write that may be accepted asynchronously; resolves once it settled. */
  async function write(
    path: string,
    body: unknown,
    what: string,
  ): Promise<void> {
    const response = expectStatus(
      await platform("PUT", path, body),
      [200, 201, 202],
      what,
    );
    if (response.status !== 202) return;
    const accepted = acceptedWriteSchema.parse(JSON.parse(response.text));
    let settled = accepted.operation;
    await until(
      `${what} operation`,
      async () => {
        const polled = expectStatus(
          await platform("GET", `/operations/${accepted.operation.id}`),
          [200],
          `${what} poll`,
        );
        settled = operationSchema.parse(JSON.parse(polled.text));
        return settled.status !== "Accepted" && settled.status !== "Running";
      },
      60_000,
    );
    if (settled.status !== "Succeeded") {
      fail(
        `${what} operation ${settled.status}: ${JSON.stringify(settled.error)}`,
      );
    }
  }

  await step("platform group and platform-kv vault", async () => {
    await write(`/resourceGroups/platform`, {}, "platform group");
    await write(
      `/resourceGroups/platform/providers/Deniz.KeyVault/vaults/platform-kv`,
      {},
      "platform-kv vault",
    );
  });

  await step("demo group with a representative resource set", async () => {
    await write(`/resourceGroups/${GROUP}`, { tags: { env: "e2e" } }, "group");
    await write(
      SITE_ID,
      {
        properties: {
          projectSlug: PROJECT,
          repository: { owner: "denizlg24", name: "demo" },
        },
      },
      "site",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/demo-kv`,
      { properties: { softDeleteRetentionDays: 7 } },
      "key vault",
    );
    expectStatus(
      await platform(
        "PUT",
        `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/demo-kv/secrets/api-token`,
        { value: "e2e-secret-value", contentType: "text/plain" },
      ),
      [200, 201],
      "secret",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.Data/postgresDatabases/demo-pg`,
      { properties: { server: "shared" } },
      "postgres database",
    );
    await write(
      `${SITE_ID}/settings/default`,
      {
        properties: {
          values: {
            PLAIN: { kind: "plain", value: PLAIN_VALUE },
            FROM_VAULT: {
              kind: "vault",
              vault: "demo-kv",
              secret: "api-token",
            },
            DB_URL: {
              kind: "resource",
              resource: "demo-pg",
              property: "connectionString",
            },
          },
        },
      },
      "site settings",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.Storage/buckets/demo-bucket`,
      { properties: { bucket: PROJECT } },
      "bucket",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.Search/meiliIndexes/demo-index`,
      { properties: { indexPrefix: PROJECT } },
      "meili index",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.Data/mongoDatabases/demo-mongo`,
      { properties: { server: "shared" } },
      "mongo database",
    );
    await write(
      `/resourceGroups/${GROUP}/providers/Deniz.Data/redisCaches/demo-redis`,
      { properties: { server: "shared" } },
      "redis cache",
    );
    expectStatus(
      await platform("PUT", `/resourceGroups/${GROUP}/locks/CanNotDelete`, {
        notes: "e2e",
      }),
      [200, 201],
      "group lock",
    );
  });

  const exportDir = join(work, "export");
  const dzEnv = {
    DZ_API_URL: apiUrl,
    DZ_CLIENT_ID: clientId.id,
    DZ_CLIENT_SECRET: clientId.secret,
    DZ_KEYCHAIN: "0",
    XDG_CONFIG_HOME: join(work, "dz-config"),
  };

  const dz = join(DZ_DIR, "dist", "dz");
  await step("build dz and export the group as Terraform", async () => {
    await must(["bun", "run", "build"], { cwd: DZ_DIR });
    if (!existsSync(dz)) fail("dz binary missing after build");
    mkdirSync(exportDir);
    log(
      (
        await must(
          [
            dz,
            "group",
            "export",
            "-g",
            GROUP,
            "--format",
            "tf",
            "--out",
            exportDir,
          ],
          { env: dzEnv },
        )
      ).trim(),
    );
  });

  await step(
    "committed-type files hold no plain value and no token",
    async () => {
      const token = await mintToken();
      for (const file of [
        "main.tf",
        "imports.tf",
        "backend.tf",
        "versions.tf",
        "variables.tf",
      ]) {
        const content = readFileSync(join(exportDir, file), "utf8");
        if (content.includes(PLAIN_VALUE)) fail(`${file} holds a plain value`);
        if (content.includes(token)) fail(`${file} holds a token`);
        if (/authorization|bearer|password/i.test(content)) {
          fail(`${file} carries credentials`);
        }
      }
      const tfvars = readFileSync(
        join(exportDir, "settings.auto.tfvars"),
        "utf8",
      );
      if (!tfvars.includes(PLAIN_VALUE))
        fail("settings.auto.tfvars lacks the value");
      const ignored = readFileSync(join(exportDir, ".gitignore"), "utf8");
      for (const pattern of ["*.auto.tfvars", ".terraform/", "*.tfstate*"]) {
        if (!ignored.includes(pattern)) fail(`.gitignore lacks ${pattern}`);
      }
      const variables = readFileSync(join(exportDir, "variables.tf"), "utf8");
      if (!/sensitive\s*=\s*true/.test(variables))
        fail("variable not sensitive");
    },
  );

  const plugins = join(work, "plugins");
  const cliConfig = join(work, "tofu.rc");
  await step(
    "build and install the provider into a filesystem mirror",
    async () => {
      const mirror = join(
        plugins,
        "registry.denizlg24.com/denizlg24/deniz",
        PROVIDER_VERSION,
        `${(await must(["go", "env", "GOOS"], { cwd: PROVIDER_DIR })).trim()}_${(await must(["go", "env", "GOARCH"], { cwd: PROVIDER_DIR })).trim()}`,
      );
      await must(
        ["make", "install", `VERSION=${PROVIDER_VERSION}`, `MIRROR=${mirror}`],
        { cwd: PROVIDER_DIR },
      );
      writeFileSync(
        cliConfig,
        `provider_installation {
  filesystem_mirror {
    path    = "${plugins}"
    include = ["registry.denizlg24.com/*/*"]
  }
  direct {
    exclude = ["registry.denizlg24.com/*/*"]
  }
}
`,
      );
    },
  );

  /** Through `dz tofu`: fresh token, backend headers and provider env come from dz. */
  async function tofu(args: string[]): Promise<Exec> {
    return exec([dz, "tofu", "--", ...args], {
      cwd: exportDir,
      env: {
        ...dzEnv,
        TF_CLI_CONFIG_FILE: cliConfig,
        TF_IN_AUTOMATION: "1",
      },
    });
  }

  async function tofuMust(
    args: string[],
    allowed: number[] = [0],
  ): Promise<string> {
    const result = await tofu(args);
    if (!allowed.includes(result.code)) {
      fail(`tofu ${args.join(" ")} exited ${result.code}\n${result.out}`);
    }
    return result.out;
  }

  await step("dz tofu init against the http backend", async () => {
    await tofuMust(["init", "-input=false"]);
  });

  await step("tofu plan holds imports only", async () => {
    // OpenTofu counts a pending import as a diff, so the adoption plan exits 2
    // with `-detailed-exitcode`; what matters is that nothing is added,
    // changed or destroyed.
    const result = await tofu([
      "plan",
      "-detailed-exitcode",
      "-input=false",
      "-no-color",
    ]);
    log(`adoption plan exit code ${result.code}`);
    if (result.code !== 0 && result.code !== 2) {
      fail(`tofu plan exited ${result.code}\n${result.out}`);
    }
    const summary = result.out.match(
      /Plan: (\d+) to import, (\d+) to add, (\d+) to change, (\d+) to destroy/,
    );
    if (!summary || summary.slice(2, 5).some((count) => count !== "0")) {
      fail(`plan is not imports only:\n${result.out}`);
    }
    log(summary[0]);
    if (result.out.includes(PLAIN_VALUE))
      fail("plan output leaks a plain value");
    if (!result.out.includes("(sensitive value)")) {
      fail(`plan does not mask the settings\n${result.out}`);
    }
  });

  await step("tofu apply stores state", async () => {
    await tofuMust(["apply", "-auto-approve", "-input=false"]);
    const state = expectStatus(
      await http(`${base}/tfstate/${GROUP}`, { token: await mintToken() }),
      [200],
      "GET tfstate",
    );
    const parsed = z
      .object({ resources: z.array(z.object({ type: z.string() })) })
      .parse(JSON.parse(state.text));
    if (parsed.resources.length === 0) fail("stored state has no resources");
    log(`state holds ${parsed.resources.length} resources`);
  });

  await step("second plan is clean (exit 0)", async () => {
    await tofuMust(["plan", "-detailed-exitcode", "-input=false"]);
  });

  await step(
    "plain tofu with client_credentials and a backend-config file",
    async () => {
      const backendConfig = join(work, "backend.hcl");
      writeFileSync(
        backendConfig,
        `headers = { Authorization = "Bearer ${await mintToken()}" }\n`,
        { mode: 0o600 },
      );
      const env = {
        TF_CLI_CONFIG_FILE: cliConfig,
        TF_IN_AUTOMATION: "1",
        DENIZ_API_URL: apiUrl,
        DENIZ_AUDIENCE: apiUrl,
        DENIZ_CLIENT_ID: clientId.id,
        DENIZ_CLIENT_SECRET: clientId.secret,
      };
      await must(
        [
          "tofu",
          "init",
          "-input=false",
          "-reconfigure",
          `-backend-config=${backendConfig}`,
        ],
        { cwd: exportDir, env },
      );
      await must(["tofu", "plan", "-detailed-exitcode", "-input=false"], {
        cwd: exportDir,
        env,
      });
    },
  );

  await step("a held lock answers 423 and force-unlock clears it", async () => {
    const lockBody = JSON.stringify({
      ID: crypto.randomUUID(),
      Operation: "OperationTypeApply",
      Info: "",
      Who: "e2e@host",
      Version: "1.11.0",
      Created: new Date().toISOString(),
      Path: "",
    });
    const token = await mintToken();
    const lockUrl = `${base}/tfstate/${GROUP}/lock`;
    expectStatus(
      await http(lockUrl, { method: "POST", token, body: lockBody }),
      [200],
      "first lock",
    );
    expectStatus(
      await http(lockUrl, {
        method: "POST",
        token,
        body: lockBody.replace(/"ID":"[^"]+"/, `"ID":"${crypto.randomUUID()}"`),
      }),
      [423],
      "second lock",
    );
    const blocked = await tofu(["plan", "-input=false", "-lock-timeout=0s"]);
    if (blocked.code === 0 || !/lock/i.test(blocked.out)) {
      fail(`plan ran against a held lock\n${blocked.out}`);
    }
    const lockId = z.object({ ID: z.string() }).parse(JSON.parse(lockBody)).ID;
    await tofuMust(["force-unlock", "-force", lockId]);
    await tofuMust(["plan", "-detailed-exitcode", "-input=false"]);
  });
}

async function cleanup(failed: boolean): Promise<void> {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }
  if (containers.length > 0) {
    await exec(["docker", "rm", "-f", ...containers]);
  }
  if (failed || process.env.PLATFORM_TF_E2E_KEEP === "1") {
    log(`kept ${work}`);
  } else {
    rmSync(work, { recursive: true, force: true });
  }
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : error);
} finally {
  await cleanup(failed);
  for (const entry of steps) {
    console.log(`${entry.ok ? "PASS" : "FAIL"}  ${entry.name}`);
  }
}
process.exit(failed ? 1 : 0);
