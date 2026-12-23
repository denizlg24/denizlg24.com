import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ActivityEntryInput,
  ActivityRecorder,
  authAccount,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  createMeiliClient,
  type Database,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  toSafeUser,
  users,
} from "@repo/cloud-core";
import { authJwks, projects, smbCredentials } from "@repo/cloud-core/db/schema";
import {
  createTieringRepository,
  handleMetadataRequest,
  InMemoryXattrBackend,
  isSupportedProtocolVersion,
  type MetadataResponse,
  NamespaceMetadataService,
  PromotionQueue,
  type ResolvedS3Credential,
  type S3CredentialProvider,
  type SmbHostAccounts,
  type SmbProvisioner,
  type SmbSessionsPayload,
  type StorageConfig,
  type StoragePrincipal,
  StorageService,
  type StorageServiceExtras,
  tokenMatches,
  type XattrBackend,
} from "@repo/cloud-core/storage";
import {
  apiErrorResponseSchema,
  type IssuedSmbCredentialResponse,
  issuedSmbCredentialResponseSchema,
  oauthClientCredentialsSchema,
  type SmbCredential,
  smbCredentialListResponseSchema,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { createSmbAccessSweep, type SmbOptions } from "./smb";

export const API = "https://api.denizlg24.com";
export const STORAGE_ORIGIN = "https://storage.denizlg24.com";
export const SMB_HOST = "drives.example.ts.net";
const ISSUER = `${API}/api/auth`;
const AUTH_SECRET = "smb-routes-better-auth-secret-of-at-least-32-characters";
const METADATA_TOKEN = "smb-tests-metadata-token";
const WITNESS_VALUE = "smb-tests-witness";
const PASSWORD = "smb-tests-password-123";

/**
 * The host end of SMB: Samba's account database, its session table and the
 * kernel's answer about open files. Everything the API asks for lands here.
 */
export class FakeSmbHost implements SmbProvisioner, SmbHostAccounts {
  /** Accounts Samba would let authenticate right now. */
  readonly accounts = new Map<string, { accountId: string; secret: string }>();
  readonly provisionCalls: {
    accountId: string;
    principal: string;
    secret: string;
  }[] = [];
  readonly revokeCalls: string[] = [];
  /** Null is "the host could not be reached". */
  sessions: SmbSessionsPayload | null = { connections: [], open: [] };
  /** Namespace-relative paths a drive client has open for writing. */
  readonly openForWriting = new Set<string>();
  /** Every path the API asked about, in order. */
  readonly openForWriteQuestions: string[] = [];
  /** Set to make the host fail the question instead of answering it. */
  openForWriteFailure: Extract<MetadataResponse, { ok: false }>["code"] | null =
    null;
  /** Run before the host acts; throwing makes the host fail. */
  beforeProvision: (principal: string) => Promise<void> = async () => {};
  beforeRevoke: (principal: string) => Promise<void> = async () => {};

  async provision(input: {
    accountId: string;
    principal: string;
    secret: string;
  }): Promise<void> {
    this.provisionCalls.push(input);
    await this.beforeProvision(input.principal);
    this.accounts.set(input.principal, {
      accountId: input.accountId,
      secret: input.secret,
    });
  }

  async revoke(principal: string): Promise<void> {
    this.revokeCalls.push(principal);
    await this.beforeRevoke(principal);
    this.accounts.delete(principal);
  }

  async principals(): Promise<string[]> {
    return [...this.accounts.keys()];
  }

  /** The path itself, or for a folder anything below it. */
  isOpenForWrite(path: string): boolean {
    return [...this.openForWriting].some(
      (open) => open === path || open.startsWith(`${path}/`),
    );
  }

  reset(): void {
    this.accounts.clear();
    this.provisionCalls.length = 0;
    this.revokeCalls.length = 0;
    this.sessions = { connections: [], open: [] };
    this.openForWriting.clear();
    this.openForWriteQuestions.length = 0;
    this.openForWriteFailure = null;
    this.beforeProvision = async () => {};
    this.beforeRevoke = async () => {};
  }
}

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

class NoS3Credentials implements S3CredentialProvider {
  async resolve(): Promise<ResolvedS3Credential | null> {
    return null;
  }
  markUsed(): void {}
}

const metadataRequestSchema = z.looseObject({
  op: z.string(),
  relativePath: z.string().optional(),
});

/** Accepts every indexing task and reports it done. */
function startSearchStub(): ReturnType<typeof Bun.serve> {
  const enqueuedAt = new Date().toISOString();
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method === "GET" && pathname.startsWith("/tasks/")) {
        return Response.json({
          uid: 1,
          indexUid: "files",
          status: "succeeded",
          type: "documentAdditionOrUpdate",
          enqueuedAt,
          startedAt: enqueuedAt,
          finishedAt: enqueuedAt,
        });
      }
      if (request.method === "GET") return Response.json({ results: [] });
      return Response.json(
        {
          taskUid: 1,
          indexUid: "files",
          status: "enqueued",
          type: "documentAdditionOrUpdate",
          enqueuedAt,
        },
        { status: 202 },
      );
    },
  });
}

