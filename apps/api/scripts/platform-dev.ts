/**
 * A local Resource Manager for building the cloud console against the real API:
 * a throwaway Postgres in docker (named volume, so restarts are fast), every
 * cloud-core migration, a legacy estate shaped by infra/platform/groups.yaml,
 * the real backfill, vaults, settings, locks and a few failed or running
 * operations, then apps/api itself on localhost until Ctrl-C.
 *
 *   just platform-dev            start (seeds on the first run only)
 *   just platform-dev --reset    drop the volume and seed again
 *
 * Needs docker and bun. Nothing here reads or writes any environment but its
 * own: the API gets a minimal environment of its own, never this shell's.
 * Redis, Mongo and Meilisearch are throwaway containers beside it, so a console
 * write to any data resource really provisions inside them (nothing outside
 * this machine). The deploy agent is a stub: site writes succeed without
 * deploying, a deployment's build log is a simulated build (open deployments
 * stream for ~30s), and a few seeded sites are backed by real local containers
 * whose logs and shell go through the real agent's own runtime-log and exec
 * code. Seeded Mongo/Redis/search resources exist as registry rows only; the
 * engines start empty on every run.
 *
 * PLATFORM_DEV_NAME (default platform-dev) prefixes every container, volume
 * and network this creates, so a second instance can run beside the first when
 * it also gets its own ports.
 *
 * Overrides: PLATFORM_DEV_API_PORT (3001, where apps/cloud looks),
 * PLATFORM_DEV_AGENT_PORT (random), PLATFORM_DEV_CHROMIUM (a Chromium binary
 * for screenshots; default the newest in ~/Library/Caches/ms-playwright),
 * PLATFORM_DEV_PG_PORT (54329), PLATFORM_DEV_REDIS_PORT (63799),
 * PLATFORM_DEV_MONGO_PORT (27099), PLATFORM_DEV_MEILI_PORT (7799),
 * PLATFORM_DEV_DOCKER_HOST (unset: the current docker context, never the
 * root .env's DOCKER_HOST), PLATFORM_DEV_SIGN_IN_PORT (3011),
 * PLATFORM_DEV_HARDWARE_DIR (the agent's /hardware source; default the
 * checked-in apps/deploy-agent/src/host/fixtures/hardware, and
 * fixtures/hardware-upgraded is the same box after the RAM/NVMe/BIOS changes),
 * PLATFORM_DEV_S3_CACHE_MAX_BYTES (32 MiB, the S3 read cache's budget; the
 * cache lives in the state directory),
 * PLATFORM_DEV_NETWORK_DIR (the agent's /network source; default the
 * checked-in apps/deploy-agent/src/host/fixtures/network),
 * PLATFORM_DEV_CLOUD_PORT (3002, the console;
 * must be one of the API's trusted localhost origins).
 *
 * Scheduled jobs run against a real picron built from PICRON_SRC (default
 * apps/picron in this repo; skipped with a message when it or `go` is
 * missing) on a free port, or PLATFORM_DEV_PICRON_PORT. Its SQLite lives in the
 * throwaway state directory, so jobs vanish with the run; the scheduler
 * service client persists in the database and its secret is rotated on every
 * start.
 *
 * Prometheus, Loki and Alertmanager run as throwaway containers named
 * ${NAME}-prometheus, -loki and -alertmanager on free loopback ports
 * (PLATFORM_DEV_PROMETHEUS_PORT, _LOKI_PORT, _ALERTMANAGER_PORT), with the
 * repo's real alert rules, scraping the dev API and sentinel; see
 * lib/platform-dev-observability.ts. Skipped with a message when the images
 * cannot be pulled; the API's observability routes then answer 503.
 *
 * The forge-health sentinel (apps/forge-health) runs for real beside the API,
 * probing the dev Postgres, Mongo, Redis, Meilisearch, agent, docker and
 * picron, on a free port or PLATFORM_DEV_SENTINEL_PORT. The API reads its
 * snapshot exactly as it does on Forge. The deploy agent's `/telemetry` is the
 * real collector, so the console's host and container views carry real numbers.
 *
 * The web terminal daemon (apps/terminal) runs beside the API when `tmux` is
 * on PATH, on a free loopback port or PLATFORM_DEV_TERMINAL_PORT, with a tmux
 * socket of its own (`<PLATFORM_DEV_NAME>-terminal`) whose server is killed on
 * exit. Its shells run as this user in $HOME.
 *
 * VIVADO_URL and VIVADO_TOKEN, when set, are passed on: Vivado itself runs only
 * on Forge, so point them at an instance there through a tunnel.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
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
  authTwoFactor,
  authUser,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type Database,
  deployments,
  deployTargets,
  hashPassword,
  users,
} from "@repo/cloud-core";
import { deployDomains, projects } from "@repo/cloud-core/db/schema";
import { oauthClientCredentialsSchema } from "@repo/schemas/cloud";
import { groupsManifestSchema } from "@repo/schemas/platform";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { startDevAgent } from "./lib/platform-dev-agent";
import { seedEstate } from "./lib/platform-dev-estate";
import { forwardLoopback } from "./lib/platform-dev-loopback";
import {
  type Observability,
  startObservability,
} from "./lib/platform-dev-observability";
import { seedRegistry } from "./lib/platform-dev-registry";
import { seedRuntime } from "./lib/platform-dev-runtime";
import { startDevTraffic } from "./lib/platform-dev-traffic";

const ROOT = resolve(import.meta.dir, "../../..");
const API_DIR = resolve(ROOT, "apps/api");
const MIGRATIONS_DIR = resolve(ROOT, "packages/cloud-core/drizzle");
const MANIFEST_PATH = resolve(ROOT, "infra/platform/groups.yaml");

const NAME = process.env.PLATFORM_DEV_NAME ?? "platform-dev";
if (!/^[a-z][a-z0-9-]{0,30}$/.test(NAME)) {
  throw new Error("PLATFORM_DEV_NAME must match ^[a-z][a-z0-9-]{0,30}$");
}
// Bun loads the root .env, whose DOCKER_HOST points the web sandbox at a docker
// socket proxy that refuses volume deletes and exec. This stack uses the
// current docker context unless PLATFORM_DEV_DOCKER_HOST names another daemon.
if (process.env.PLATFORM_DEV_DOCKER_HOST) {
  process.env.DOCKER_HOST = process.env.PLATFORM_DEV_DOCKER_HOST;
} else {
  delete process.env.DOCKER_HOST;
}
const CONTAINER = `${NAME}-pg`;
const VOLUME = `${NAME}-pgdata`;
const IMAGE = "postgres:17";
const DB_NAME = "denizcloud_platform_dev";
const PG_PORT = Number(process.env.PLATFORM_DEV_PG_PORT ?? 54329);
const ENGINE_PORTS = {
  redis: Number(process.env.PLATFORM_DEV_REDIS_PORT ?? 63799),
  mongo: Number(process.env.PLATFORM_DEV_MONGO_PORT ?? 27099),
  meili: Number(process.env.PLATFORM_DEV_MEILI_PORT ?? 7799),
};
const MEILI_KEY = "platform-dev-meili-master-key";
const AGENT_PORT = Number(process.env.PLATFORM_DEV_AGENT_PORT ?? 0);
const AGENT_TOKEN = "platform-dev-agent-token";
const BROWSER_TOKEN = "platform-dev-screenshot-token-0000000";
const BROWSER_DIR = resolve(ROOT, "apps/browser");
const API_PORT = Number(process.env.PLATFORM_DEV_API_PORT ?? 3001);
const SIGN_IN_PORT = Number(process.env.PLATFORM_DEV_SIGN_IN_PORT ?? 3011);
const CLOUD_PORT = Number(process.env.PLATFORM_DEV_CLOUD_PORT ?? 3002);
const CLOUD_ORIGIN = `http://localhost:${CLOUD_PORT}`;
const SENTINEL_DIR = resolve(ROOT, "apps/forge-health");
const SENTINEL_PORT = Number(process.env.PLATFORM_DEV_SENTINEL_PORT ?? 0);
const TERMINAL_DIR = resolve(ROOT, "apps/terminal");
const TERMINAL_PORT = Number(process.env.PLATFORM_DEV_TERMINAL_PORT ?? 0);
const TERMINAL_SOCKET = `${NAME}-terminal`;
const PICRON_SRC = resolve(ROOT, process.env.PICRON_SRC ?? "apps/picron");
const PICRON_PORT = Number(process.env.PLATFORM_DEV_PICRON_PORT ?? 0);
const PICRON_ADMIN = {
  user: "dev-scheduler",
  password: "platform-dev-picron-password",
};
const PICRON_JWT_KEY = "platform-dev-picron-jwt-key-00000000";
const SCHEDULER_CLIENT_STATE = "scheduler-client";

// A throwaway local database, so every secret below is a fixed constant: the
// volume survives restarts and its sealed values must stay readable.
const DEV_SECRET = "platform-dev-secret-0000000000000000";
const DEV_DATABASE_KEY = "platform-dev-database-key-000000000";
const DEV_DEPLOY_ENV_KEY = "platform-dev-deploy-env-key-0000000";
const DEV_S3_KEY = "platform-dev-s3-key-000000000000000";
const DEV_JWT_KEY = "platform-dev-jwt-key-00000000000000";

const OWNER = {
  username: "dev-owner",
  password: "platform-dev-password",
  totpSecret: "platform-dev-totp-secret",
};

const STATE_VERSION = "1";

const work = mkdtempSync(join(tmpdir(), "platform-dev-"));
const cleanups: Array<() => void | Promise<void>> = [];

function log(message: string): void {
  console.log(`[${NAME}] ${message}`);
}

function fail(message: string): never {
  throw new Error(message);
}

interface Exec {
  code: number;
  out: string;
}

async function exec(
  cmd: string[],
  options: { cwd?: string; env?: Record<string, string>; stdin?: string } = {},
): Promise<Exec> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: options.env ?? process.env,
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
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    const remaining = Math.max(1, deadline - Date.now());
    const settled = await Promise.race([
      check().catch(() => false),
      Bun.sleep(remaining).then(() => false),
    ]);
    if (settled) return;
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    await Bun.sleep(500);
  }
}

function portInUse(port: number): boolean {
  try {
    // All interfaces: a listener on [::] does not conflict with 127.0.0.1 alone.
    const probe = Bun.serve({ port, fetch: () => new Response("") });
    probe.stop(true);
    return false;
  } catch {
    return true;
  }
}

/**
 * Where the dev API binds, never 0.0.0.0. Docker Desktop on macOS forwards
 * `host.docker.internal` to host loopback; on Linux the containers reach the
 * host at the docker bridge gateway, so the API binds there and `localhost`
 * is relayed to it.
 */
