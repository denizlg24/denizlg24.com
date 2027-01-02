import {
  ActivityRecorder,
  cloudEnv,
  createDb,
  createMeiliClient,
  createNamespaceSource,
  createProjectionRepository,
  createProjectPgClientFactory,
  createProvisionerRegistry,
  createTieringRepository,
  DockerClient,
  databaseActivitySink,
  ensureLegacyS3Credential,
  ensureStorageSearchIndex,
  findTaskByType,
  indexingProjectionRepository,
  initializeS3,
  MongoProvisioner,
  NamespaceMetadataClient,
  NamespaceSyncSupervisor,
  PostgresProvisioner,
  PromotionQueue,
  RedisProvisioner,
  renderS3ReadCacheMetrics,
  requiredEnv,
  S3CredentialResolver,
  S3ReadCache,
  StorageService,
  SyncWorker,
  smbPrincipalOwner,
  storageConfigFromEnv,
  syncRedisProjectAclUsers,
  ThumbnailService,
} from "@repo/cloud-core";
import { files, folders, tusUploads, users } from "@repo/cloud-core/db/schema";
import {
  CloudflareCustomHostnameClient,
  CloudflareDnsClient,
  cloudflareDeployConfigFromEnv,
  GithubAppClient,
  type GithubAppConfig,
  githubAppConfigFromEnv,
} from "@repo/cloud-core/deploy";
import {
  createDataProvider,
  createPicronClient,
  createProviderRegistry,
  createSchedulerProvider,
  createSearchProvider,
  createStorageProvider,
  createWebProvider,
  DEFAULT_KMS_DIRECTORY,
  type ExecBinding,
  loadRootKeyRing,
  type ResolveJobDeps,
  type RootKeyRing,
  readSchedulerBaseUrl,
  readSecretValue,
  recoverInterruptedOperations,
  SingleUseTicketStore,
} from "@repo/cloud-core/platform";
import type { DiskKind } from "@repo/schemas/cloud";
import { serviceTarget } from "@repo/utils/service-relay";
import { eq, sql } from "drizzle-orm";
import { MongoClient } from "mongodb";
import { createClient } from "redis";
import { createCloudApiApp } from "./app";
import {
  CLOUD_AUTH_TRUSTED_ORIGINS,
  cloudAuthIssuer,
  createCloudAuth,
  type SecurityEvent,
} from "./auth/better-auth";
import { oauthConfigFromEnv } from "./auth/oauth-config";
import {
  authMailerFromEnv,
  publicAccountsFromEnv,
} from "./auth/public-accounts-config";
import { RedisRateLimitStore } from "./auth/redis-rate-limit";
import { mongoDbAdminRoutes, postgresDbAdminRoutes } from "./db-admin/routes";
import { createGithubBrowser } from "./deploy/github-browse";
import { GithubSurfaces } from "./deploy/github-surfaces";
import { ForgeOps } from "./deploy/ops";
import { DeployAgentProxy } from "./deploy/proxy";
import { deployRoutes } from "./deploy/routes";
import {
  DeploymentScreenshots,
  screenshotClientFromEnv,
} from "./deploy/screenshots";
import { SiteIcons } from "./deploy/site-icons";
import { ForgeHardwareMonitor } from "./forge/hardware";
import { ForgeMonitor } from "./forge/monitor";
import { ForgeNetworkService } from "./forge/network";
import { forgeManagementRoutes } from "./forge/routes";
import { hostJobsHookRoutes, hostJobsRoutes } from "./host-jobs/routes";
import { alertmanagerRoutes } from "./ops/alertmanager";
import { forgeHealthRoutes } from "./ops/forge-health-routes";
import { listForgeHealthSites } from "./ops/forge-health-sites";
import { OpsHealthService } from "./ops/health";
import type { DiskDevice } from "./ops/host";
import {
  databaseClaimStore,
  databasePreferenceStore,
  EmailNotifier,
  MobileNotifier,
  NotificationDispatcher,
  WebhookNotifier,
} from "./ops/notifications";
import { registerMetricsSource } from "./ops/prometheus-metrics";
import { opsRoutes } from "./ops/routes";
import { MetricsSampler } from "./ops/sampler";
import { OpsScheduler } from "./ops/scheduler";
import {
  statusMonitoringRoutes,
  statusProbeSchema,
} from "./ops/status-monitoring";
import {
  DeepSyntheticService,
  filesystemSyntheticProbe,
  searchSyntheticProbe,
} from "./ops/synthetic";
import { ConsoleService } from "./platform/console";
import { resourceManagerRoutes } from "./platform/routes";
import { createAgentExecRunner } from "./platform/scheduler-exec";
import { SchedulerHealthPoller } from "./platform/scheduler-health";
import { projectRoutes } from "./projects/routes";
import {
  createSmbAccessSweep,
  type SmbOptions,
  smbServerHost,
} from "./storage/smb";
import { ThumbnailWarmer } from "./storage/thumbnail-warmer";
import { TerminalGateway } from "./terminal/gateway";
import { TerminalWebSocketProxy } from "./terminal/proxy";
import { vivadoHookRoutes, vivadoRoutes } from "./vivado/routes";

/**
 * Reserved folder for deep-health canaries, matching the name
 * `infra/scripts/posix-namespace-backup.sh` prunes from its namespace
 * inventories. The two must agree: a canary written outside it moves a real
 * directory's mtime, which makes every namespace backup refuse itself.
 */
const SYNTHETIC_FOLDER_NAME = ".dr-synthetic";

/**
 * The Key Vault root key is optional at boot: an API without one serves
 * everything else, and vault routes and platform-mode deploys answer 503. A
 * key that is present but unusable is logged rather than ignored silently.
 */