function storageConfig(root: string, socketPath: string): StorageConfig {
  const namespaceRoot = join(root, "namespace");
  return {
    namespace: {
      mode: "broker-mounted",
      rootPath: namespaceRoot,
      witnessPath: join(namespaceRoot, ".denizcloud-mount-witness"),
      witnessValue: WITNESS_VALUE,
      metadata: { socketPath, token: METADATA_TOKEN },
    },
    ssdStoragePath: join(root, "ssd"),
    hddStoragePath: join(root, "hdd"),
    tempUploadPath: join(root, "uploads"),
    shareLinkSecret: "smb-tests-share-secret",
    archiveMaxBytes: 1024 * 1024,
    archivePath: join(root, "archives"),
    archiveTtlMs: 60_000,
    thumbnailPath: join(root, "thumbs"),
    s3: {
      rootPath: join(root, "s3"),
      tempPath: join(root, "s3-temp"),
      region: "eu-west-1",
      credentialEncryptionKey: "x".repeat(32),
      credentialCacheTtlMs: 30_000,
    },
    tiering: {
      highWatermarkPercent: 80,
      targetWatermarkPercent: 70,
      minAgeMs: 0,
      minSizeBytes: 0,
      batchCap: 20,
      placementLookahead: 500,
      migrationMode: false,
      restoreActive: false,
    },
  };
}

/** The privileged service, wired as `apps/storage-metadata` wires it. */
function startMetadataHost(
  config: { namespaceRoot: string; socketPath: string },
  xattr: XattrBackend,
  host: FakeSmbHost,
): ReturnType<typeof Bun.serve> {
  const service = new NamespaceMetadataService(config.namespaceRoot, xattr);
  return Bun.serve({
    unix: config.socketPath,
    async fetch(request) {
      if (
        !tokenMatches(METADATA_TOKEN, request.headers.get("x-metadata-token"))
      ) {
        return Response.json(
          { code: "BAD_REQUEST", message: "Bad token", ok: false },
          { status: 403 },
        );
      }
      if (
        !isSupportedProtocolVersion(request.headers.get("x-metadata-version"))
      ) {
        return Response.json(
          { code: "BAD_REQUEST", message: "Bad version", ok: false },
          { status: 400 },
        );
      }
      const body = metadataRequestSchema.parse(await request.json());
      // Answered here so these tests are about what the API does with the
      // answer; the wire itself is covered by cloud-core's metadata-smb tests.
      if (body.op === "open-for-write") {
        const path = (body.relativePath ?? "").replace(/^\/+|\/+$/g, "");
        host.openForWriteQuestions.push(path);
        const answer: MetadataResponse = host.openForWriteFailure
          ? { code: host.openForWriteFailure, message: "No answer", ok: false }
          : { ok: true, openForWrite: host.isOpenForWrite(path) };
        return Response.json(answer, { status: answer.ok ? 200 : 409 });
      }
      const response = await handleMetadataRequest(
        service,
        body,
        undefined,
        undefined,
        {
          provision: (input) => host.provision(input),
          revoke: (principal) => host.revoke(principal),
          principals: () => host.principals(),
          sessions: async () => {
            if (!host.sessions) throw new Error("smbstatus is gone");
            return host.sessions;
          },
          writerOf: () => null,
          openForWrite: async () => false,
        },
      );
      return Response.json(response, { status: response.ok ? 200 : 409 });
    },
  });
}