async function apiBindAddress(): Promise<string> {
  if (process.platform === "darwin") return "127.0.0.1";
  const gateways = await must([
    "docker",
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{range .IPAM.Config}}{{.Gateway}} {{end}}",
  ]);
  const gateway = gateways
    .split(/\s+/)
    .find((address) => /^\d{1,3}(\.\d{1,3}){3}$/.test(address));
  return gateway ?? fail("the docker bridge network has no IPv4 gateway");
}

/** A minimal environment: this shell's credentials never reach the API. */
function isolatedEnv(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG"]) {
    const value = process.env[key];
    if (value !== undefined) base[key] = value;
  }
  return { ...base, ...extra };
}

const GITHUB_APP_REQUIRED = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
] as const;

/**
 * The developer's real GitHub App, when this shell has one: nothing is
 * seeded or faked, so without the three required keys the API starts with the
 * App unconfigured and the GitHub routes answer 503 GITHUB_NOT_CONFIGURED.
 */
function githubAppEnv(): Record<string, string> {
  const present: Record<string, string> = {};
  for (const key of [...GITHUB_APP_REQUIRED, "GITHUB_APP_SLUG"]) {
    const value = process.env[key];
    if (value !== undefined && value !== "") present[key] = value;
  }
  return GITHUB_APP_REQUIRED.every((key) => key in present) ? present : {};
}

/** Webhooks never reach a laptop, so the installation table is filled by asking GitHub. */
async function syncGithubInstallations(
  apiUrl: string,
  cookie: string,
): Promise<void> {
  if (Object.keys(githubAppEnv()).length === 0) return;
  const response = await fetch(
    `${apiUrl}/platform/v1/github/installations/sync`,
    {
      method: "POST",
      headers: { cookie, origin: CLOUD_ORIGIN },
    },
  );
  if (!response.ok) {
    log(`GitHub installation sync failed: ${response.status}`);
    return;
  }
  const installations: unknown = await response.json();
  log(
    `GitHub installations synced: ${Array.isArray(installations) ? installations.length : 0}`,
  );
}

async function psql(sql: string, tuples = false): Promise<string> {
  return must(
    [
      "docker",
      "exec",
      "-i",
      CONTAINER,
      "psql",
      "-q",
      ...(tuples ? ["-tA"] : []),
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      DB_NAME,
    ],
    { stdin: sql },
  );
}