function loadKms(): RootKeyRing | null {
  try {
    return loadRootKeyRing(
      process.env.PLATFORM_KMS_DIR ?? DEFAULT_KMS_DIRECTORY,
    );
  } catch (error) {
    console.warn(
      "KMS root key not loaded:",
      error instanceof Error ? error.message : "unknown error",
    );
    return null;
  }
}

function authSecret(): string {
  const secret = requiredEnv("BETTER_AUTH_SECRET");
  if (secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
  }
  return secret;
}

function numberEnv(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be a number from ${minimum} to ${maximum}`);
  }
  return value;
}

export async function createRuntimeApp() {
  const cleanupActions: Array<() => Promise<void> | void> = [];
  let closed = false;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    const errors: unknown[] = [];
    for (const action of cleanupActions.reverse()) {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, "Runtime cleanup failed");
    }
  };

  try {
    const databaseUrl = requiredEnv("DATABASE_URL");
    const kms = loadKms();
    const db = createDb(databaseUrl, {
      max: Number(process.env.DB_POOL_MAX ?? 5),
    });
    cleanupActions.push(async () => db.$client.end());
    const redis = createClient({ url: requiredEnv("REDIS_ADMIN_URL") });
    redis.on("error", (error) => {
      console.error("Redis connection error", error);
    });
    await redis.connect();
    cleanupActions.push(async () => {
      await redis.quit();
    });
    const mongoOptions = {
      connectTimeoutMS: 5_000,
      serverSelectionTimeoutMS: 5_000,
    };
    const mongoSync = new MongoClient(cloudEnv("MONGODB_URI"), mongoOptions);
    const mongoAdmin = new MongoClient(
      requiredEnv("MONGODB_ADMIN_URI"),
      mongoOptions,
    );
    cleanupActions.push(
      async () => mongoSync.close(),
      async () => mongoAdmin.close(),
    );
    await Promise.all([mongoSync.connect(), mongoAdmin.connect()]);

    const baseURL = cloudEnv("BETTER_AUTH_URL");
    const sharedAuthSecret = authSecret();
    const oauthConfig = oauthConfigFromEnv(baseURL);
    const publicAccounts = publicAccountsFromEnv();
    // Auth is built before the ops dispatcher exists; events reach it once it does.
    let reportSecurityEvent: ((event: SecurityEvent) => void) | null = null;
    const auth = createCloudAuth({
      onSecurityEvent: (event) => reportSecurityEvent?.(event),
      baseURL,
      cookieDomain: process.env.COOKIE_DOMAIN,
      db,
      // Sign-in links need only Resend; self-service needs Turnstile too.
      mailer: authMailerFromEnv() ?? undefined,
      oauth: oauthConfig,
      passkey: { rpId: process.env.PASSKEY_RP_ID || undefined },
      secret: sharedAuthSecret,
      trustedOrigins: CLOUD_AUTH_TRUSTED_ORIGINS,
    });
    const storageConfig = storageConfigFromEnv();
    const legacyS3AccessKeyId = process.env.S3_ACCESS_KEY_ID || undefined;
    const legacyS3SecretAccessKey =
      process.env.S3_SECRET_ACCESS_KEY || undefined;
    if (
      (legacyS3AccessKeyId === undefined) !==
      (legacyS3SecretAccessKey === undefined)
    ) {
      throw new Error(
        "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be configured together",
      );
    }
    if (legacyS3AccessKeyId && legacyS3SecretAccessKey) {
      await ensureLegacyS3Credential(db, {
        accessKeyId: legacyS3AccessKeyId,
        secretAccessKey: legacyS3SecretAccessKey,
        keyEncryptionSecret: storageConfig.s3.credentialEncryptionKey,
      });
    }
    const meiliMasterKey =
      process.env.MEILI_MASTER_KEY || process.env.MEILISEARCH_ADMIN_KEY;
    if (!meiliMasterKey) {
      throw new Error(
        "MEILI_MASTER_KEY or MEILISEARCH_ADMIN_KEY must be configured",
      );
    }
    const meili = createMeiliClient(
      requiredEnv("MEILISEARCH_URL"),
      meiliMasterKey,
    );
    const tieringRepository = createTieringRepository(db);
    const promotions = new PromotionQueue(
      tieringRepository,
      {
        ssdStoragePath: storageConfig.ssdStoragePath,
        hddStoragePath: storageConfig.hddStoragePath,
      },
      storageConfig.namespace.mode === "legacy-dual-path",
    );
    // The cache is derived data, and a cache that cannot be written is a
    // reason to show glyphs instead of thumbnails — not to refuse every
    // request. It took the API down once: the default path sat inside the
    // namespace mount, which is read-only in the container.
    const thumbnails = await new ThumbnailService({
      cacheRoot: storageConfig.thumbnailPath,
    })
      .initialize()
      .then(
        (service) => service,
        (error: unknown) => {
          console.error(
            `Thumbnails disabled: cache at ${storageConfig.thumbnailPath} is not writable`,
            error,
          );
          return null;
        },
      );
    // Declared before the service so the finalize hook can reach it; started
    // after the service is initialized, since warming reads through it.
    let thumbnailWarmer: ThumbnailWarmer | null = null;
    const storageService = new StorageService(
      db,
      meili,
      storageConfig,
      promotions,
      {
        onFileWritten: (fileId) => thumbnailWarmer?.enqueue(fileId),
        drivesEnabled: Boolean(process.env.SMB_SERVER_HOST?.trim()),
        thumbnails: thumbnails ?? undefined,
      },
    );
    if (thumbnails) {
      thumbnailWarmer = new ThumbnailWarmer(redis, db, storageService);
    }
    const s3CredentialResolver = new S3CredentialResolver(
      db,
      storageConfig.s3.credentialEncryptionKey,
      storageConfig.s3.credentialCacheTtlMs,
    );
    const s3ReadCache = storageConfig.s3.readCache
      ? new S3ReadCache(storageConfig.s3.readCache)
      : undefined;
    const s3Config = {
      rootPath: storageConfig.s3.rootPath,
      tempPath: storageConfig.s3.tempPath,
      region: storageConfig.s3.region,
      credentials: s3CredentialResolver,
      readCache: s3ReadCache,
    };
    await Promise.all([
      storageService.initialize(),
      ensureStorageSearchIndex(meili),
      initializeS3(s3Config),
      s3ReadCache?.initialize(),
    ]);
    if (s3ReadCache) {
      registerMetricsSource(() => renderS3ReadCacheMetrics(s3ReadCache));
    }
    await storageService.ensureProjectRoots();
    thumbnailWarmer?.start();
    cleanupActions.push(async () => thumbnailWarmer?.stop());
    const cleanupTimer = setInterval(
      () => {
        void storageService.cleanupExpiredUploads().catch((error) => {
          console.error("Upload cleanup failed", error);
        });
      },
      60 * 60 * 1_000,
    );
    cleanupTimer.unref();
    cleanupActions.push(() => clearInterval(cleanupTimer));

    const databaseEncryptionSecret =
      process.env.DATABASE_CREDENTIAL_ENCRYPTION_KEY ||
      process.env.TOTP_ENCRYPTION_KEY;
    if (!databaseEncryptionSecret) {
      throw new Error(
        "DATABASE_CREDENTIAL_ENCRYPTION_KEY or TOTP_ENCRYPTION_KEY must be configured",
      );
    }
    const redisCommander = {
      async sendCommand(args: string[]): Promise<unknown> {
        return redis.sendCommand(args);
      },
    };
    const provisioners = createProvisionerRegistry([
      new PostgresProvisioner(databaseUrl),
      new MongoProvisioner(mongoAdmin),
      new RedisProvisioner(redisCommander),
    ]);
    await syncRedisProjectAclUsers(
      db,
      redisCommander,
      databaseEncryptionSecret,
    );
    const pgClientFactory = createProjectPgClientFactory(databaseUrl);
    const syncWorker = new SyncWorker({
      db,
      mongo: mongoSync,
      meili,
      pgClientFactory,
    });
    cleanupActions.push(async () => syncWorker.stop());
    await syncWorker.start();
    const databaseHosts = {
      postgresInternal: process.env.POSTGRES_INTERNAL_HOST ?? "postgres:5432",
      postgresExternal:
        process.env.POSTGRES_EXTERNAL_HOST ?? "postgres.denizlg24.com:5433",
      mongodbInternal: process.env.MONGODB_INTERNAL_HOST ?? "mongodb:27017",
      mongodbExternal:
        process.env.MONGODB_EXTERNAL_HOST ?? "mongodb.denizlg24.com:27018",
      redisInternal: process.env.REDIS_INTERNAL_HOST ?? "redis:6379",
      redisExternal:
        process.env.REDIS_EXTERNAL_HOST ?? "redis.denizlg24.com:6380",
    };
    const maxVectorIndexes = Number(
      process.env.MONGOT_MAX_INDEXES_PER_PROJECT ?? 5,
    );
    if (
      !Number.isInteger(maxVectorIndexes) ||
      maxVectorIndexes < 1 ||
      maxVectorIndexes > 50
    ) {
      throw new Error(
        "MONGOT_MAX_INDEXES_PER_PROJECT must be an integer from 1 to 50",
      );
    }
    const platformOptions = {
      db,
      databaseUrl,
      mongo: mongoAdmin,
    };
    const docker = new DockerClient();
    // Either a filesystem UUID or a `/dev/...` path, per entry. Both spellings
    // are accepted so the image and `.env.pi` can roll separately; a UUID is
    // what survives the kernel renaming disks on the next reboot, so prefer it.
    const devices: DiskDevice[] = [];
    const addDevice = (value: string | undefined, kind: DiskKind) => {
      const normalized = value?.trim();
      if (!normalized) return;
      devices.push(
        normalized.startsWith("/dev/")
          ? { device: normalized, kind }
          : { uuid: normalized, kind },
      );
    };
    addDevice(process.env.SSD_DEVICE, "ssd");
    for (const device of (process.env.HDD_DEVICES ?? "").split(",")) {
      addDevice(device, "hdd");
    }
    addDevice(process.env.MICROSD_DEVICE, "microsd");
    const sampler = new MetricsSampler({
      db,
      docker,
      devices,
      mongo: mongoAdmin,
      redis,
    });
    cleanupActions.push(() => sampler.stop());
    sampler.start();
    // Platform operations run in this process, so any still open belong to a
    // predecessor that died mid-write.
    await recoverInterruptedOperations(db).catch((error) => {
      console.error(
        "[platform] Recovering interrupted operations failed",
        error,
      );
    });
    // The deploy surface is optional: a host with no agent to reach mounts
    // nothing rather than answering every route with a 503 nobody can act on.
    // Built here rather than beside the routes because the health check and the
    // two scheduled passes need the same object.
    let cloudflareDeployConfig: ReturnType<
      typeof cloudflareDeployConfigFromEnv
    > | null = null;
    try {
      cloudflareDeployConfig = cloudflareDeployConfigFromEnv();
    } catch {
      cloudflareDeployConfig = null;
    }
    const deployAgentUrl = process.env.DEPLOY_AGENT_URL?.trim();
    const deployAgentToken = process.env.DEPLOY_AGENT_TOKEN?.trim();
    const deployAgent =
      deployAgentUrl && deployAgentToken
        ? new DeployAgentProxy({
            baseUrl: deployAgentUrl,
            token: deployAgentToken,
          })
        : null;
    // Optional in the same way the agent is: without the App a target still
    // deploys, it just has to be told which commit and cannot clone a private
    // repository or write anything back to a pull request.
    //
    // Resolved before `forge` because `ForgeOps` reports the deployments it
    // retires — the supersedes and the interrupted sweep — and those are
    // exactly the runs nothing else tells GitHub about.
    let githubApp: GithubAppConfig | null = null;
    try {
      githubApp = githubAppConfigFromEnv();
    } catch {
      githubApp = null;
    }
    const github = githubApp
      ? (() => {
          const client = new GithubAppClient({
            config: githubApp,
            cache: {
              get: async (key) => redis.get(key),
              set: async (key, value, ttlSeconds) => {
                await redis.set(key, value, { EX: ttlSeconds });
              },
              delete: async (key) => {
                await redis.del(key);
              },
            },
          });
          return {
            client,
            surfaces: new GithubSurfaces({
              db,
              client,
              // Forge, not the cloud admin: every link these write is to a
              // deployment, and only Forge has a page for one.
              forgeBaseUrl:
                process.env.FORGE_URL ?? "https://forge.denizlg24.com",
            }),
          };
        })()
      : null;

    const forge = deployAgent
      ? new ForgeOps({
          db,
          agent: deployAgent,
          github: github?.surfaces ?? null,
          // Cloudflare is configured separately. Without it a deployment
          // still builds, runs and routes through Caddy — it just has no
          // public name, which is a better failure than refusing to deploy.
          dns: cloudflareDeployConfig
            ? new CloudflareDnsClient({ config: cloudflareDeployConfig })
            : null,
          // Same credentials, separate client: a zone record and a custom
          // hostname are different mechanisms and only one of them is
          // quota-limited, so nothing should be able to reach for the wrong
          // one by accident.
          customHostnames: cloudflareDeployConfig
            ? new CloudflareCustomHostnameClient({
                config: cloudflareDeployConfig,
              })
            : null,
          zoneName: cloudflareDeployConfig?.zoneName ?? "denizlg24.com",
        })
      : null;
    const forgeMonitor = deployAgent
      ? new ForgeMonitor({ db, deployAgent })
      : null;
    if (forgeMonitor) {
      cleanupActions.push(() => forgeMonitor.stop());
      await forgeMonitor.start();
    }
    const forgeHardware = deployAgent
      ? new ForgeHardwareMonitor({ db, deployAgent })
      : null;
    if (forgeHardware) {
      cleanupActions.push(() => forgeHardware.stop());
      await forgeHardware.start();
    }

    const health = new OpsHealthService({
      db,
      mongo: mongoAdmin,
      redis,
      sampler,
      meilisearchUrl: requiredEnv("MEILISEARCH_URL"),
      mongotUrl: process.env.MONGOT_HEALTH_URL ?? "http://mongot:8080",
      tunnelUrl: process.env.TUNNEL_HEALTH_URL || undefined,
      // The agent's own `/healthz` pings Docker and stats the data root, so a
      // 200 from it means it can actually build — not merely that it is up.
      forgeUrl: deployAgentUrl && forge ? `${deployAgentUrl}/healthz` : null,
      forgeToken: deployAgentToken ?? null,
      // Preferred over the agent when set: the sentinel is its own process and
      // answers from a cached sample, so a busy host reads as degraded.
      forgeHealthUrl: process.env.FORGE_HEALTH_URL?.trim() || null,
      forgeHealthToken: process.env.FORGE_HEALTH_READ_TOKEN?.trim() || null,
      diskHeadroomPercent: numberEnv("DISK_MIN_HEADROOM_PERCENT", 10, 1, 99),
    });
    for (const name of [
      "FORGE_HEALTH_API_TOKEN",
      "FORGE_HEALTH_READ_TOKEN",
    ] as const) {
      const value = process.env[name]?.trim();
      if (value && value.length < 32) {
        throw new Error(`${name} must be at least 32 characters`);
      }
    }
    const syntheticToken = process.env.DR_SYNTHETIC_TOKEN || null;
    if (syntheticToken && syntheticToken.length < 32) {
      throw new Error("DR_SYNTHETIC_TOKEN must be at least 32 characters");
    }
    const synthetic = syntheticToken
      ? new DeepSyntheticService({
          postgres: async (canary) => {
            await db.transaction(async (tx) => {
              await tx.execute(
                sql`create temporary table deniz_dr_synthetic (value text not null) on commit drop`,
              );
              await tx.execute(
                sql`insert into deniz_dr_synthetic (value) values (${canary})`,
              );
              const result = await tx.execute(
                sql`select value from deniz_dr_synthetic limit 1`,
              );
              if (result[0]?.value !== canary)
                throw new Error("canary read did not match its write");
            });
          },
          mongodb: async (canary) => {
            const collection = mongoAdmin
              .db("admin")
              .collection<{ _id: string; value: string; expiresAt: Date }>(
                "deniz_dr_synthetic",
              );
            try {
              await collection.insertOne({
                _id: canary,
                value: canary,
                expiresAt: new Date(Date.now() + 60_000),
              });
              const found = await collection.findOne({ _id: canary });
              if (found?.value !== canary)
                throw new Error("canary read did not match its write");
            } finally {
              await collection.deleteOne({ _id: canary });
            }
          },
          redis: async (canary) => {
            const key = `deniz:dr:synthetic:${canary}`;
            try {
              await redis.set(key, canary, { EX: 60 });
              if ((await redis.get(key)) !== canary)
                throw new Error("canary read did not match its write");
            } finally {
              await redis.del(key);
            }
          },
          // Not `ssdStoragePath`: in broker-mounted mode that env var names the
          // read-only `.capacity` bind the container uses for statfs, so a write
          // probe there is EROFS by design. The staging tree is writable in both
          // modes, and in legacy mode it sits inside the SSD storage root
          // anyway. The authoritative namespace is covered by `storageProtocol`,
          // which writes a real file through the broker.
          posix: filesystemSyntheticProbe(storageConfig.tempUploadPath),
          objectStorage: filesystemSyntheticProbe(storageConfig.s3.rootPath),
          search: searchSyntheticProbe(meili),
          storageProtocol: async (canary) => {
            const operator = await db.query.users.findFirst({
              where: eq(users.role, "superuser"),
            });
            if (!operator)
              throw new Error("no superuser exists for storage synthetic");
            const { passwordHash: _passwordHash, ...safeOperator } = operator;
            const principal = { user: safeOperator };
            const roots = await storageService.roots(principal);
            const userRoot = roots.userRoot;
            if (!userRoot)
              throw new Error("superuser storage root is unavailable");
            const filename = `.dr-synthetic-${canary}`;
            const payload = `deniz-dr-${canary}`;
            // The canary goes in a reserved folder, not straight into the
            // user root. `posix-namespace-backup.sh` prunes `.dr-synthetic`
            // from its inventories precisely so these writes cannot perturb
            // them — but only the pruned directory's own mtime is hidden.
            // Writing into the root moved *its* mtime every three minutes,
            // and the namespace archive runs far longer than that, so the
            // before/after comparison never matched and every backup refused
            // itself as inconsistent. Created with the name preserved: the
            // default naming policy would snake-case it out of the prune.
            const syntheticFolderPath = `${userRoot.path.replace(/\/$/, "")}/${SYNTHETIC_FOLDER_NAME}`;
            if (
              !(await db.query.folders.findFirst({
                where: eq(folders.path, syntheticFolderPath),
              }))
            ) {
              await storageService
                .createFolder(
                  principal,
                  { name: SYNTHETIC_FOLDER_NAME, parentId: userRoot.id },
                  "preserve",
                )
                .catch(() => undefined);
            }
            let fileId: string | null = null;
            let uploadId: string | null = null;
            let storedPath: string | null = null;
            try {
              const metadata = [
                `filename ${Buffer.from(filename).toString("base64")}`,
                `targetFolder ${Buffer.from(syntheticFolderPath).toString("base64")}`,
                `filetype ${Buffer.from("text/plain").toString("base64")}`,
              ].join(",");
              const upload = await storageService.createUpload(
                principal,
                new Request("http://synthetic.invalid/api/storage/uploads", {
                  method: "POST",
                  headers: {
                    "Tus-Resumable": "1.0.0",
                    "Upload-Length": String(Buffer.byteLength(payload)),
                    "Upload-Metadata": metadata,
                  },
                }),
              );
              uploadId = upload.id;
              const offset = await storageService.uploadChunk(
                principal,
                upload.id,
                new Request(
                  `http://synthetic.invalid/api/storage/uploads/${upload.id}`,
                  {
                    method: "PATCH",
                    headers: {
                      "Content-Type": "application/offset+octet-stream",
                      "Tus-Resumable": "1.0.0",
                      "Upload-Offset": "0",
                    },
                    body: payload,
                  },
                ),
              );
              if (offset !== Buffer.byteLength(payload)) {
                throw new Error(
                  "TUS upload offset did not reach its declared length",
                );
              }
              // The upload applies the service's own naming policy to the
              // requested filename — `.dr-synthetic-<uuid>` is stored as
              // `.dr_synthetic_<uuid>` — so the row is addressed by the path
              // that was actually written, never by the name asked for here.
              const record = await db.query.tusUploads.findFirst({
                where: eq(tusUploads.id, upload.id),
              });
              if (record?.status !== "completed") {
                throw new Error("TUS upload did not finalize");
              }
              storedPath = record.targetPath;
              const file = await db.query.files.findFirst({
                where: eq(files.path, storedPath),
              });
              if (!file || file.ownerId !== operator.id) {
                throw new Error(
                  "TUS upload did not create the expected file row",
                );
              }
              fileId = file.id;
              const full = await storageService.download(
                principal,
                file.id,
                new Request("http://synthetic.invalid/download"),
              );
              if (full.status !== 200 || (await full.text()) !== payload) {
                throw new Error(
                  "storage download did not reproduce the upload",
                );
              }
              const ranged = await storageService.download(
                principal,
                file.id,
                new Request("http://synthetic.invalid/download", {
                  headers: { Range: "bytes=3-7" },
                }),
              );
              if (
                ranged.status !== 206 ||
                (await ranged.text()) !== payload.slice(3, 8)
              ) {
                throw new Error(
                  "storage range response did not match the upload",
                );
              }
            } finally {
              // A finalized upload the checks above rejected still wrote real
              // bytes into the namespace. Resolving the row from the stored
              // path is what keeps a failing probe from leaving one behind on
              // every monitor hit.
              if (!fileId && storedPath) {
                fileId =
                  (
                    await db.query.files
                      .findFirst({ where: eq(files.path, storedPath) })
                      .catch(() => undefined)
                  )?.id ?? null;
              }
              if (fileId) {
                await storageService
                  .deleteFile(principal, fileId)
                  .catch(() => undefined);
              } else if (uploadId) {
                await storageService
                  .cancelUpload(principal, uploadId)
                  .catch(() => undefined);
              }
            }
          },
        })
      : null;
    const activityRecorder = new ActivityRecorder({
      sink: databaseActivitySink(db),
    });
    activityRecorder.start();
    cleanupActions.push(async () => activityRecorder.stop());
    const notifications = new NotificationDispatcher({
      claims: databaseClaimStore(db),
      preferences: databasePreferenceStore(db),
      notifiers: [
        new WebhookNotifier(
          process.env.METRICS_NOTIFICATION_WEBHOOK_URL || undefined,
        ),
        new EmailNotifier({
          apiKey: process.env.RESEND_API_KEY || undefined,
          from: process.env.OPS_ALERT_EMAIL_FROM || undefined,
          to: process.env.OPS_ALERT_EMAIL_TO || undefined,
        }),
        new MobileNotifier({
          url:
            process.env.MOBILE_NOTIFY_URL ||
            "https://denizlg24.com/api/mobile/notify",
          token: process.env.MOBILE_NOTIFY_TOKEN || undefined,
        }),
      ],
    });
    // The same privileged socket the namespace uses. Only present in broker
    // mode; in legacy mode there is no host agent.
    const metadataClient =
      storageConfig.namespace.mode === "broker-mounted" &&
      storageConfig.namespace.metadata
        ? new NamespaceMetadataClient(storageConfig.namespace.metadata)
        : null;

    reportSecurityEvent = (event) => {
      void notifications
        .dispatch({ ...event, severity: "warn" })
        .catch((error) =>
          console.error("[auth] security notification failed", error),
        );
    };
    let smb: SmbOptions | undefined;
    if (metadataClient) {
      const sessions = () => metadataClient.smbSessions().catch(() => null);
      const revoke = (principal: string) => metadataClient.revokeSmb(principal);
      const host = smbServerHost(process.env);
      smb = {
        host,
        provisioner: {
          provision: (input) => metadataClient.provisionSmb(input),
          revoke,
        },
        reconcile: createSmbAccessSweep(
          db,
          { principals: () => metadataClient.smbPrincipals(), revoke },
          sessions,
          {
            failing: async () => {
              await notifications.dispatch({
                type: "service_down",
                severity: "error",
                subjectKey: "smb-access-sweep",
                title: "SMB revocation is failing",
                message:
                  "The access sweep keeps failing, so disabled accounts and revoked devices may still be able to sign in to the drives.",
              });
            },
            recovered: async () => {
              await notifications.dispatch({
                type: "service_recovered",
                severity: "info",
                subjectKey: "smb-access-sweep",
                title: "SMB revocation recovered",
                message: "The access sweep is succeeding again.",
              });
            },
          },
        ),
        sessions,
      };
      if (host) {
        const sweep = smb.reconcile;
        void sweep();
        const smbTimer = setInterval(() => void sweep(), 30_000);
        smbTimer.unref();
        cleanupActions.push(() => clearInterval(smbTimer));
      }
    }

    const scheduler = new OpsScheduler({
      db,
      notifications,
      adminBaseUrl:
        process.env.CLOUD_ADMIN_URL ?? "https://cloud.denizlg24.com",
      executorContext: {
        db,
        meili,
        docker,
        notifications,
        storageConfig,
        storageService,
        metadataClient,
        forge,
        backupDirectory: process.env.BACKUP_DIR ?? "/backups",
        postgresContainer: process.env.POSTGRES_CONTAINER ?? "postgres",
        mongoContainer: process.env.MONGODB_CONTAINER ?? "mongodb",
        rebootSentinelPath:
          process.env.REBOOT_SENTINEL_PATH ?? "/host-control/reboot-requested",
        activityRetentionDays: numberEnv(
          "ACTIVITY_LOG_RETENTION_DAYS",
          30,
          1,
          365,
        ),
      },
    });
    cleanupActions.push(async () => scheduler.stop());
    await scheduler.start();

    // The low-latency half of the projection. The scan task remains the
    // authority on completeness; this only shortens the window in which a file
    // is on disk but not yet in PostgreSQL, and every way it can fail
    // ends in the same place — request the scan it cannot replace.
    if (
      metadataClient &&
      storageConfig.namespace.mode === "broker-mounted" &&
      process.env.STORAGE_NAMESPACE_WATCH !== "off"
    ) {
      const indexing = indexingProjectionRepository(
        createProjectionRepository(db),
        db,
        meili,
      );
      // A file the watcher projects was not written by the API, so nothing else
      // will ask for its thumbnail before a person opens the folder.
      const projectionRepository = {
        ...indexing,
        async upsertFile(entry) {
          await indexing.upsertFile(entry);
          thumbnailWarmer?.enqueue(entry.metadata.id);
        },
      } satisfies typeof indexing;
      const namespaceSource = createNamespaceSource(
        metadataClient,
        storageConfig.namespace.rootPath,
        (principal) => smbPrincipalOwner(db, principal),
      );
      const sync = new NamespaceSyncSupervisor({
        client: metadataClient,
        onEvent: (event) => {
          // Applied batches are the steady state and would dominate the log.
          if (event.type === "applied") return;
          console.info(JSON.stringify({ event: "namespace-sync", ...event }));
        },
        repository: projectionRepository,
        requestFullScan: async (reason) => {
          const task = await findTaskByType(db, "namespace_scan");
          if (!task)
            throw new Error(`No namespace_scan task to run (${reason})`);
          await scheduler.runTask(task.id);
        },
        source: namespaceSource,
      });
      sync.start();
      cleanupActions.push(async () => sync.stop());
    }
    const hostJobs = serviceTarget(
      process.env.HOST_JOBS_URL,
      process.env.HOST_JOBS_TOKEN,
    );
    const vivado = serviceTarget(
      process.env.VIVADO_URL,
      process.env.VIVADO_TOKEN,
    );
    const terminal = new TerminalGateway({
      serverUrl: process.env.TERMINAL_SERVER_URL ?? "ws://127.0.0.1:3003",
      ticketSecret: requiredEnv("TERMINAL_TICKET_SECRET"),
    });

    const consoleService = deployAgent
      ? new ConsoleService({ db, agent: deployAgent, publicBaseUrl: baseURL })
      : null;

    const screenshotClient = screenshotClientFromEnv();
    const screenshots = screenshotClient
      ? new DeploymentScreenshots({
          db,
          client: screenshotClient,
          previewShareSecret: sharedAuthSecret,
          log: (message, error) =>
            console.error(`[screenshots] ${message}`, error),
        })
      : null;

    const siteIcons = new SiteIcons({
      db,
      log: (message, error) => console.error(`[site-icons] ${message}`, error),
    });

    const provisionDeps = {
      registry: provisioners,
      encryptionSecret: databaseEncryptionSecret,
      search: meili,
    };

    const deploy =
      forge && deployAgentToken
        ? deployRoutes({
            db,
            forge,
            github,
            githubAppSlug: githubApp?.slug ?? null,
            // No decrypt exists yet, so a linked target pulls nothing.
            envoyEnv: null,
            agentToken: deployAgentToken,
            notifications,
            consoleUrl:
              process.env.CLOUD_ADMIN_URL ?? "https://cloud.denizlg24.com",
            screenshots: screenshots ?? undefined,
            siteIcons,
            envEncryptionKey: requiredEnv("DEPLOY_ENV_ENCRYPTION_KEY"),
            kms,
            databaseEncryptionSecret,
            databaseHosts,
            meilisearchUrl:
              process.env.DEPLOY_MEILISEARCH_URL ??
              requiredEnv("MEILISEARCH_URL"),
            s3Endpoint:
              process.env.DEPLOY_S3_ENDPOINT ?? "https://api.denizlg24.com/v2",
            s3Region: process.env.DEPLOY_S3_REGION ?? "auto",
            s3CredentialEncryptionKey: storageConfig.s3.credentialEncryptionKey,
            storage: storageService,
            provisioners,
            meili,
            runTokens: {
              allowedClientIds: new Set(
                (process.env.AGENT_RUNNER_CLIENT_IDS ?? "")
                  .split(",")
                  .map((id) => id.trim())
                  .filter(Boolean),
              ),
              audit: (entry) => activityRecorder.record(entry),
            },
          })
        : undefined;

    const picronUser = process.env.PICRON_ADMIN_USER;
    const picronPassword = process.env.PICRON_ADMIN_PASSWORD;
    const schedulerOrigin = process.env.SCHEDULER_RESOLVER_ORIGIN;
    const picron =
      picronUser && picronPassword
        ? createPicronClient({
            baseUrl: async () => {
              const url =
                process.env.PICRON_URL || (await readSchedulerBaseUrl(db));
              if (!url) throw new Error("PICRON_URL is not configured");
              return url;
            },
            username: picronUser,
            password: picronPassword,
          })
        : null;
    const schedulerTickets = new SingleUseTicketStore<ExecBinding>();
    const schedulerResolve: ResolveJobDeps | null =
      kms && schedulerOrigin
        ? {
            db,
            readSecret: (vault, secret) =>
              readSecretValue({ db, kms }, vault, secret),
            tickets: schedulerTickets,
            publicBaseUrl: schedulerOrigin,
            siteHost: process.env.SCHEDULER_SITE_HOST || undefined,
          }
        : null;
    if (picron && schedulerOrigin) {
      const schedulerHealth = new SchedulerHealthPoller({
        db,
        picron,
        notifications,
        consoleUrl:
          process.env.CLOUD_ADMIN_URL ?? "https://cloud.denizlg24.com",
      });
      schedulerHealth.start();
      cleanupActions.push(async () => schedulerHealth.stop());
    }

    const app = createCloudApiApp({
      onSecurityEvent: (event) => reportSecurityEvent?.(event),
      auth,
      db,
      oauth: {
        issuer: cloudAuthIssuer(baseURL),
        audience: oauthConfig.resources.api,
        authAppUrl: oauthConfig.authAppUrl,
      },
      isProduction: process.env.NODE_ENV === "production",
      publicAccounts: publicAccounts
        ? {
            ...publicAccounts,
            authAppUrl: oauthConfig.authAppUrl,
            apiUrl: baseURL,
          }
        : undefined,
      rateLimitStore: new RedisRateLimitStore(redis),
      githubActions:
        process.env.GITHUB_OIDC_ENABLED === "true"
          ? {
              tokens: {
                async setIfAbsent(key, value, ttlSeconds) {
                  const stored = await redis.set(
                    `deniz-cloud:github-oidc:${key}`,
                    value,
                    { EX: ttlSeconds, NX: true },
                  );
                  return stored !== null;
                },
                get: (key) => redis.get(`deniz-cloud:github-oidc:${key}`),
              },
            }
          : undefined,
      storage: {
        service: storageService,
        s3: s3Config,
        smb,
      },
      platform: {
        projects: projectRoutes({
          db,
          meili,
          mongo: mongoAdmin,
          syncWorker,
          pgClientFactory,
          provisioners,
          databaseEncryptionSecret,
          databaseHosts,
          s3CredentialEncryptionKey: storageConfig.s3.credentialEncryptionKey,
          s3CredentialResolver,
          storage: storageService,
          mongotHealthUrl:
            process.env.MONGOT_HEALTH_URL ?? "http://mongot:8080",
          mongotMaxIndexesPerProject: maxVectorIndexes,
        }),
        postgres: postgresDbAdminRoutes(platformOptions),
        mongodb: mongoDbAdminRoutes(platformOptions),
      },
      activity: {
        recorder: activityRecorder,
        slowRequestMs: numberEnv(
          "ACTIVITY_SLOW_REQUEST_MS",
          3_000,
          100,
          60_000,
        ),
      },
      alertmanager: alertmanagerRoutes({
        token: process.env.ALERTMANAGER_WEBHOOK_TOKEN || undefined,
        notifications,
      }),
      hostJobs: {
        hooks: hostJobsHookRoutes({
          target: hostJobs,
          consoleBaseUrl:
            process.env.FORGE_URL ?? "https://forge.denizlg24.com",
          notifications,
        }),
        relay: hostJobsRoutes({ target: hostJobs }),
      },
      vivado: {
        hooks: vivadoHookRoutes({
          target: vivado,
          consoleBaseUrl:
            process.env.FORGE_URL ?? "https://forge.denizlg24.com",
          notifications,
        }),
        relay: vivadoRoutes({ target: vivado }),
      },
      ops: opsRoutes({
        db,
        docker,
        health,
        notifications,
        adminBaseUrl:
          process.env.CLOUD_ADMIN_URL ?? "https://cloud.denizlg24.com",
        storageConfig,
        sampler,
        scheduler,
        terminal,
      }),
      statusMonitoring: statusMonitoringRoutes({
        token: process.env.STATUS_COLLECTOR_TOKEN,
        db,
        health,
        synthetic,
        forgeHealth: forgeHealthRoutes({
          token: process.env.FORGE_HEALTH_API_TOKEN?.trim() || undefined,
          synthetic,
          listSites: () => listForgeHealthSites(db),
        }),
        extraProbes: statusProbeSchema
          .array()
          .max(32)
          .parse(JSON.parse(process.env.STATUS_EXTRA_PROBES || "[]")),
      }),
      deepHealth:
        synthetic && syntheticToken
          ? {
              token: syntheticToken,
              check: () => synthetic.check(),
              rebuildSearch: () => storageService.rebuildSearchIndex(),
            }
          : undefined,
      deploy,
      forge:
        forgeMonitor && forgeHardware
          ? forgeManagementRoutes({
              db,
              monitor: forgeMonitor,
              hardware: forgeHardware,
              network: new ForgeNetworkService({ db, deployAgent }),
              previewShareSecret: sharedAuthSecret,
              observability: {
                prometheusUrl: process.env.PROMETHEUS_URL || undefined,
                lokiUrl: process.env.LOKI_URL || undefined,
                alertmanagerUrl: process.env.ALERTMANAGER_URL || undefined,
              },
            })
          : undefined,
      resourceManager: resourceManagerRoutes({
        db,
        kms,
        console: consoleService,
        sites: deploy?.siteOperations ?? null,
        github: createGithubBrowser({
          db,
          github,
          appSlug: githubApp?.slug ?? null,
        }),
        notifications,
        consoleUrl:
          process.env.CLOUD_ADMIN_URL ?? "https://cloud.denizlg24.com",
        screenshots,
        siteIcons,
        scheduler: {
          serviceClientId: process.env.SCHEDULER_OAUTH_CLIENT_ID || null,
          resolve: schedulerResolve,
          exec: deployAgent
            ? {
                db,
                tickets: schedulerTickets,
                runner: createAgentExecRunner({ agent: deployAgent }),
              }
            : null,
          picron,
        },
        providers: createProviderRegistry([
          createDataProvider(provisionDeps),
          ...(picron && schedulerOrigin
            ? [
                createSchedulerProvider({
                  picron,
                  resolverBaseUrl: schedulerOrigin,
                }),
              ]
            : []),
          createStorageProvider(provisionDeps),
          createSearchProvider(provisionDeps),
          // Sites need the deploy agent; a host without one leaves Deniz.Web
          // unregistered, which the write routes answer as PROVIDER_NOT_REGISTERED.
          ...(deploy && forge
            ? [
                createWebProvider({
                  sites: deploy.siteOperations,
                  domainContext: forge.domainContext,
                  republishRoutes: deploy.republishSiteRoutes,
                }),
              ]
            : []),
        ]),
      }),
      previewAccess: forgeMonitor
        ? {
            loginUrl: new URL("/login", oauthConfig.authAppUrl).toString(),
            secret: sharedAuthSecret,
          }
        : undefined,
      opsTools: {
        adminerUrl:
          process.env.ADMINER_URL ??
          (process.env.NODE_ENV === "production"
            ? undefined
            : "http://127.0.0.1:8081"),
        mongoExpressUrl:
          process.env.MONGO_EXPRESS_URL ??
          (process.env.NODE_ENV === "production"
            ? undefined
            : "http://127.0.0.1:8082"),
      },
      trustedOrigins: CLOUD_AUTH_TRUSTED_ORIGINS,
    });
    return Object.assign(app, {
      closeRuntime: cleanup,
      terminalProxy: new TerminalWebSocketProxy(terminal),
      consoleService,
    });
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      console.error("Runtime initialization cleanup failed", cleanupError);
    }
    throw error;
  }
}
