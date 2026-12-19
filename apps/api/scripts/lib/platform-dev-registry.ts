import { type Database, rmOperations, rmResources } from "@repo/cloud-core";
import { recordActivity, writeSiteSettings } from "@repo/cloud-core/platform";
import {
  formatResourceId,
  type PlatformCaller,
  parseSettingValue,
  type ResourceType,
  type SettingValue,
} from "@repo/schemas/platform";
import { and, eq, inArray, sql } from "drizzle-orm";

/**
 * What the backfill cannot produce, seeded through the real API routes where a
 * route exists (vaults, secrets, versions, locks) and through the real
 * cloud-core writer for settings. Operation and failure rows are written
 * below the provider layer on purpose: producing them for real would need the
 * Redis, Mongo and search engines this stack does not run, and the read routes
 * only ever see the rows.
 */

const DAY_MS = 86_400_000;
const CALLER: PlatformCaller = "portal";

interface SecretSeed {
  name: string;
  versions: Array<{
    enabled?: boolean;
    expiresInDays?: number;
    contentType?: string;
  }>;
}

interface VaultSeed {
  group: string;
  vault: string;
  secrets: SecretSeed[];
}

const VAULTS: VaultSeed[] = [
  {
    group: "platform",
    vault: "platform-kv",
    secrets: [
      { name: "github-app-key", versions: [{}, {}] },
      { name: "cloudflare-token", versions: [{ expiresInDays: 6 }] },
      { name: "smtp-password", versions: [{}] },
      {
        name: "deploy-agent-token",
        versions: [{ enabled: false }, {}, { expiresInDays: 120 }],
      },
      { name: "resend-api-key", versions: [{ expiresInDays: 18 }] },
    ],
  },
  {
    group: "shortn-prod",
    vault: "shortn-kv",
    secrets: [
      { name: "mongo-url", versions: [{}] },
      {
        name: "stripe-secret",
        versions: [{ enabled: false }, {}, { expiresInDays: 200 }],
      },
      { name: "jwt-signing-key", versions: [{ expiresInDays: 2 }] },
      { name: "sentry-dsn", versions: [{ contentType: "text/uri-list" }] },
    ],
  },
  {
    group: "shortn-staging",
    vault: "shortn-staging-kv",
    secrets: [
      { name: "mongo-url", versions: [{}] },
      { name: "stripe-secret", versions: [{ enabled: false }] },
    ],
  },
  {
    group: "macros",
    vault: "macros-kv",
    secrets: [
      { name: "database-url", versions: [{}] },
      { name: "openai-key", versions: [{ expiresInDays: -3 }] },
      { name: "apple-shared-secret", versions: [{}, {}] },
    ],
  },
  {
    group: "nutrition",
    vault: "nutrition-kv",
    secrets: [{ name: "usda-api-key", versions: [{ expiresInDays: 9 }] }],
  },
];