async function startDatabase(reset: boolean): Promise<void> {
  const info = await exec(["docker", "info", "--format", "{{.ServerVersion}}"]);
  if (info.code !== 0) fail("docker is not running (start Docker or OrbStack)");
  if (!process.env.PLATFORM_DEV_DOCKER_HOST) {
    const endpoint = await exec([
      "docker",
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ]);
    const host = endpoint.out.trim();
    if (endpoint.code === 0 && !/^(unix|npipe):/.test(host)) {
      fail(
        `the selected docker context points at ${host}, not a local daemon; select a local context or set PLATFORM_DEV_DOCKER_HOST`,
      );
    }
  }

  if (reset) {
    await exec(["docker", "rm", "-f", CONTAINER]);
    const removal = await exec(["docker", "volume", "rm", VOLUME]);
    if ((await exec(["docker", "volume", "inspect", VOLUME])).code === 0) {
      fail(`could not remove volume ${VOLUME}\n${removal.out}`);
    }
    log("dropped the previous volume");
  }

  const inspect = await exec([
    "docker",
    "inspect",
    "--format",
    "{{.State.Running}}",
    CONTAINER,
  ]);
  if (inspect.code === 0) {
    if (inspect.out.trim() !== "true")
      await must(["docker", "start", CONTAINER]);
  } else {
    if (portInUse(PG_PORT)) {
      fail(`port ${PG_PORT} is taken; set PLATFORM_DEV_PG_PORT`);
    }
    await must([
      "docker",
      "run",
      "-d",
      "--name",
      CONTAINER,
      "-e",
      "POSTGRES_PASSWORD=pw",
      "-e",
      `POSTGRES_DB=${DB_NAME}`,
      "-v",
      `${VOLUME}:/var/lib/postgresql/data`,
      "-p",
      `127.0.0.1:${PG_PORT}:5432`,
      IMAGE,
    ]);
  }
  cleanups.push(async () => {
    await exec(["docker", "stop", CONTAINER]);
  });
  await until("postgres", async () => {
    const probe = await exec([
      "docker",
      "exec",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      DB_NAME,
      "-tAc",
      "select 1",
    ]);
    return probe.code === 0;
  });
}

/**
 * The API's runtime start-up reconciles Redis ACLs and waits on Mongo and
 * Meilisearch, so each gets a throwaway container. They hold no seeded data:
 * the registry describes resources that exist only as rows.
 */
async function startEngine(
  name: string,
  image: string,
  hostPort: number,
  containerPort: number,
  env: Record<string, string> = {},
  command: string[] = [],
): Promise<void> {
  const container = `${NAME}-${name}`;
  await exec(["docker", "rm", "--force", container]);
  if (portInUse(hostPort)) {
    fail(
      `port ${hostPort} is taken; set PLATFORM_DEV_${name.toUpperCase()}_PORT`,
    );
  }
  const args = ["docker", "run", "-d", "--rm", "--name", container];
  for (const [key, value] of Object.entries(env)) {
    args.push("-e", `${key}=${value}`);
  }
  args.push("-p", `127.0.0.1:${hostPort}:${containerPort}`, image, ...command);
  await must(args);
  cleanups.push(async () => {
    await exec(["docker", "stop", container]);
  });
}

async function startEngines(): Promise<void> {
  await Promise.all([
    // The Redis provisioner issues ACL SETUSER and saves, which needs an ACL file.
    startEngine("redis", "redis:7-alpine", ENGINE_PORTS.redis, 6379, {}, [
      "sh",
      "-c",
      "touch /data/users.acl && exec redis-server --aclfile /data/users.acl",
    ]),
    startEngine("mongo", "mongo:8.2", ENGINE_PORTS.mongo, 27017),
    startEngine(
      "meili",
      "getmeili/meilisearch:v1.38",
      ENGINE_PORTS.meili,
      7700,
      { MEILI_MASTER_KEY: MEILI_KEY, MEILI_ENV: "development" },
    ),
  ]);
  await until("meilisearch", async () => {
    const health = await fetch(`http://127.0.0.1:${ENGINE_PORTS.meili}/health`);
    return health.ok;
  });
}

async function applyMigrations(): Promise<void> {
  await psql(
    "create table if not exists platform_dev_migrations (file text primary key); create table if not exists platform_dev_state (key text primary key, value text not null);",
  );
  const applied = new Set(
    (await psql("select file from platform_dev_migrations", true))
      .split("\n")
      .filter(Boolean),
  );
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  let fresh = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8").replaceAll(
      "--> statement-breakpoint",
      "",
    );
    try {
      await psql(sql);
    } catch (error) {
      fail(`migration ${file} failed\n${String(error)}`);
    }
    await psql(`insert into platform_dev_migrations (file) values ('${file}')`);
    fresh += 1;
  }
  log(`${fresh} migration(s) applied, ${files.length - fresh} already there`);
}

async function stateValue(key: string): Promise<string | null> {
  const out = await psql(
    `select value from platform_dev_state where key = '${key}'`,
    true,
  );
  return out.trim() === "" ? null : out.trim();
}

async function setState(key: string, value: string): Promise<void> {
  await psql(
    `insert into platform_dev_state (key, value) values ('${key}', '${value}') on conflict (key) do update set value = excluded.value`,
  );
}

