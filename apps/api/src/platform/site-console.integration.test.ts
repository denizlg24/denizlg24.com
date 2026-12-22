import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type Database,
  type PeekableRateLimitStore,
  type RateLimitDecision,
} from "@repo/cloud-core";
import {
  deployments,
  deployTargets,
  projects,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  CONSOLE_SUBPROTOCOL,
  CONSOLE_TICKET_SUBPROTOCOL_PREFIX,
  consoleTicketSchema,
  type ParsedResourceId,
  parseResourceId,
} from "@repo/schemas/platform";
import type { Server } from "bun";
import { eq, sql } from "drizzle-orm";
import WebSocket from "ws";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { DeployAgentProxy } from "../deploy/proxy";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import {
  type TerminalProxySocketData,
  terminalProxyWebsocket,
} from "../terminal/proxy";
import {
  ConsoleService,
  type ConsoleTicketBinding,
  ConsoleTicketStore,
} from "./console";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project and deploy tables are truncated. The deploy
 * agent is a local Bun server standing in for its exec socket and log
 * streams; nothing here talks to Docker.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const TRUSTED_ORIGIN = "https://cloud.denizlg24.com";
const AGENT_TOKEN = "agent-token-".padEnd(48, "z");

function uuid(block: string, n: number): string {
  return `c0de0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

const OWNER = uuid("0000", 1);
const PROJECT = uuid("0006", 1);
const GROUPS = { alpha: uuid("0001", 1), bravo: uuid("0001", 2) };
const TARGET = {
  web: uuid("0007", 1),
  idle: uuid("0007", 2),
  bravo: uuid("0007", 3),
};
const DEP = {
  live: uuid("0005", 1),
  older: uuid("0005", 2),
  failed: uuid("0005", 3),
  bravo: uuid("0005", 4),
};
const CONTAINER = {
  live: "1a".repeat(32),
  older: "2b".repeat(32),
  bravo: "3c".repeat(32),
};
const SITE_ID = {
  web: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web",
  idle: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-idle",
  bravo: "/resourceGroups/bravo/providers/Deniz.Web/sites/bravo-web",
};
const SITE_PROPERTIES = {
  projectSlug: "consoled",
  repository: {
    owner: "denizlg24",
    name: "consoled",
    productionBranch: "main",
  },
  rootDirectory: null,
  framework: null,
  builder: "auto",
  runtime: null,
  runtimeVersion: null,
  healthPath: "/",
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
  autoDeploy: true,
  previewDeploys: true,
  pausedAt: null,
};

function parsed(id: string): ParsedResourceId {
  const result = parseResourceId(id);
  if (result === null) throw new Error(`fixture id ${id} is invalid`);
  return result;
}

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

interface AgentUpgrade {
  url: URL;
  headers: Headers;
}

/** Stands in for the deploy agent: an exec socket that greets and echoes, and SSE log streams. */
class FakeAgent {
  readonly upgrades: AgentUpgrade[] = [];
  readonly logRequests: URL[] = [];
  openSockets = 0;
  streamCancels = 0;
  readonly server: Server<undefined>;

  constructor() {
    this.server = Bun.serve<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: (request, server) => {
        const url = new URL(request.url);
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
          this.upgrades.push({ url, headers: new Headers(request.headers) });
          if (server.upgrade(request, { data: undefined })) return undefined;
          return new Response("upgrade failed", { status: 400 });
        }
        this.logRequests.push(url);
        if (this.endlessMode) return this.endless();
        return new Response(
          `event: line\ndata: ${JSON.stringify({ path: url.pathname })}\n\ndata: agent-log-line\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      websocket: {
        open: (socket) => {
          this.openSockets += 1;
          socket.send(JSON.stringify({ t: "ready", command: ["sh"] }));
        },
        message: (socket, message) => {
          socket.send(message);
        },
        close: () => {
          this.openSockets -= 1;
        },
      },
    });
  }

  endlessMode = false;

  private endless(): Response {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: first\n\n"));
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode("data: tick\n\n"));
          } catch {
            if (timer !== null) clearInterval(timer);
          }
        }, 20);
      },
      cancel: () => {
        this.streamCancels += 1;
        if (timer !== null) clearInterval(timer);
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }
}