const SETTINGS: Record<string, Record<string, string>> = {
  macros: {
    NODE_ENV: "production",
    DATABASE_URL: "@resource(macros-db).connectionString",
    DB_ADDRESS: "${@resource(macros-db).host}:${@resource(macros-db).port}",
    OPENAI_API_KEY: "@vault(macros-kv/openai-key)",
    APPLE_SHARED_SECRET: "@vault(macros-kv/apple-shared-secret)",
    NUTRITION_URL: "https://nutrition.denizlg24.com",
  },
  "shortn-api": {
    NODE_ENV: "production",
    REDIS_URL: "@resource(shortn-cache).connectionString",
    DURABLE_REDIS_URL: "@resource(shortn-durable).connectionString",
    MONGO_URL: "@vault(shortn-kv/mongo-url)",
    STRIPE_SECRET: "@vault(shortn-kv/stripe-secret)",
    JWT_SIGNING_KEY: "@vault(shortn-kv/jwt-signing-key)",
  },
  "shortn-api-staging": {
    NODE_ENV: "staging",
    REDIS_URL: "@resource(shortn-staging-cache).connectionString",
    MONGO_URL: "@vault(shortn-staging-kv/mongo-url)",
    STRIPE_SECRET: "@vault(shortn-staging-kv/stripe-secret)",
  },
  nutrition: {
    DATABASE_URL: "@resource(deniz-nutrition-api-db).connectionString",
    REDIS_URL: "@resource(nutrition-cache).connectionString",
    USDA_API_KEY: "@vault(nutrition-kv/usda-api-key)",
  },
  stockwatcher: {
    DATABASE_URL: "@resource(stockwatcher-db).connectionString",
    REDIS_URL: "@resource(stockwatcher-cache).connectionString",
    REDIS_KEY_PREFIX: "@resource(stockwatcher-cache).keyPrefix",
  },
  forge: {
    GITHUB_APP_PRIVATE_KEY: "@vault(platform-kv/github-app-key)",
    CLOUDFLARE_API_TOKEN: "@vault(platform-kv/cloudflare-token)",
    DEPLOY_AGENT_TOKEN: "@vault(platform-kv/deploy-agent-token)",
  },
  cloud: {
    NEXT_PUBLIC_CLOUD_API_URL: "https://api.denizlg24.com",
  },
};

/** Groups whose data is production data: nobody deletes these by accident. */
const LOCKED_GROUPS = [
  "platform",
  "shortn-prod",
  "macros",
  "nutrition",
  "stockwatcher",
  "envoy",
  "lets-care-portugal-prod",
  "alojamentoideal-prod",
  "gunes-mail",
  "mg-consulting",
];

const FAILURES: Array<{
  group: string;
  type: ResourceType;
  name: string;
  error: { code: string; message: string };
}> = [
  {
    group: "alojamentoideal-dev",
    type: "Deniz.Data/redisCaches",
    name: "alojamento-ideal-dev-cache",
    error: {
      code: "PROVIDER_FAILED",
      message: "Redis ACL SETUSER failed: connect ECONNREFUSED pi-cloud:6380",
    },
  },
  {
    group: "shortn-staging",
    type: "Deniz.Web/sites",
    name: "shortn-worker-staging",
    error: {
      code: "DEPLOY_AGENT_TIMEOUT",
      message: "The deploy agent did not answer within 150s",
    },
  },
];

const RUNNING = {
  group: "mg-consulting",
  type: "Deniz.Data/mongoDatabases" as const,
  name: "mg-consulting-mongo",
};

export interface RegistrySeedOptions {
  db: Database;
  apiUrl: string;
  cookie: string;
  origin: string;
  firstRun: boolean;
  log: (message: string) => void;
}