async function ensureOwner(db: Database): Promise<string> {
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, OWNER.username))
    .limit(1);
  if (existing) return existing.id;

  const id = crypto.randomUUID();
  const now = new Date();
  const email = `${OWNER.username}@example.com`;
  const passwordHash = await hashPassword(OWNER.password);
  await db.insert(authUser).values({
    id,
    createdAt: now,
    displayUsername: OWNER.username,
    email,
    emailVerified: true,
    name: OWNER.username,
    realm: "cloud",
    role: "admin",
    status: "active",
    twoFactorEnabled: true,
    updatedAt: now,
    username: OWNER.username,
  });
  await db.insert(authAccount).values({
    id: `credential:${id}`,
    accountId: id,
    issuer: CREDENTIAL_ACCOUNT_ISSUER,
    password: passwordHash,
    providerId: "credential",
    userId: id,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(users).values({
    id,
    createdAt: now,
    email,
    passwordHash,
    role: "superuser",
    status: "active",
    totpEnabled: true,
    updatedAt: now,
    username: OWNER.username,
  });
  await db.insert(authTwoFactor).values({
    id: crypto.randomUUID(),
    secret: await symmetricEncrypt({
      key: DEV_SECRET,
      data: OWNER.totpSecret,
    }),
    backupCodes: await symmetricEncrypt({ key: DEV_SECRET, data: "[]" }),
    userId: id,
    verified: true,
  });
  return id;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac("sha1", Buffer.from(secret))
    .update(counter)
    .digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0);
  return String(code % 1_000_000).padStart(6, "0");
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((entry) => entry.split(";", 1)[0] ?? "")
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

/**
 * The real sign-in: password, then the TOTP step; returns the session cookie
 * and the Set-Cookie headers the API answered with.
 */
async function signIn(
  apiUrl: string,
): Promise<{ cookie: string; setCookies: string[] }> {
  const headers = {
    "content-type": "application/json",
    origin: CLOUD_ORIGIN,
  };
  const first = await fetch(`${apiUrl}/api/auth/sign-in/username`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      username: OWNER.username,
      password: OWNER.password,
    }),
  });
  if (!first.ok) fail(`sign-in ${first.status}: ${await first.text()}`);
  const challenge = cookieHeader(first);
  const second = await fetch(`${apiUrl}/api/auth/two-factor/verify-totp`, {
    method: "POST",
    headers: { ...headers, cookie: challenge },
    body: JSON.stringify({ code: totp(OWNER.totpSecret) }),
  });
  if (!second.ok) fail(`totp ${second.status}: ${await second.text()}`);
  return {
    cookie: cookieHeader(second),
    setCookies: second.headers.getSetCookie(),
  };
}

/**
 * Cookies ignore ports, so a session cookie set by this localhost listener is
 * sent to the API and the console too. Each visit signs in afresh, so an
 * expired session never needs a restart.
 */