export interface TestAccount {
  id: string;
  username: string;
  cookie: string;
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

export type SmbHarness = Awaited<ReturnType<typeof createSmbHarness>>;

export async function createSmbHarness(databaseUrl: string) {
  if (!new URL(databaseUrl).pathname.endsWith("_test")) {
    throw new Error("Integration database name must end in _test");
  }
  const db: Database = createDb(databaseUrl, { max: 10 });
  await db.execute(
    sql`TRUNCATE TABLE ${authVerification}, ${authUser}, ${authJwks}, ${projects}, ${users} CASCADE`,
  );

  // Short on purpose: a unix socket path is capped near 100 bytes.
  const root = await realpath(await mkdtemp(join(tmpdir(), "smb-")));
  const namespaceRoot = join(root, "namespace");
  await mkdir(namespaceRoot, { recursive: true });
  await writeFile(
    join(namespaceRoot, ".denizcloud-mount-witness"),
    `${WITNESS_VALUE}\n`,
  );
  const socketPath = join(root, "metadata.sock");
  const config = storageConfig(root, socketPath);
  const xattr = new InMemoryXattrBackend();
  const host = new FakeSmbHost();
  const metadataHost = startMetadataHost(
    { namespaceRoot, socketPath },
    xattr,
    host,
  );
  const search = startSearchStub();
  const serviceWith = (extras?: StorageServiceExtras) =>
    new StorageService(
      db,
      createMeiliClient(`http://127.0.0.1:${search.port}`, "test-key"),
      config,
      new PromotionQueue(
        createTieringRepository(db),
        {
          ssdStoragePath: config.ssdStoragePath,
          hddStoragePath: config.hddStoragePath,
        },
        false,
      ),
      extras,
    );
  const service = serviceWith();
  await service.initialize();

  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [STORAGE_ORIGIN],
    oauth: {
      authAppUrl: "https://auth.denizlg24.com",
      resources: {
        api: API,
        web: "https://denizlg24.com",
        mcp: "https://mcp.denizlg24.com/mcp",
        status: "https://status.denizlg24.com",
        macros: "https://macros.denizlg24.com",
        speech: "https://speech.denizlg24.com",
      },
    },
  });
  const activity: ActivityEntryInput[] = [];
  const recorder = new ActivityRecorder({
    sink: async (rows) => {
      activity.push(...rows);
    },
    flushThreshold: 1_000,
  });
  const readSessions = async () => host.sessions;
  const sweep = createSmbAccessSweep(db, host, readSessions);

  const appWith = (smb: SmbOptions | undefined, storage = service) =>
    createCloudApiApp({
      auth,
      db,
      oauth: { issuer: ISSUER, audience: API },
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [STORAGE_ORIGIN],
      activity: { recorder },
      storage: {
        service: storage,
        s3: {
          rootPath: config.s3.rootPath,
          tempPath: config.s3.tempPath,
          region: config.s3.region,
          credentials: new NoS3Credentials(),
        },
        smb,
      },
    });
  const smbOptions: SmbOptions = {
    host: SMB_HOST,
    provisioner: host,
    sessions: readSessions,
    reconcile: sweep,
  };
  const app = appWith(smbOptions);

  const passwordHash = await Bun.password.hash(PASSWORD, {
    algorithm: "argon2id",
    memoryCost: 65_536,
    timeCost: 3,
  });

  const createAccount = async (
    username: string,
    role: "superuser" | "user" = "user",
  ): Promise<TestAccount> => {
    const id = crypto.randomUUID();
    const now = new Date();
    await db.insert(authUser).values({
      id,
      createdAt: now,
      displayUsername: username,
      email: `${username}@example.com`,
      emailVerified: true,
      name: username,
      realm: "cloud",
      role: role === "superuser" ? "admin" : "user",
      status: "active",
      twoFactorEnabled: false,
      updatedAt: now,
      username,
    });
    await db.insert(authAccount).values({
      id: `credential:${id}`,
      accountId: id,
      createdAt: now,
      issuer: CREDENTIAL_ACCOUNT_ISSUER,
      password: passwordHash,
      providerId: "credential",
      updatedAt: now,
      userId: id,
    });
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash,
      role,
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    const signIn = await auth.api.signInUsername({
      body: { password: PASSWORD, username },
      returnHeaders: true,
    });
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
    return { id, username, cookie: cookieHeader(signIn.headers) };
  };

  const call = (
    method: string,
    path: string,
    account: TestAccount | null,
    body?: unknown,
    through: Pick<typeof app, "request"> = app,
  ): Promise<Response> =>
    Promise.resolve(
      through.request(`${API}${path}`, {
        method,
        headers: {
          Accept: "application/json",
          Origin: STORAGE_ORIGIN,
          ...(account ? { Cookie: account.cookie } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );

  /** A token for the API held by a service client `superuser` created. */
  const machineToken = async (superuser: TestAccount): Promise<string> => {
    const created = await call("POST", "/api/oauth/clients", superuser, {
      kind: "service",
      name: "smb-tests",
      resources: [API],
    });
    if (created.status !== 201) {
      throw new Error(
        `creating the service client answered ${created.status}: ${await created.text()}`,
      );
    }
    const client = z
      .object({ data: oauthClientCredentialsSchema })
      .parse(await created.json()).data;
    const issued = await app.request(`${API}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${client.clientId}:${client.clientSecret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: API,
        scope: "superuser",
      }),
    });
    if (issued.status !== 200) {
      throw new Error(
        `the token request answered ${issued.status}: ${await issued.text()}`,
      );
    }
    return z.object({ access_token: z.string() }).parse(await issued.json())
      .access_token;
  };

  const issue = async (
    account: TestAccount,
    deviceName: string,
    extra: { platform?: string; expiresAt?: string } = {},
  ): Promise<IssuedSmbCredentialResponse> => {
    const response = await call(
      "POST",
      "/api/storage/smb-credentials",
      account,
      {
        deviceName,
        ...extra,
      },
    );
    if (response.status !== 201) {
      throw new Error(
        `issuing "${deviceName}" answered ${response.status}: ${await response.text()}`,
      );
    }
    return issuedSmbCredentialResponseSchema.parse(await response.json()).data;
  };

  const devices = async (
    account: TestAccount,
    query = "",
  ): Promise<SmbCredential[]> => {
    const response = await call(
      "GET",
      `/api/storage/smb-credentials${query}`,
      account,
    );
    if (response.status !== 200) {
      throw new Error(`listing answered ${response.status}`);
    }
    return smbCredentialListResponseSchema.parse(await response.json()).data;
  };

  const credentialRow = async (id: string) => {
    const [row] = await db
      .select()
      .from(smbCredentials)
      .where(eq(smbCredentials.id, id));
    return row;
  };

  const principalOf = async (
    account: TestAccount,
  ): Promise<StoragePrincipal> => {
    const [row] = await db.select().from(users).where(eq(users.id, account.id));
    if (!row) throw new Error(`no user ${account.username}`);
    return { user: toSafeUser(row) };
  };

  return {
    db,
    app,
    appWith,
    smbOptions,
    host,
    service,
    serviceWith,
    sweep,
    activity,
    flushActivity: () => recorder.flush(),
    namespaceRoot,
    uploadsPath: config.tempUploadPath,
    createAccount,
    call,
    machineToken,
    issue,
    devices,
    credentialRow,
    principalOf,
    close: async () => {
      await recorder.stop();
      search.stop(true);
      metadataHost.stop(true);
      // Encrypted under this harness's secret, so no other suite can use them.
      await db.delete(authJwks);
      await db.$client.end({ timeout: 5 });
      await rm(root, { recursive: true, force: true });
    },
  };
}

export async function errorCode(response: Response): Promise<string> {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

export async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await Bun.sleep(20);
  }
  return condition();
}

/** Every file below `path`, relative to it. */
export async function filesBelow(path: string): Promise<string[]> {
  const entries = await readdir(path, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(path.length + 1))
    .sort();
}