function jsonCall(options: RegistrySeedOptions) {
  return async (
    method: string,
    path: string,
    body?: unknown,
    expected: number[] = [200, 201],
  ): Promise<unknown> => {
    const response = await fetch(`${options.apiUrl}/platform/v1${path}`, {
      method,
      headers: {
        cookie: options.cookie,
        origin: options.origin,
        "x-platform-caller": CALLER,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!expected.includes(response.status)) {
      throw new Error(
        `${method} ${path} answered ${response.status}: ${text.slice(0, 400)}`,
      );
    }
    return text === "" ? null : JSON.parse(text);
  };
}

function pseudoSecret(vault: string, name: string, version: number): string {
  return `dev-${vault}-${name}-v${version}-${Bun.hash(`${vault}/${name}/${version}`).toString(36)}`;
}

async function seedVaults(call: ReturnType<typeof jsonCall>): Promise<number> {
  let secrets = 0;
  for (const { group, vault, secrets: list } of VAULTS) {
    const vaultPath = `/resourceGroups/${group}/providers/Deniz.KeyVault/vaults/${vault}`;
    await call("PUT", vaultPath, { tags: { purpose: "settings" } });
    for (const secret of list) {
      for (const [index, version] of secret.versions.entries()) {
        await call("PUT", `${vaultPath}/secrets/${secret.name}`, {
          value: pseudoSecret(vault, secret.name, index + 1),
          contentType: version.contentType ?? null,
          expiresAt:
            version.expiresInDays === undefined
              ? null
              : new Date(
                  Date.now() + version.expiresInDays * DAY_MS,
                ).toISOString(),
          enabled: version.enabled ?? true,
        });
      }
      secrets += 1;
    }
  }
  return secrets;
}

async function seedSettings(
  options: RegistrySeedOptions,
  targetIdBySite: Map<string, string>,
): Promise<number> {
  let written = 0;
  for (const [site, raw] of Object.entries(SETTINGS)) {
    const targetId = targetIdBySite.get(site);
    if (!targetId) continue;
    const values: Record<string, SettingValue> = {};
    for (const [key, value] of Object.entries(raw)) {
      values[key] = parseSettingValue(value);
    }
    await writeSiteSettings(options.db, targetId, values, CALLER);
    written += 1;
  }
  return written;
}

async function seedLocks(call: ReturnType<typeof jsonCall>): Promise<number> {
  for (const group of LOCKED_GROUPS) {
    await call("PUT", `/resourceGroups/${group}/locks/CanNotDelete`, {
      notes: "production data",
    });
  }
  await call(
    "PUT",
    "/resourceGroups/shortn-prod/providers/Deniz.Data/mongoDatabases/shortn-v2-mongo/locks/ReadOnly",
    { notes: "frozen during the Atlas export" },
  );
  return LOCKED_GROUPS.length + 1;
}

async function markFailed(options: RegistrySeedOptions): Promise<void> {
  for (const failure of FAILURES) {
    const [row] = await options.db
      .select({
        id: rmResources.id,
        etag: rmResources.etag,
        parentId: rmResources.parentId,
      })
      .from(rmResources)
      .where(
        and(
          eq(rmResources.type, failure.type),
          eq(rmResources.name, failure.name),
        ),
      )
      .limit(1);
    if (!row) throw new Error(`${failure.name} is not in the registry`);
    const resourceId = formatResourceId({
      group: failure.group,
      type: failure.type,
      names: [failure.name],
    });
    const when = new Date(Date.now() - 2 * DAY_MS);
    await options.db.transaction(async (tx) => {
      await tx
        .update(rmResources)
        .set({
          provisioningState: "Failed",
          provisioningError: failure.error,
          etag: row.etag + 1,
          lastModifiedAt: when,
          lastModifiedBy: CALLER,
        })
        .where(eq(rmResources.id, row.id));
      const [operation] = await tx
        .insert(rmOperations)
        .values({
          target: resourceId,
          groupName: failure.group,
          action: `${failure.type}/put`,
          status: "Failed",
          caller: CALLER,
          error: failure.error,
          startedAt: when,
          endedAt: new Date(when.getTime() + 150_000),
        })
        .returning({ id: rmOperations.id });
      await recordActivity(tx, {
        caller: CALLER,
        action: `${failure.type}/put:failed`,
        resourceId,
        group: failure.group,
        beforeEtag: row.etag,
        afterEtag: row.etag + 1,
        operationId: operation?.id ?? null,
      });
    });
  }
}

/** Settled history so the operations list is not just the failures. */
async function seedOperationHistory(db: Database): Promise<void> {
  const history: Array<{
    group: string;
    type: ResourceType;
    name: string;
    verb: string;
    status: "Succeeded" | "Canceled";
    hoursAgo: number;
  }> = [
    {
      group: "nutrition",
      type: "Deniz.Data/postgresDatabases",
      name: "deniz-nutrition-api-db",
      verb: "patch",
      status: "Succeeded",
      hoursAgo: 30,
    },
    {
      group: "stockwatcher",
      type: "Deniz.Data/redisCaches",
      name: "stockwatcher-cache",
      verb: "put",
      status: "Succeeded",
      hoursAgo: 96,
    },
    {
      group: "envoy",
      type: "Deniz.Storage/buckets",
      name: "envoy-bucket",
      verb: "patch",
      status: "Succeeded",
      hoursAgo: 200,
    },
    {
      group: "helm",
      type: "Deniz.Data/mongoDatabases",
      name: "helm-mongo",
      verb: "delete",
      status: "Canceled",
      hoursAgo: 310,
    },
  ];
  for (const entry of history) {
    const startedAt = new Date(Date.now() - entry.hoursAgo * 3_600_000);
    await db.insert(rmOperations).values({
      target: formatResourceId({
        group: entry.group,
        type: entry.type,
        names: [entry.name],
      }),
      groupName: entry.group,
      action: `${entry.type}/${entry.verb}`,
      status: entry.status,
      caller: CALLER,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 20_000),
    });
  }
}

/**
 * One open operation, re-seeded on every start: the API fails any operation it
 * finds open at boot, so this has to run after the runtime is up.
 */
async function refreshRunningOperation(db: Database): Promise<void> {
  const target = formatResourceId({
    group: RUNNING.group,
    type: RUNNING.type,
    names: [RUNNING.name],
  });
  await db
    .delete(rmOperations)
    .where(
      and(
        eq(rmOperations.target, target),
        inArray(rmOperations.status, ["Running", "Accepted"]),
      ),
    );
  await db
    .update(rmResources)
    .set({ provisioningState: "Updating", provisioningError: null })
    .where(
      and(
        eq(rmResources.type, RUNNING.type),
        eq(rmResources.name, RUNNING.name),
      ),
    );
  await db.insert(rmOperations).values({
    target,
    groupName: RUNNING.group,
    action: `${RUNNING.type}/patch`,
    status: "Running",
    caller: CALLER,
    startedAt: new Date(Date.now() - 3 * 60_000),
  });
}

/**
 * Everything the backfill and the seeds above wrote carries the same few
 * seconds of timestamps, which would flatten every sort the console offers.
 * Spread them over the window below the API, and tag resources like their group.
 */
async function spreadTimestamps(db: Database): Promise<void> {
  await db.execute(sql`
    with ordered as (
      select id,
             row_number() over (order by ts, id) as rn,
             count(*) over () as n
      from rm_activity
    )
    update rm_activity as a
    set ts = now() - interval '28 days'
      + (interval '28 days' - interval '40 minutes')
        * ((o.rn - 1)::float8 / greatest(o.n - 1, 1))
    from ordered as o
    where a.id = o.id
  `);
  await db.execute(sql`
    update rm_resources
    set created_at = now() - interval '45 days',
        last_modified_at = now()
          - interval '1 hour' * (abs(hashtext(id::text)) % 720)
    where etag = 1 and last_modified_by = 'backfill'
  `);
  // The backfill tags groups only; the console filters resources by tag.
  await db.execute(sql`
    update rm_resources as r
    set tags = g.tags
    from rm_resource_groups as g
    where g.id = r.group_id and r.tags = '{}'::jsonb
  `);
  await db.execute(sql`
    update rm_resource_groups
    set created_at = now() - interval '45 days',
        last_modified_at = now()
          - interval '1 hour' * (abs(hashtext(id::text)) % 720)
    where etag = 1 and last_modified_by = 'backfill'
  `);
}

export async function seedRegistry(
  options: RegistrySeedOptions,
): Promise<void> {
  const { db, log } = options;
  if (options.firstRun) {
    const call = jsonCall(options);
    log(`vaults: ${await seedVaults(call)} secrets`);
    const sites = await siteTargetIds(db);
    log(`settings: ${await seedSettings(options, sites)} sites`);
    await markFailed(options);
    await seedOperationHistory(db);
    log(`locks: ${await seedLocks(call)}`);
    await spreadTimestamps(db);
  }
  await refreshRunningOperation(db);
}

async function siteTargetIds(db: Database): Promise<Map<string, string>> {
  const rows = await db
    .select({ name: rmResources.name, backingId: rmResources.backingId })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.type, "Deniz.Web/sites"),
        eq(rmResources.backingType, "deploy_target"),
      ),
    );
  const out = new Map<string, string>();
  for (const row of rows) {
    if (row.backingId !== null) out.set(row.name, row.backingId);
  }
  return out;
}