function serveSignIn(apiUrl: string): void {
  if (portInUse(SIGN_IN_PORT)) {
    fail(`port ${SIGN_IN_PORT} is taken; set PLATFORM_DEV_SIGN_IN_PORT`);
  }
  Bun.serve({
    port: SIGN_IN_PORT,
    hostname: "127.0.0.1",
    async fetch() {
      const { setCookies } = await signIn(apiUrl);
      const headers = new Headers({ location: `${CLOUD_ORIGIN}/` });
      for (const entry of setCookies) headers.append("set-cookie", entry);
      return new Response(null, { status: 302, headers });
    },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function dockerSocketPath(): Promise<string> {
  const host = (
    await must([
      "docker",
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ])
  ).trim();
  if (!host.startsWith("unix://")) {
    fail(`the docker endpoint ${host} is not a unix socket`);
  }
  return host.slice("unix://".length);
}

/**
 * apps/browser's real `/screenshot` route on a local headless Chromium, so the
 * API's own client, capture and storage code runs unchanged. Null when no
 * Chromium is installed: screenshots are then off, as on a host with no
 * `BROWSER_URL`.
 */
async function startDevBrowser(): Promise<string | null> {
  const proc = Bun.spawn(["bun", "scripts/dev-server.ts"], {
    cwd: BROWSER_DIR,
    env: isolatedEnv({
      PORT: "0",
      BROWSER_SCREENSHOT_TOKEN: BROWSER_TOKEN,
      ...(process.env.PLATFORM_DEV_CHROMIUM
        ? { PLATFORM_DEV_CHROMIUM: process.env.PLATFORM_DEV_CHROMIUM }
        : {}),
    }),
    stdout: "pipe",
    stderr: "inherit",
  });
  cleanups.push(() => proc.kill());
  const reader = proc.stdout.getReader();
  const first = await Promise.race([
    reader.read(),
    proc.exited.then(() => null),
  ]);
  const port = first?.value
    ? /:(\d+)/.exec(new TextDecoder().decode(first.value))?.[1]
    : undefined;
  if (!port) {
    log("no local Chromium for screenshots; they stay off");
    return null;
  }
  void (async () => {
    while (!(await reader.read()).done) {
      // Drained so the child never blocks on a full pipe.
    }
  })();
  log(`screenshot browser on 127.0.0.1:${port}`);
  return `http://127.0.0.1:${port}`;
}

/** Newest ready production deployment of each site, which is what the console shows first. */
async function captureSeededScreenshots(
  apiUrl: string,
  cookie: string,
): Promise<number> {
  const rows = (
    await psql(
      `select distinct on (g.name, r.name) g.name, r.name, d.id
       from rm_resources r
       join rm_resource_groups g on g.id = r.group_id
       join deployments d on d.target_id::text = r.backing_id
       where r.type = 'Deniz.Web/sites' and r.deleted_at is null
         and d.kind = 'production' and d.status = 'ready'
       order by g.name, r.name, d.ready_at desc nulls last
       limit 16`,
      true,
    )
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|") as [string, string, string]);
  let captured = 0;
  for (const [group, site, id] of rows) {
    const response = await fetch(
      `${apiUrl}/platform/v1/resourceGroups/${group}/providers/Deniz.Web/sites/${site}/deployments/${id}/screenshot`,
      { method: "POST", headers: { cookie, origin: CLOUD_ORIGIN } },
    );
    if (response.ok) captured += 1;
    else log(`screenshot ${group}/${site}: ${response.status}`);
  }
  return captured;
}

/** Sites that went ready before icons existed, or whose fetch failed, get another go on boot. */
async function backfillSiteIcons(
  apiUrl: string,
  cookie: string,
): Promise<number> {
  const rows = (
    await psql(
      `select g.name, r.name
       from rm_resources r
       join rm_resource_groups g on g.id = r.group_id
       where r.type = 'Deniz.Web/sites' and r.deleted_at is null
         and r.backing_type = 'deploy_target'
         and not exists (select 1 from deploy_site_icons i where i.target_id::text = r.backing_id)
         and exists (select 1 from deployments d where d.target_id::text = r.backing_id
                     and d.kind = 'production' and d.status = 'ready')
       order by g.name, r.name`,
      true,
    )
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|") as [string, string]);
  let stored = 0;
  for (const [group, site] of rows) {
    const response = await fetch(
      `${apiUrl}/platform/v1/resourceGroups/${group}/providers/Deniz.Web/sites/${site}/icon`,
      { method: "POST", headers: { cookie, origin: CLOUD_ORIGIN } },
    );
    if (response.ok) stored += 1;
    else log(`icon ${group}/${site}: ${response.status}`);
  }
  return stored;
}

let sentinelHandle: Sentinel | null = null;
let terminalUrl: string | null = null;

interface ApiHandle {
  apiUrl: string;
  restart: () => Promise<void>;
}

/** Extra API environment; the scheduler's once picron is up. */
let schedulerEnv: Record<string, string> = {};

/** Metrics token, webhook token and stack URLs once the observability stack is up. */
let observabilityEnv: Record<string, string> = {};
let observability: Observability | null = null;

interface Sentinel {
  url: string;
  env: Record<string, string>;
}

/**
 * The real forge-health daemon, configured from the throwaway stack. Engine
 * credentials are files in a temp credentials directory exactly as systemd
 * hands them over. Host pressure is read from /proc, which macOS lacks, so
 * those readings come back null; storage, S3 and tunnel groups are left out.
 */
async function startSentinel(options: {
  agentPort: number;
  dockerSocket: string;
  apiUrl: string;
  picronPort: number | null;
}): Promise<Sentinel> {
  const dir = join(work, "sentinel");
  const credentials = join(dir, "credentials");
  mkdirSync(credentials, { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, "state"), { recursive: true });
  const credential = (name: string, value: string): string => {
    writeFileSync(join(credentials, name), value, { mode: 0o600 });
    return name;
  };
  const port = SENTINEL_PORT || freePort();
  if (SENTINEL_PORT && portInUse(port)) {
    fail(`port ${port} is taken; set PLATFORM_DEV_SENTINEL_PORT`);
  }
  const readToken = randomBytes(24).toString("hex");
  const apiToken = randomBytes(24).toString("hex");
  const logPath = join(dir, "sentinel.log");
  const proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: SENTINEL_DIR,
    env: isolatedEnv({
      FORGE_HEALTH_HOST: "127.0.0.1",
      FORGE_HEALTH_PORT: String(port),
      AGENT_HEALTH_URL: `http://127.0.0.1:${options.agentPort}/healthz`,
      DOCKER_SOCKET: options.dockerSocket,
      CREDENTIALS_DIRECTORY: credentials,
      FORGE_HEALTH_STATE_DIR: join(dir, "state"),
      POSTGRES_HEALTH_CREDENTIAL: credential("postgres-url", databaseUrl()),
      MONGO_HEALTH_CREDENTIAL: credential(
        "mongo-url",
        `mongodb://127.0.0.1:${ENGINE_PORTS.mongo}/admin`,
      ),
      REDIS_HEALTH_INSTANCES: `shared=${credential("redis-url", `redis://127.0.0.1:${ENGINE_PORTS.redis}`)}`,
      MEILI_HEALTH_URL: `http://127.0.0.1:${ENGINE_PORTS.meili}`,
      ...(options.picronPort
        ? { PICRON_HEALTH_URL: `http://127.0.0.1:${options.picronPort}` }
        : {}),
      API_URL: options.apiUrl,
      FORGE_HEALTH_API_TOKEN: apiToken,
      FORGE_HEALTH_READ_TOKEN: readToken,
    }),
    stdout: Bun.file(logPath),
    stderr: Bun.file(logPath),
  });
  cleanups.push(() => proc.kill(9));
  const url = `http://127.0.0.1:${port}`;
  log(`forge-health sentinel on ${url}, log: ${logPath}`);
  return {
    url,
    env: {
      FORGE_HEALTH_URL: url,
      FORGE_HEALTH_READ_TOKEN: readToken,
      FORGE_HEALTH_API_TOKEN: apiToken,
      DR_SYNTHETIC_TOKEN: randomBytes(24).toString("hex"),
    },
  };
}

/**
 * The real terminal daemon, ticketed with the secret the API mints with; the
 * API environment that points at it, or none (logged) when tmux is missing.
 * Sessions live on a dedicated tmux socket, so killing its server on exit
 * touches nothing else.
 */
function startTerminal(): Record<string, string> {
  const tmux = Bun.which("tmux");
  if (!tmux) {
    log("terminal: skipped, tmux is not installed");
    return {};
  }
  const port = TERMINAL_PORT || freePort();
  if (TERMINAL_PORT && portInUse(port)) {
    fail(`port ${port} is taken; set PLATFORM_DEV_TERMINAL_PORT`);
  }
  const dir = join(work, "terminal");
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "terminal.log");
  const shell = process.env.SHELL;
  const proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: TERMINAL_DIR,
    env: isolatedEnv({
      HOST: "127.0.0.1",
      PORT: String(port),
      TERMINAL_TICKET_SECRET: DEV_JWT_KEY,
      TMUX_SOCKET_NAME: TERMINAL_SOCKET,
      ...(shell ? { SHELL: shell } : {}),
    }),
    stdout: Bun.file(logPath),
    stderr: Bun.file(logPath),
  });
  cleanups.push(async () => {
    proc.kill();
    await proc.exited;
    await exec([tmux, "-L", TERMINAL_SOCKET, "kill-server"], {
      env: isolatedEnv({}),
    });
  });
  terminalUrl = `ws://127.0.0.1:${port}`;
  log(
    `terminal on 127.0.0.1:${port} (tmux -L ${TERMINAL_SOCKET}), log: ${logPath}`,
  );
  return { TERMINAL_SERVER_URL: terminalUrl };
}