describeDb("site console, runtime logs and build logs", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 2,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [TRUSTED_ORIGIN],
  });
  const agent = new FakeAgent();

  let superCookie = "";
  let userCookie = "";

  async function seedUser(
    username: string,
    role: "superuser" | "user",
    id: string = crypto.randomUUID(),
  ): Promise<{ id: string; cookie: string }> {
    const password = `${username}-password-123`;
    const hash = await Bun.password.hash(password, {
      algorithm: "argon2id",
      memoryCost: 65_536,
      timeCost: 3,
    });
    const now = new Date();
    await db.insert(authUser).values({
      id,
      createdAt: now,
      displayUsername: username,
      email: `${username}@example.com`,
      emailVerified: false,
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
      password: hash,
      providerId: "credential",
      updatedAt: now,
      userId: id,
    });
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash: hash,
      role,
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    const signIn = await auth.api.signInUsername({
      body: { password, username },
      returnHeaders: true,
    });
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
    return { id, cookie: cookieHeader(signIn.headers) };
  }

  function agentProxy(): DeployAgentProxy {
    return new DeployAgentProxy({ baseUrl: agent.baseUrl, token: AGENT_TOKEN });
  }

  function consoleService(
    options: {
      publicBaseUrl?: string;
      tickets?: ConsoleTicketStore;
      database?: Database;
    } = {},
  ): ConsoleService {
    return new ConsoleService({
      db: options.database ?? db,
      agent: agentProxy(),
      publicBaseUrl: options.publicBaseUrl ?? API,
      tickets: options.tickets,
      isTrustedOrigin: (origin) => origin === TRUSTED_ORIGIN,
    });
  }

  function appWith(service: ConsoleService | null) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [TRUSTED_ORIGIN],
      resourceManager: resourceManagerRoutes({
        db,
        kms: null,
        console: service,
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "platform-console-preview-share-secret-32-b",
      }),
    });
  }

  /**
   * Activity actions are namespaced by resource type (`Deniz.Web/sites/write`),
   * so the console's verbs are matched on the suffix.
   */
  async function activity(
    verb: "console:open" | "console:close",
  ): Promise<Array<{ resourceId: string | null }>> {
    return await db
      .select({ resourceId: rmActivity.resourceId })
      .from(rmActivity)
      .where(
        sql`${rmActivity.action} = ${verb} or ${rmActivity.action} like ${`%/${verb}`}`,
      );
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = (await seedUser("owner", "superuser", OWNER)).cookie;
    userCookie = (await seedUser("member", "user")).cookie;

    await db.insert(projects).values({
      id: PROJECT,
      name: "Consoled",
      slug: "consoled",
      ownerId: OWNER,
    });
    for (const [id, name] of [
      [TARGET.web, "alpha-web"],
      [TARGET.idle, "alpha-idle"],
      [TARGET.bravo, "bravo-web"],
    ] as const) {
      await db.insert(deployTargets).values({
        id,
        projectId: PROJECT,
        name,
        repoOwner: "denizlg24",
        repoName: "consoled",
      });
    }
    await db.insert(rmResourceGroups).values([
      {
        id: GROUPS.alpha,
        name: "alpha",
        createdBy: "portal",
        lastModifiedBy: "portal",
      },
      {
        id: GROUPS.bravo,
        name: "bravo",
        createdBy: "portal",
        lastModifiedBy: "portal",
      },
    ]);
    const sites = [
      {
        id: uuid("0002", 1),
        groupId: GROUPS.alpha,
        name: "alpha-web",
        target: TARGET.web,
      },
      {
        id: uuid("0002", 2),
        groupId: GROUPS.alpha,
        name: "alpha-idle",
        target: TARGET.idle,
      },
      {
        id: uuid("0002", 3),
        groupId: GROUPS.bravo,
        name: "bravo-web",
        target: TARGET.bravo,
      },
    ];
    for (const row of sites) {
      await db.insert(rmResources).values({
        id: row.id,
        groupId: row.groupId,
        type: "Deniz.Web/sites",
        name: row.name,
        properties: SITE_PROPERTIES,
        tags: {},
        provisioningState: "Succeeded",
        backingType: "deploy_target",
        backingId: row.target,
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: new Date("2026-11-01T00:00:00.000Z"),
        lastModifiedBy: "portal",
      });
    }
    const rows = [
      {
        id: DEP.live,
        target: TARGET.web,
        status: "ready",
        container: CONTAINER.live,
        readyAt: "2026-12-01T02:00:00.000Z",
      },
      {
        id: DEP.older,
        target: TARGET.web,
        status: "ready",
        container: CONTAINER.older,
        readyAt: "2026-12-01T01:00:00.000Z",
      },
      {
        id: DEP.failed,
        target: TARGET.web,
        status: "failed",
        container: null,
        readyAt: null,
      },
      {
        id: DEP.bravo,
        target: TARGET.bravo,
        status: "ready",
        container: CONTAINER.bravo,
        readyAt: "2026-12-01T02:00:00.000Z",
      },
    ] as const;
    for (const row of rows) {
      await db.insert(deployments).values({
        id: row.id,
        targetId: row.target,
        kind: "production",
        status: row.status,
        gitRef: "main",
        gitSha: "b".repeat(40),
        hostname: `${row.id}.forge.example.com`,
        containerId: row.container,
        memoryReservationMb: 256,
        memoryCeilingMb: 512,
        triggeredBy: "git",
        readyAt: row.readyAt === null ? null : new Date(row.readyAt),
      });
    }
  });

  afterAll(async () => {
    agent.stop();
    await db.$client.end({ timeout: 5 });
  });

  describe("ConsoleService.mint", () => {
    test("binds the ticket to the site's live container and deployment", async () => {
      const ticket = await consoleService().mint(
        OWNER,
        parsed(SITE_ID.web),
        {},
      );
      expect(consoleTicketSchema.parse(ticket)).toEqual(ticket);
      expect(ticket.containerId).toBe(CONTAINER.live);
      expect(ticket.deploymentId).toBe(DEP.live);
    });

    test("binds a named deployment's container", async () => {
      const ticket = await consoleService().mint(OWNER, parsed(SITE_ID.web), {
        deploymentId: DEP.older,
      });
      expect(ticket.containerId).toBe(CONTAINER.older);
      expect(ticket.deploymentId).toBe(DEP.older);
    });

    test("expires the ticket 30 seconds after minting", async () => {
      const now = Date.parse("2026-12-06T10:00:00.000Z");
      const service = consoleService({
        tickets: new ConsoleTicketStore({ now: () => now }),
      });
      const ticket = await service.mint(OWNER, parsed(SITE_ID.web), {});
      expect(Date.parse(ticket.expiresAt)).toBe(now + 30_000);
    });

    test("gives a wss URL on the public host for an https base, without the ticket", async () => {
      const ticket = await consoleService({ publicBaseUrl: API }).mint(
        OWNER,
        parsed(SITE_ID.web),
        {},
      );
      const url = new URL(ticket.wsUrl);
      expect(url.protocol).toBe("wss:");
      expect(url.host).toBe("api.denizlg24.com");
      expect(ticket.wsUrl).not.toContain(ticket.ticket);
      expect(ticket.wsUrl).not.toContain(encodeURIComponent(ticket.ticket));
    });

    test("gives a ws URL for an http base", async () => {
      const ticket = await consoleService({
        publicBaseUrl: "http://127.0.0.1:4100",
      }).mint(OWNER, parsed(SITE_ID.web), {});
      const url = new URL(ticket.wsUrl);
      expect(url.protocol).toBe("ws:");
      expect(url.host).toBe("127.0.0.1:4100");
      expect(ticket.wsUrl).not.toContain(ticket.ticket);
    });
  });

  describe("ConsoleService.upgrade", () => {
    const servers: Array<Server<TerminalProxySocketData>> = [];
    const sockets: WebSocket[] = [];

    beforeEach(async () => {
      await db.execute(sql`TRUNCATE TABLE ${rmActivity}`);
    });

    afterEach(async () => {
      for (const socket of sockets.splice(0)) socket.close();
      await waitUntil(
        () => agent.openSockets === 0,
        "upstream sockets to close",
      );
      for (const server of servers.splice(0)) server.stop(true);
    });

    /** Serves `<site id>/console` the way the API does, through the real byte proxy. */
    function serve(service: ConsoleService): string {
      const server = Bun.serve<TerminalProxySocketData>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request, srv) => {
          const path = new URL(request.url).pathname
            .replace(/^\/platform\/v1/, "")
            .replace(/\/console$/, "");
          return await service.upgrade(request, srv, parsed(path));
        },
        websocket: terminalProxyWebsocket,
      });
      servers.push(server);
      return `127.0.0.1:${server.port}`;
    }

    function consolePath(site: string): string {
      return `/platform/v1${site}/console`;
    }

    async function attempt(
      host: string,
      site: string,
      headers: Record<string, string>,
    ): Promise<Response> {
      return await fetch(`http://${host}${consolePath(site)}`, {
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "sec-websocket-version": "13",
          ...headers,
        },
      });
    }

    function protocols(ticket: string): string {
      return `${CONSOLE_SUBPROTOCOL}, ${CONSOLE_TICKET_SUBPROTOCOL_PREFIX}${ticket}`;
    }

    async function connect(
      host: string,
      site: string,
      ticket: string,
    ): Promise<{ socket: WebSocket; messages: string[] }> {
      const socket = new WebSocket(
        `ws://${host}${consolePath(site)}`,
        [CONSOLE_SUBPROTOCOL, `${CONSOLE_TICKET_SUBPROTOCOL_PREFIX}${ticket}`],
        { headers: { origin: TRUSTED_ORIGIN } },
      );
      sockets.push(socket);
      const messages: string[] = [];
      socket.on("message", (data, isBinary) => {
        if (!isBinary) messages.push(data.toString());
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", (error) => reject(error));
      });
      return { socket, messages };
    }

    async function expectRefusal(
      response: Response,
      status: number,
      code?: string,
    ): Promise<void> {
      expect(response.status).toBe(status);
      const body = await response.text();
      if (code !== undefined) expect(body).toContain(code);
    }

    test("refuses 403 without an Origin", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const response = await attempt(host, SITE_ID.web, {
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 403);
      expect(
        agent.upgrades.filter((u) => u.url.pathname.includes(CONTAINER.live)),
      ).toHaveLength(0);
    });

    test("refuses 403 for an untrusted Origin", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const before = agent.upgrades.length;
      const response = await attempt(host, SITE_ID.web, {
        origin: "https://evil.example.com",
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 403);
      expect(agent.upgrades.length).toBe(before);
    });

    test("refuses 401 CONSOLE_TICKET_REQUIRED without any subprotocol", async () => {
      const host = serve(consoleService());
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_REQUIRED");
    });

    test("refuses 401 CONSOLE_TICKET_REQUIRED with only the console subprotocol", async () => {
      const host = serve(consoleService());
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": CONSOLE_SUBPROTOCOL,
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_REQUIRED");
    });

    test("refuses 401 CONSOLE_TICKET_INVALID for a ticket it never issued", async () => {
      const host = serve(consoleService());
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols("forged-ticket-value"),
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_INVALID");
    });

    test("refuses 401 CONSOLE_TICKET_INVALID when a used ticket is replayed", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      await connect(host, SITE_ID.web, ticket);
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_INVALID");
    });

    test("refuses 401 CONSOLE_TICKET_INVALID for an expired ticket", async () => {
      let now = Date.parse("2026-12-06T10:00:00.000Z");
      const service = consoleService({
        tickets: new ConsoleTicketStore({ now: () => now }),
      });
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      now += 30_000;
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_INVALID");
    });

    test("refuses 401 CONSOLE_TICKET_INVALID for a ticket minted for another site", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const before = agent.upgrades.length;
      const response = await attempt(host, SITE_ID.bravo, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 401, "CONSOLE_TICKET_INVALID");
      expect(agent.upgrades.length).toBe(before);
    });

    test("upgrades with the console subprotocol, audits the open and proxies to the agent", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const { socket, messages } = await connect(host, SITE_ID.web, ticket);
      expect(socket.protocol).toBe(CONSOLE_SUBPROTOCOL);
      await waitUntil(
        () => messages.length > 0,
        "agent greeting through the proxy",
      );
      expect(JSON.parse(messages[0] ?? "null")).toEqual({
        t: "ready",
        command: ["sh"],
      });
      expect(await activity("console:open")).toEqual([
        { resourceId: SITE_ID.web },
      ]);
      expect(await activity("console:close")).toEqual([]);
    });

    test("opens the agent socket with the deployment, command and size in the URL and the token only in a header", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {
        command: ["sh", "-c", "tail -f /tmp/x"],
        cols: 132,
        rows: 43,
      });
      const before = agent.upgrades.length;
      await connect(host, SITE_ID.web, ticket);
      await waitUntil(() => agent.upgrades.length > before, "agent upgrade");
      const upstream = agent.upgrades.at(-1);
      if (upstream === undefined) throw new Error("no upstream upgrade");
      expect(upstream.url.pathname).toContain(CONTAINER.live);
      expect(upstream.url.searchParams.get("deployment")).toBe(DEP.live);
      expect(upstream.url.searchParams.getAll("command")).toEqual([
        "sh",
        "-c",
        "tail -f /tmp/x",
      ]);
      expect(upstream.url.searchParams.get("cols")).toBe("132");
      expect(upstream.url.searchParams.get("rows")).toBe("43");
      expect(upstream.url.toString()).not.toContain(AGENT_TOKEN);
      expect(
        [...upstream.headers.values()].some((value) =>
          value.includes(AGENT_TOKEN),
        ),
      ).toBe(true);
    });

    test("audits the close when the browser hangs up", async () => {
      const service = consoleService();
      const host = serve(service);
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const { socket } = await connect(host, SITE_ID.web, ticket);
      socket.close();
      await waitUntil(
        async () => (await activity("console:close")).length === 1,
        "console:close row",
      );
      expect(await activity("console:close")).toEqual([
        { resourceId: SITE_ID.web },
      ]);
    });

    test("refuses 429 to a fifth concurrent session for one user", async () => {
      const service = consoleService();
      const host = serve(service);
      for (let i = 0; i < 4; i++) {
        const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
        await connect(host, SITE_ID.web, ticket);
      }
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 429);
      const other = await service.mint("someone-else", parsed(SITE_ID.web), {});
      await connect(host, SITE_ID.web, other.ticket);
    });

    test("a closed session releases its slot", async () => {
      const service = consoleService();
      const host = serve(service);
      const open: WebSocket[] = [];
      for (let i = 0; i < 4; i++) {
        const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
        open.push((await connect(host, SITE_ID.web, ticket)).socket);
      }
      open[0]?.close();
      await waitUntil(
        async () => (await activity("console:close")).length === 1,
        "console:close row",
      );
      const { ticket } = await service.mint(OWNER, parsed(SITE_ID.web), {});
      const { socket } = await connect(host, SITE_ID.web, ticket);
      expect(socket.protocol).toBe(CONSOLE_SUBPROTOCOL);
    });

    test("refuses 429 to a seventeenth concurrent session across users", async () => {
      const service = consoleService();
      const host = serve(service);
      for (let user = 0; user < 4; user++) {
        for (let i = 0; i < 4; i++) {
          const { ticket } = await service.mint(
            `user-${user}`,
            parsed(SITE_ID.web),
            {},
          );
          await connect(host, SITE_ID.web, ticket);
        }
      }
      const { ticket } = await service.mint(
        "user-fresh",
        parsed(SITE_ID.web),
        {},
      );
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 429);
    }, 15_000);

    test("refuses 503 AUDIT_UNAVAILABLE when the open cannot be audited, and never reaches the agent", async () => {
      const broken = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
        max: 1,
      });
      await broken.$client.end({ timeout: 1 });
      const tickets = new ConsoleTicketStore();
      const service = consoleService({ database: broken, tickets });
      const host = serve(service);
      const binding: ConsoleTicketBinding = {
        userId: OWNER,
        siteId: SITE_ID.web,
        deploymentId: DEP.live,
        containerId: CONTAINER.live,
        command: undefined,
        cols: undefined,
        rows: undefined,
      };
      const { ticket } = tickets.mint(binding);
      const before = agent.upgrades.length;
      const response = await attempt(host, SITE_ID.web, {
        origin: TRUSTED_ORIGIN,
        "sec-websocket-protocol": protocols(ticket),
      });
      await expectRefusal(response, 503, "AUDIT_UNAVAILABLE");
      expect(agent.upgrades.length).toBe(before);
    });
  });

  describe("routes", () => {
    const ticketsPath = `${BASE}${SITE_ID.web}/console/tickets`;
    const runtimePath = `${BASE}${SITE_ID.web}/runtimeLogs`;
    const buildPath = `${BASE}${SITE_ID.web}/deployments/${DEP.failed}/buildLogs`;

    async function call(
      app: ReturnType<typeof appWith>,
      url: string,
      cookie: string | null,
      method: "GET" | "POST" = "GET",
    ): Promise<Response> {
      const headers: Record<string, string> = { origin: TRUSTED_ORIGIN };
      if (cookie !== null) headers.cookie = cookie;
      if (method === "POST") headers["content-type"] = "application/json";
      return await app.request(url, {
        method,
        headers,
        body: method === "POST" ? "{}" : undefined,
      });
    }

    const cases = [
      { name: "POST console/tickets", url: ticketsPath, method: "POST" },
      { name: "GET runtimeLogs", url: runtimePath, method: "GET" },
      { name: "GET buildLogs", url: buildPath, method: "GET" },
    ] as const;

    for (const route of cases) {
      test(`${route.name} answers 401 without a session`, async () => {
        const app = appWith(consoleService());
        const response = await call(app, route.url, null, route.method);
        expect(response.status).toBe(401);
      });

      test(`${route.name} refuses a non-superuser like /api/forge`, async () => {
        const app = appWith(consoleService());
        const response = await call(app, route.url, userCookie, route.method);
        const forge = await app.request(`${API}/api/forge/overview`, {
          headers: { cookie: userCookie },
        });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
        expect(response.status).toBe(forge.status);
      });

      test(`${route.name} answers 503 when no agent is configured`, async () => {
        const app = appWith(null);
        const response = await call(app, route.url, superCookie, route.method);
        expect(response.status).toBe(503);
      });
    }

    test("POST console/tickets mints a ticket for the superuser", async () => {
      const app = appWith(consoleService());
      const response = await call(app, ticketsPath, superCookie, "POST");
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.status).toBeLessThan(300);
      const ticket = consoleTicketSchema.parse(await response.json());
      expect(ticket.containerId).toBe(CONTAINER.live);
      expect(ticket.deploymentId).toBe(DEP.live);
      expect(ticket.wsUrl).not.toContain(ticket.ticket);
    });

    test("POST console/tickets answers 429 at the ninth outstanding ticket", async () => {
      const app = appWith(consoleService());
      for (let i = 0; i < 8; i++)
        expect(
          (await call(app, ticketsPath, superCookie, "POST")).status,
        ).toBeLessThan(300);
      expect((await call(app, ticketsPath, superCookie, "POST")).status).toBe(
        429,
      );
    });

    test("GET runtimeLogs passes the agent's event stream through", async () => {
      const app = appWith(consoleService());
      const before = agent.logRequests.length;
      const response = await call(app, `${runtimePath}?tail=10`, superCookie);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      expect(await response.text()).toContain("data: agent-log-line\n\n");
      expect(agent.logRequests.length).toBe(before + 1);
    });

    test("GET buildLogs passes the agent's event stream through", async () => {
      const app = appWith(consoleService());
      const before = agent.logRequests.length;
      const response = await call(app, buildPath, superCookie);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      expect(await response.text()).toContain("data: agent-log-line\n\n");
      expect(agent.logRequests.length).toBe(before + 1);
      expect(agent.logRequests.at(-1)?.toString()).toContain(DEP.failed);
    });

    test("GET buildLogs answers 404 for another site's deployment", async () => {
      const app = appWith(consoleService());
      const response = await call(
        app,
        `${BASE}${SITE_ID.web}/deployments/${DEP.bravo}/buildLogs`,
        superCookie,
      );
      expect(response.status).toBe(404);
    });

    test("POST console/tickets answers 404 for another site's deployment", async () => {
      const app = appWith(consoleService());
      const response = await app.request(ticketsPath, {
        method: "POST",
        headers: {
          origin: TRUSTED_ORIGIN,
          cookie: superCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ deploymentId: DEP.bravo }),
      });
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("DEPLOYMENT_NOT_FOUND");
    });

    test("GET runtimeLogs answers 404 for another site's deployment", async () => {
      const app = appWith(consoleService());
      const before = agent.logRequests.length;
      const response = await call(
        app,
        `${runtimePath}?deploymentId=${DEP.bravo}`,
        superCookie,
      );
      expect(response.status).toBe(404);
      expect(agent.logRequests.length).toBe(before);
    });

    test("GET runtimeLogs answers 409 for a site with nothing running", async () => {
      const app = appWith(consoleService());
      const response = await call(
        app,
        `${BASE}${SITE_ID.idle}/runtimeLogs`,
        superCookie,
      );
      expect(response.status).toBe(409);
    });

    test("a client that disconnects mid-stream does not take the server down", async () => {
      const failures: unknown[] = [];
      const record = (error: unknown) => failures.push(error);
      process.on("unhandledRejection", record);
      process.on("uncaughtException", record);
      const app = appWith(consoleService());
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch: (request) => app.fetch(request),
      });
      const url = `http://127.0.0.1:${server.port}/platform/v1${SITE_ID.web}/runtimeLogs?tail=0`;
      agent.endlessMode = true;
      try {
        for (let round = 0; round < 3; round++) {
          const controller = new AbortController();
          const response = await fetch(url, {
            headers: { cookie: superCookie, host: "api.denizlg24.com" },
            signal: controller.signal,
          });
          expect(response.status).toBe(200);
          const reader = response.body?.getReader();
          if (reader === undefined) throw new Error("no body");
          const first = await reader.read();
          expect(first.done).toBe(false);
          controller.abort();
          await reader.cancel().catch(() => {});
          await Bun.sleep(200);
        }
        agent.endlessMode = false;
        const after = await fetch(
          `http://127.0.0.1:${server.port}/platform/v1${SITE_ID.web}/runtimeLogs?tail=0`,
          {
            headers: { cookie: superCookie, host: "api.denizlg24.com" },
          },
        );
        expect(after.status).toBe(200);
        expect(await after.text()).toContain("agent-log-line");
        expect(failures).toEqual([]);
      } finally {
        agent.endlessMode = false;
        process.off("unhandledRejection", record);
        process.off("uncaughtException", record);
        server.stop(true);
      }
    }, 15_000);
  });
});