async function bootApi(
  db: Database,
  dockerSocket: string,
  browserUrl: string | null,
  picronPort: number | null,
): Promise<ApiHandle> {
  if (portInUse(API_PORT)) {
    fail(`port ${API_PORT} is taken; set PLATFORM_DEV_API_PORT`);
  }
  const apiUrl = `http://localhost:${API_PORT}`;
  const bindAddress = await apiBindAddress();
  if (bindAddress !== "127.0.0.1") {
    cleanups.push(forwardLoopback(API_PORT, bindAddress));
  }
  const kmsDir = join(work, "kms");
  mkdirSync(kmsDir, { mode: 0o700 });
  const keyFile = join(kmsDir, "root-1.key");
  // Derived, so vault secrets sealed in an earlier run still open.
  writeFileSync(
    keyFile,
    createHash("sha256").update("platform-dev-kms-root-1").digest(),
    { mode: 0o600 },
  );
  chmodSync(keyFile, 0o600);

  const dataDir = join(work, "data");
  mkdirSync(join(dataDir, "ssd"), { recursive: true });
  mkdirSync(join(dataDir, "hdd"), { recursive: true });
  /**
   * The routing table the real agent would hold: the newest ready deployment
   * of each target and kind. Seeded rows carry no port, so the upstream is a
   * stable stand-in in the agent's port range.
   */
  const liveRoutes = async () => {
    const rows = await db
      .select({
        deploymentId: deployments.id,
        projectSlug: projects.slug,
        kind: deployments.kind,
        hostname: deployments.hostname,
        port: deployments.port,
        targetId: deployments.targetId,
      })
      .from(deployments)
      .innerJoin(deployTargets, eq(deployTargets.id, deployments.targetId))
      .innerJoin(projects, eq(projects.id, deployTargets.projectId))
      .where(
        and(eq(deployments.status, "ready"), isNull(deployments.stoppedAt)),
      )
      .orderBy(desc(deployments.readyAt));
    const domains = await db
      .select({
        targetId: deployDomains.targetId,
        hostname: deployDomains.hostname,
      })
      .from(deployDomains);
    const seen = new Set<string>();
    return rows.flatMap((row) => {
      const slot = `${row.targetId}|${row.kind}`;
      if (!row.hostname || seen.has(slot)) return [];
      seen.add(slot);
      const extra =
        row.kind === "production"
          ? domains
              .filter((domain) => domain.targetId === row.targetId)
              .map((domain) => domain.hostname)
          : [];
      const port =
        row.port ??
        24_000 +
          (createHash("sha256")
            .update(row.deploymentId)
            .digest()
            .readUInt16BE(0) %
            1_000);
      return [
        {
          deploymentId: row.deploymentId,
          projectSlug: row.projectSlug,
          kind: row.kind,
          hostnames: [...new Set([row.hostname, ...extra])],
          upstream: `127.0.0.1:${port}`,
        },
      ];
    });
  };
  const agent = startDevAgent({
    port: AGENT_PORT,
    token: AGENT_TOKEN,
    dockerSocket,
    dataDir,
    hardwareDir:
      process.env.PLATFORM_DEV_HARDWARE_DIR ??
      join(ROOT, "apps/deploy-agent/src/host/fixtures/hardware"),
    networkDir:
      process.env.PLATFORM_DEV_NETWORK_DIR ??
      join(ROOT, "apps/deploy-agent/src/host/fixtures/network"),
    listRoutes: liveRoutes,
    log,
    lookupDeployment: async (id) => {
      if (!UUID.test(id)) return null;
      const [row] = await db
        .select({
          id: deployments.id,
          kind: deployments.kind,
          status: deployments.status,
          gitRef: deployments.gitRef,
          gitSha: deployments.gitSha,
          error: deployments.error,
          site: deployTargets.name,
        })
        .from(deployments)
        .innerJoin(deployTargets, eq(deployTargets.id, deployments.targetId))
        .where(eq(deployments.id, id))
        .limit(1);
      return row ?? null;
    },
  });
  cleanups.push(() => agent.stop());
  const stopTraffic = await startDevTraffic({
    db,
    liveDeploymentIds: async () =>
      (await liveRoutes()).map((route) => route.deploymentId),
  });
  cleanups.push(stopTraffic);
  log(`stub deploy agent on 127.0.0.1:${agent.port}`);

  const sentinel = await startSentinel({
    agentPort: agent.port ?? fail("the dev agent has no port"),
    dockerSocket,
    apiUrl,
    picronPort,
  });
  sentinelHandle = sentinel;
  const terminalEnv = startTerminal();
  const logPath = join(work, "api.log");
  let current: ReturnType<typeof Bun.spawn> | null = null;
  cleanups.push(() => current?.kill(9));
  const spawnApi = async (): Promise<void> => {
    const proc = Bun.spawn(["bun", "--no-env-file", "src/index.ts"], {
      cwd: API_DIR,
      env: isolatedEnv({
        PORT: String(API_PORT),
        API_HOSTNAME: bindAddress,
        DATABASE_URL: databaseUrl(),
        REDIS_ADMIN_URL: `redis://127.0.0.1:${ENGINE_PORTS.redis}`,
        MONGODB_URI: `mongodb://127.0.0.1:${ENGINE_PORTS.mongo}/platform-dev`,
        MONGODB_ADMIN_URI: `mongodb://127.0.0.1:${ENGINE_PORTS.mongo}/admin`,
        MEILISEARCH_URL: `http://127.0.0.1:${ENGINE_PORTS.meili}`,
        MEILI_MASTER_KEY: MEILI_KEY,
        BETTER_AUTH_SECRET: DEV_SECRET,
        BETTER_AUTH_URL: apiUrl,
        OAUTH_RESOURCE_API: apiUrl,
        S3_CREDENTIAL_ENCRYPTION_KEY: DEV_S3_KEY,
        DATABASE_CREDENTIAL_ENCRYPTION_KEY: DEV_DATABASE_KEY,
        DEPLOY_ENV_ENCRYPTION_KEY: DEV_DEPLOY_ENV_KEY,
        JWT_SECRET: DEV_JWT_KEY,
        TERMINAL_TICKET_SECRET: DEV_JWT_KEY,
        SSD_STORAGE_PATH: join(dataDir, "ssd"),
        HDD_STORAGE_PATH: join(dataDir, "hdd"),
        S3_READ_CACHE_DIR: join(dataDir, "s3-cache"),
        S3_READ_CACHE_MAX_BYTES:
          process.env.PLATFORM_DEV_S3_CACHE_MAX_BYTES ??
          String(32 * 1024 * 1024),
        PLATFORM_KMS_DIR: kmsDir,
        POSTGRES_EXTERNAL_HOST: `127.0.0.1:${PG_PORT}`,
        POSTGRES_INTERNAL_HOST: `127.0.0.1:${PG_PORT}`,
        MONGODB_EXTERNAL_HOST: `127.0.0.1:${ENGINE_PORTS.mongo}`,
        REDIS_EXTERNAL_HOST: `127.0.0.1:${ENGINE_PORTS.redis}`,
        DEPLOY_AGENT_URL: `http://127.0.0.1:${agent.port}`,
        DEPLOY_AGENT_TOKEN: AGENT_TOKEN,
        DOCKER_HOST: "tcp://127.0.0.1:1",
        ...sentinel.env,
        ...terminalEnv,
        ...(process.env.HOST_JOBS_URL
          ? {
              HOST_JOBS_URL: process.env.HOST_JOBS_URL,
              HOST_JOBS_TOKEN: process.env.HOST_JOBS_TOKEN,
            }
          : {}),
        ...(process.env.VIVADO_URL
          ? {
              VIVADO_URL: process.env.VIVADO_URL,
              VIVADO_TOKEN: process.env.VIVADO_TOKEN,
            }
          : {}),
        ...schedulerEnv,
        ...observabilityEnv,
        ...githubAppEnv(),
        ...(browserUrl
          ? { BROWSER_URL: browserUrl, BROWSER_SCREENSHOT_TOKEN: BROWSER_TOKEN }
          : {}),
      }),
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
    });
    current = proc;
    log(`API log: ${logPath}`);
    log(
      Object.keys(githubAppEnv()).length > 0
        ? "GitHub App: forwarded from the environment"
        : "GitHub App: not configured (set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_WEBHOOK_SECRET to browse repositories)",
    );
    await until(
      "api /healthz",
      async () => (await fetch(`${apiUrl}/healthz`)).ok,
    );
    // The runtime is built on the first /api/* request.
    await until(
      "api runtime",
      async () => (await fetch(`${apiUrl}/api/me`)).status === 401,
      90_000,
    );
  };
  await spawnApi();
  return {
    apiUrl,
    restart: async () => {
      current?.kill(9);
      await current?.exited;
      await spawnApi();
    },
  };
}

const credentialsBody = z.object({ data: oauthClientCredentialsSchema });

interface PicronBuild {
  binary: string;
  port: number;
}

function freePort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = probe.port;
  probe.stop(true);
  if (port === undefined) fail("no free port for picron");
  return port;
}

/** Null, with the reason logged, when picron cannot be built here. */
async function buildPicron(): Promise<PicronBuild | null> {
  if (!existsSync(join(PICRON_SRC, "go.mod"))) {
    log(`picron: skipped, no source at ${PICRON_SRC} (set PICRON_SRC)`);
    return null;
  }
  if (!Bun.which("go")) {
    log("picron: skipped, go is not installed");
    return null;
  }
  const dir = join(work, "picron");
  mkdirSync(dir, { recursive: true });
  const binary = join(dir, "picron");
  const built = await exec(["go", "build", "-o", binary, "."], {
    cwd: PICRON_SRC,
    env: isolatedEnv({}),
  });
  if (built.code !== 0) {
    log(`picron: skipped, go build failed\n${built.out}`);
    return null;
  }
  const port = PICRON_PORT || freePort();
  if (PICRON_PORT && portInUse(port)) {
    fail(`port ${port} is taken; set PLATFORM_DEV_PICRON_PORT`);
  }
  return { binary, port };
}

/**
 * The service client picron resolves with, made through the API's own client
 * route as the signed-in owner. The client persists in the database; its
 * secret is shown once, so every start rotates it. `created` tells the caller
 * the API was booted without this client id.
 */
async function ensureSchedulerClient(
  apiUrl: string,
  cookie: string,
): Promise<{ clientId: string; clientSecret: string; created: boolean }> {
  const headers = {
    cookie,
    origin: CLOUD_ORIGIN,
    "content-type": "application/json",
  };
  const credentials = async (
    response: Response,
  ): Promise<{ clientId: string; clientSecret: string }> => {
    if (!response.ok) {
      fail(`scheduler client ${response.status}: ${await response.text()}`);
    }
    const { data: parsed } = credentialsBody.parse(await response.json());
    if (!parsed.clientSecret)
      fail("scheduler client came back without a secret");
    return { clientId: parsed.clientId, clientSecret: parsed.clientSecret };
  };
  const stored = await stateValue(SCHEDULER_CLIENT_STATE);
  if (stored) {
    const rotated = await fetch(
      `${apiUrl}/api/oauth/clients/${encodeURIComponent(stored)}/rotate-secret`,
      { method: "POST", headers },
    );
    if (rotated.ok) return { ...(await credentials(rotated)), created: false };
  }
  const made = await credentials(
    await fetch(`${apiUrl}/api/oauth/clients`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        kind: "service",
        name: `${NAME} scheduler`,
        resources: [apiUrl],
      }),
    }),
  );
  await setState(SCHEDULER_CLIENT_STATE, made.clientId);
  return { ...made, created: true };
}

function startPicron(
  build: PicronBuild,
  apiUrl: string,
  client: { clientId: string; clientSecret: string },
): void {
  const dir = join(work, "picron");
  const secretFile = join(dir, "client-secret");
  writeFileSync(secretFile, client.clientSecret, { mode: 0o600 });
  const logPath = join(dir, "picron.log");
  const proc = Bun.spawn([build.binary], {
    cwd: dir,
    env: isolatedEnv({
      PORT: String(build.port),
      DB_PATH: join(dir, "picron.db"),
      JWT_SECRET: PICRON_JWT_KEY,
      ADMIN_USER: PICRON_ADMIN.user,
      ADMIN_PASS: PICRON_ADMIN.password,
      PICRON_RESOLVER_ORIGIN: apiUrl,
      PICRON_OAUTH_TOKEN_URL: `${apiUrl}/api/auth/oauth2/token`,
      PICRON_OAUTH_CLIENT_ID: client.clientId,
      PICRON_OAUTH_CLIENT_SECRET_FILE: secretFile,
      PICRON_OAUTH_RESOURCE: apiUrl,
    }),
    stdout: Bun.file(logPath),
    stderr: Bun.file(logPath),
  });
  cleanups.push(() => proc.kill(9));
  log(`picron on 127.0.0.1:${build.port}, log: ${logPath}`);
}

function databaseUrl(): string {
  return `postgresql://postgres:pw@127.0.0.1:${PG_PORT}/${DB_NAME}`;
}

async function main(): Promise<void> {
  const reset = process.argv.includes("--reset");
  const manifest = groupsManifestSchema.parse(
    Bun.YAML.parse(readFileSync(MANIFEST_PATH, "utf8")),
  );

  await startDatabase(reset);
  await startEngines();
  await applyMigrations();

  const db = createDb(databaseUrl(), { max: 4 });
  cleanups.push(() => db.$client.end({ timeout: 5 }));
  const ownerId = await ensureOwner(db);

  if ((await stateValue("estate")) !== STATE_VERSION) {
    const estate = await seedEstate(
      db,
      manifest,
      ownerId,
      {
        databaseEncryptionKey: DEV_DATABASE_KEY,
        deployEnvEncryptionKey: DEV_DEPLOY_ENV_KEY,
      },
      new Date(),
    );
    log(`legacy estate: ${JSON.stringify(estate.counts)}`);
    const backfill = await must(
      [
        "bun",
        "--no-env-file",
        "scripts/platform-backfill.ts",
        "--manifest",
        MANIFEST_PATH,
        "--execute",
      ],
      {
        cwd: API_DIR,
        env: isolatedEnv({
          DATABASE_URL: databaseUrl(),
          DEPLOY_ENV_ENCRYPTION_KEY: DEV_DEPLOY_ENV_KEY,
        }),
      },
    );
    log(`backfill: ${backfill.trim().split("\n").at(-1) ?? ""}`);
    await setState("estate", STATE_VERSION);
  } else {
    log("estate already seeded (--reset to start over)");
  }

  observability = await startObservability({
    name: NAME,
    composeFile: resolve(
      ROOT,
      "infra/compose/docker-compose.observability.yml",
    ),
    rulesDir: resolve(ROOT, "infra/observability/rules"),
    dir: work,
    apiPort: API_PORT,
    exec: (cmd) => exec(cmd),
    must: (cmd) => must(cmd),
    until,
    freePort,
    portInUse,
    onCleanup: (cleanup) => cleanups.push(cleanup),
    log,
  });
  observabilityEnv = observability?.apiEnv ?? {};

  const dockerSocket = await dockerSocketPath();
  const browserUrl = await startDevBrowser();
  const picronBuild = await buildPicron();
  const resolverOrigin = `http://localhost:${API_PORT}`;
  if (picronBuild) {
    const storedClient = await stateValue(SCHEDULER_CLIENT_STATE);
    schedulerEnv = {
      PICRON_URL: `http://127.0.0.1:${picronBuild.port}`,
      PICRON_ADMIN_USER: PICRON_ADMIN.user,
      PICRON_ADMIN_PASSWORD: PICRON_ADMIN.password,
      SCHEDULER_RESOLVER_ORIGIN: resolverOrigin,
      ...(storedClient ? { SCHEDULER_OAUTH_CLIENT_ID: storedClient } : {}),
    };
  }
  const api = await bootApi(
    db,
    dockerSocket,
    browserUrl,
    picronBuild?.port ?? null,
  );
  const { apiUrl } = api;
  if (observability) {
    if (sentinelHandle) {
      observability.setSentinelPort(Number(new URL(sentinelHandle.url).port));
    }
    observability.shipLogs(() => [
      { job: "api", path: join(work, "api.log") },
      { job: "forge-health", path: join(work, "sentinel", "sentinel.log") },
      { job: "picron", path: join(work, "picron", "picron.log") },
    ]);
  }
  const { cookie } = await signIn(apiUrl);
  if (picronBuild) {
    const client = await ensureSchedulerClient(apiUrl, cookie);
    if (client.created) {
      schedulerEnv = {
        ...schedulerEnv,
        SCHEDULER_OAUTH_CLIENT_ID: client.clientId,
      };
      await api.restart();
      log("api restarted with the scheduler client");
    }
    startPicron(picronBuild, apiUrl, client);
  }
  serveSignIn(apiUrl);
  await syncGithubInstallations(apiUrl, cookie);

  await seedRegistry({
    db,
    apiUrl,
    cookie,
    origin: CLOUD_ORIGIN,
    firstRun: (await stateValue("registry")) !== STATE_VERSION,
    log,
  });
  await setState("registry", STATE_VERSION);

  const runtime = await seedRuntime({
    psql,
    must,
    exec,
    prefix: NAME,
    log,
  });
  cleanups.push(async () => {
    for (const name of runtime.containerNames) {
      await exec(["docker", "rm", "-f", name]);
    }
  });
  log(
    `runtime: ${runtime.containers.map((c) => c.site).join(", ")} have containers; open deployments ${runtime.open.map((o) => `${o.site}=${o.status}`).join(", ")}`,
  );

  if (browserUrl) {
    void captureSeededScreenshots(apiUrl, cookie).then(
      (count) => log(`screenshots: ${count} captured`),
      (error) => log(`screenshots failed: ${String(error)}`),
    );
  }

  void backfillSiteIcons(apiUrl, cookie).then(
    (count) => log(`icons: ${count} stored`),
    (error) => log(`icons failed: ${String(error)}`),
  );

  const secretBase32 = base32(Buffer.from(OWNER.totpSecret));
  const picronLine = picronBuild
    ? `\n  picron      http://127.0.0.1:${picronBuild.port}   (admin ${PICRON_ADMIN.user} / ${PICRON_ADMIN.password})`
    : "";
  console.log(`
platform-dev is up
  API         ${apiUrl}/platform/v1   (CORS open to ${CLOUD_ORIGIN})
  Postgres    ${databaseUrl()}${picronLine}
  sentinel    ${sentinelHandle?.url ?? "not started"}   (GET /v1/snapshot, bearer in the API's FORGE_HEALTH_READ_TOKEN)
  terminal    ${terminalUrl ?? "not started (no tmux)"}
  prometheus  ${observability?.prometheusUrl ?? "not started"}
  loki        ${observability?.lokiUrl ?? "not started"}
  alertmanager ${observability?.alertmanagerUrl ?? "not started"}   (API: /api/forge/observability/*)
  console     NEXT_PUBLIC_CLOUD_API_URL=${apiUrl} bun run --cwd apps/cloud dev -- -p ${CLOUD_PORT}

sign in as the superuser
  username    ${OWNER.username}
  password    ${OWNER.password}
  TOTP secret ${secretBase32}   (current code ${totp(OWNER.totpSecret)})

browser: open http://localhost:${SIGN_IN_PORT} — it signs in and lands on ${CLOUD_ORIGIN}

curl
  curl -s -H 'cookie: ${cookie}' ${apiUrl}/platform/v1/resourceGroups

runtime (sites with a running container: ${runtime.containers.map((c) => c.site).join(", ")})
  open deployments ${runtime.open.map((o) => `${o.site}:${o.deploymentId}`).join("  ")}
  build log   /platform/v1/resourceGroups/<group>/providers/Deniz.Web/sites/<site>/deployments/<id>/buildLogs
  runtime log /platform/v1/resourceGroups/<group>/providers/Deniz.Web/sites/<site>/runtimeLogs
  console     POST …/sites/<site>/console/tickets, then the returned wsUrl

Ctrl-C stops the API, sentinel, terminal, picron, the observability stack and the containers; the volume keeps the data.`);

  await new Promise<never>(() => undefined);
}

let exiting = false;
async function shutdown(code: number): Promise<never> {
  if (!exiting) {
    exiting = true;
    for (const cleanup of cleanups.reverse()) {
      await Promise.resolve(cleanup()).catch(() => undefined);
    }
    if (existsSync(work) && process.env.PLATFORM_DEV_KEEP !== "1") {
      rmSync(work, { recursive: true, force: true });
    }
  }
  process.exit(code);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(0));
}

main().then(
  () => shutdown(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    return shutdown(1);
  },
);
