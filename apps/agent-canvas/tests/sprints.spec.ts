import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type CodingRun,
  type CodingRunStatus,
  type CodingRunSummary,
  type CodingRunTerminalPage,
  codingRunSchema,
  codingRunTerminalPageSchema,
  type RunConfig,
  type SprintDetail,
  type SprintListItem,
  type SprintSlot,
  type SprintSlotStatus,
  sprintDetailSchema,
  sprintListItemSchema,
  type TerminalInputEvent,
  terminalInputEventSchema,
} from "@repo/schemas";
import {
  type DesktopAuthConfig,
  desktopAuthConfigSchema,
} from "@repo/schemas/cloud";

// ── Fixture types ───────────────────────────────────────────────────────────

type StoredSession = DesktopAuthConfig & {
  refreshToken: string;
  accessToken: string;
  accessTokenExpiresAt: number;
};

type LocalAgent = {
  id: string;
  rootId: string;
  settings: { model: string; reasoning: string; permissions: string };
  parentId: string | null;
  sessionId: string;
  provider: "claude" | "codex";
  name: string;
  cwd: string;
  status: string;
  activity: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  contextTokens: number;
  contextWindow: number;
  cost: number | null;
  rateLimits: Record<string, { used_percent: number; window_minutes: number }>;
  transcript: string;
  telemetryError: string | null;
};

type Fixture = {
  session: StoredSession | null;
  authConfig: DesktopAuthConfig;
  sprints: SprintListItem[];
  details: Record<string, SprintDetail>;
  runs: Record<string, CodingRun>;
  terminals: Record<string, CodingRunTerminalPage>;
  localAgents: LocalAgent[];
  oauthPort: number;
};

type HttpCall = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
};

type TestLog = {
  http: HttpCall[];
  opened: string[];
  invokes: string[];
  storeOps: { cmd: string; key: string | null }[];
};

type TauriInvoke = (
  cmd: string,
  args?: unknown,
  options?: { headers?: Record<string, string> },
) => Promise<unknown>;

declare global {
  interface Window {
    isTauri?: boolean;
    __TAURI_INTERNALS__?: {
      invoke: TauriInvoke;
      transformCallback: (callback: (payload: unknown) => void) => number;
      metadata: {
        currentWindow: { label: string };
        currentWebview: { windowLabel: string; label: string };
      };
    };
    __TAURI_EVENT_PLUGIN_INTERNALS__?: {
      unregisterListener: (event: string, id: number) => void;
    };
    __sprintTest?: TestLog;
  }
}

// ── Constants derived from the spec ─────────────────────────────────────────

const API = "https://denizlg24.com/api/admin";
const ACCESS_TOKEN = "agents-test-access-token";
const REPO = "denizlg24/widget";
const BRANCH = "sprint/widget-a1b2";
const AUTH_CONFIG: DesktopAuthConfig = {
  issuer: "https://api.denizlg24.com/api/auth",
  clientId: "agents-native-client",
  resource: "https://denizlg24.com",
};
const OAUTH_PORT = 47123;

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const oid = (n: number) => `6750${n.toString(16).padStart(20, "0")}`;

const RUN_CONFIG: RunConfig = {
  harness: "claude-code",
  model: "claude-opus-5-5",
  effort: "high",
  permissionMode: "bypassPermissions",
  credential: "subscription",
  instructions: "",
  timeoutMinutes: 90,
};

const SPRINT_ID = oid(1);

function session(): StoredSession {
  return {
    ...AUTH_CONFIG,
    refreshToken: "agents-test-refresh-token",
    accessToken: ACCESS_TOKEN,
    accessTokenExpiresAt: NOW + 6 * 60 * 60_000,
  };
}

function sprintItem(
  status: SprintListItem["status"],
  lastRunStatus: CodingRunStatus | undefined,
  slotCount: number,
  id = SPRINT_ID,
): SprintListItem {
  return {
    id,
    title: "Widget endpoint",
    goal: "Ship the widget endpoint",
    repo: REPO,
    baseBranch: "main",
    branch: BRANCH,
    defaults: RUN_CONFIG,
    status,
    timeZone: "UTC",
    branchLocked: true,
    createdAt: ago(240),
    updatedAt: ago(1),
    slotCount,
    lastRunStatus,
  };
}

function slot(
  n: number,
  title: string,
  dependsOn: string[],
  status: SprintSlotStatus,
  lastRunId: string | undefined,
  sprintId = SPRINT_ID,
): SprintSlot {
  return {
    id: oid(100 + n),
    sprintId,
    at: ago(120 - n),
    kind: n === 1 ? "implement" : "custom",
    title,
    task: `Task for ${title}`,
    config: {},
    dependsOn,
    onUpstreamRunning: { waitMinutes: 240 },
    status,
    lastRunId,
    order: n,
    createdAt: ago(200),
    updatedAt: ago(1),
  };
}

function runSummary(
  n: number,
  slotRow: SprintSlot,
  status: CodingRunStatus,
  minutesAgo: number,
  extra: Partial<CodingRunSummary> = {},
): CodingRunSummary {
  const live = status === "queued" || status === "running";
  return {
    id: oid(1000 + n),
    sprintId: slotRow.sprintId,
    slotId: slotRow.id,
    kind: slotRow.kind,
    status,
    repo: REPO,
    branch: BRANCH,
    startedAt: status === "queued" ? undefined : ago(minutesAgo),
    completedAt: live ? undefined : ago(Math.max(0, minutesAgo - 5)),
    createdAt: ago(minutesAgo),
    updatedAt: ago(Math.max(0, minutesAgo - 5)),
    ...extra,
  };
}

function fullRun(
  summary: CodingRunSummary,
  extra: Partial<CodingRun> = {},
): CodingRun {
  return {
    ...summary,
    config: RUN_CONFIG,
    cancelRequested: false,
    messages: [],
    ...extra,
  };
}

function localAgent(): LocalAgent {
  return {
    id: "local-root",
    rootId: "local-root",
    settings: { model: "opus", reasoning: "high", permissions: "bypass" },
    parentId: null,
    sessionId: "session",
    provider: "claude",
    name: "Local Claude",
    cwd: "/tmp/local-project",
    status: "working",
    activity: "Running tests",
    inputTokens: 1200,
    outputTokens: 300,
    cachedTokens: 600,
    contextTokens: 1400,
    contextWindow: 200000,
    cost: null,
    rateLimits: { primary: { used_percent: 12, window_minutes: 300 } },
    transcript: "",
    telemetryError: null,
  };
}

function fixture(parts: Partial<Fixture>): Fixture {
  const value: Fixture = {
    session: null,
    authConfig: AUTH_CONFIG,
    sprints: [],
    details: {},
    runs: {},
    terminals: {},
    localAgents: [],
    oauthPort: OAUTH_PORT,
    ...parts,
  };
  desktopAuthConfigSchema.parse(value.authConfig);
  for (const item of value.sprints) sprintListItemSchema.parse(item);
  for (const detail of Object.values(value.details))
    sprintDetailSchema.parse(detail);
  for (const run of Object.values(value.runs)) codingRunSchema.parse(run);
  for (const page of Object.values(value.terminals))
    codingRunTerminalPageSchema.parse(page);
  return value;
}

/** One sprint whose every slot has exactly one run; nothing depends on anything. */
function sprintOf(
  rows: {
    title: string;
    status: CodingRunStatus;
    failure?: CodingRunSummary["failure"];
    terminal?: boolean;
    result?: CodingRun["result"];
  }[],
): Pick<Fixture, "sprints" | "details" | "runs"> & {
  slots: SprintSlot[];
  runs: Record<string, CodingRun>;
  summaries: CodingRunSummary[];
} {
  const slots: SprintSlot[] = [];
  const summaries: CodingRunSummary[] = [];
  const runs: Record<string, CodingRun> = {};
  rows.forEach((row, i) => {
    const runId = oid(1000 + i + 1);
    const slotStatus: SprintSlotStatus = row.status;
    const slotRow = slot(i + 1, row.title, [], slotStatus, runId);
    const summary = runSummary(
      i + 1,
      slotRow,
      row.status,
      30 - i,
      row.failure ? { failure: row.failure } : {},
    );
    slots.push(slotRow);
    summaries.push(summary);
    runs[summary.id] = fullRun(summary, {
      ...(row.terminal === undefined ? {} : { terminal: row.terminal }),
      ...(row.result ? { result: row.result } : {}),
    });
  });
  return {
    sprints: [sprintItem("active", "running", slots.length)],
    details: {
      [SPRINT_ID]: {
        sprint: sprintItem("active", "running", slots.length),
        slots,
        runs: summaries,
      },
    },
    runs,
    slots,
    summaries,
  };
}

// ── The IPC boundary ───────────────────────────────────────────────────────

async function setup(page: Page, data: Fixture) {
  await page.addInitScript((f: Fixture) => {
    const log: TestLog = { http: [], opened: [], invokes: [], storeOps: [] };
    window.__sprintTest = log;
    window.isTauri = true;

    const store = new Map<string, unknown>();
    if (f.session) store.set("session", f.session);

    const field = (args: unknown, key: string): unknown => {
      if (typeof args !== "object" || args === null) return undefined;
      const value: unknown = Reflect.get(args, key);
      return value;
    };
    const text = (args: unknown, key: string): string | null => {
      const value = field(args, key);
      return typeof value === "string" ? value : null;
    };

    type Pending = {
      status: number;
      body: string;
      delayMs: number;
      url: string;
    };
    const requests = new Map<number, Pending>();
    const bodies = new Map<number, Uint8Array | null>();
    let nextRid = 1;

    const json = (status: number, value: unknown, delayMs = 0) => ({
      status,
      body: JSON.stringify(value),
      delayMs,
    });

    const route = (
      method: string,
      href: string,
      body: string,
    ): { status: number; body: string; delayMs: number } => {
      const url = new URL(href);
      const path = url.pathname;
      if (url.origin === "https://denizlg24.com") {
        if (path === "/api/public/desktop-auth" && method === "GET")
          return json(200, f.authConfig);
        if (path === "/api/admin/sprints" && method === "GET")
          return json(200, { sprints: f.sprints });
        let m = path.match(
          /^\/api\/admin\/sprints\/runs\/([^/]+)\/terminal\/input$/,
        );
        if (m && method === "POST") return json(200, { ok: true });
        m = path.match(/^\/api\/admin\/sprints\/runs\/([^/]+)\/terminal$/);
        if (m && method === "GET") {
          const page = f.terminals[m[1]];
          if (!page) return json(404, { error: "No terminal" });
          const after = Number(url.searchParams.get("after") ?? "0");
          if (after < page.cursor)
            return json(200, {
              cursor: page.cursor,
              truncated: false,
              data: page.data.slice(after),
              live: page.live,
            });
          return json(
            200,
            {
              cursor: page.cursor,
              truncated: false,
              data: "",
              live: page.live,
            },
            url.searchParams.get("wait") === "1" ? 600 : 0,
          );
        }
        m = path.match(/^\/api\/admin\/sprints\/runs\/([^/]+)\/cancel$/);
        if (m && method === "POST") {
          const run = f.runs[m[1]];
          if (!run) return json(404, { error: "Run not found" });
          const cancelled = {
            ...run,
            status: "cancelled",
            cancelRequested: true,
          };
          return json(200, { run: cancelled });
        }
        m = path.match(/^\/api\/admin\/sprints\/runs\/([^/]+)$/);
        if (m && method === "GET") {
          const run = f.runs[m[1]];
          return run
            ? json(200, { run })
            : json(404, { error: "Run not found" });
        }
        m = path.match(
          /^\/api\/admin\/sprints\/([^/]+)\/slots\/([^/]+)\/retry$/,
        );
        if (m && method === "POST") {
          const slotRow = f.details[m[1]]?.slots.find((s) => s.id === m?.[2]);
          return slotRow
            ? json(200, { slot: { ...slotRow, status: "queued" } })
            : json(404, { error: "Slot not found" });
        }
        m = path.match(/^\/api\/admin\/sprints\/([^/]+)$/);
        if (m && method === "GET") {
          const detail = f.details[m[1]];
          return detail
            ? json(200, detail)
            : json(404, { error: "Sprint not found" });
        }
      }
      if (url.origin === "https://api.denizlg24.com") {
        if (path.includes("/.well-known/"))
          return json(200, {
            issuer: f.authConfig.issuer,
            authorization_endpoint: `${f.authConfig.issuer}/oauth2/authorize`,
            token_endpoint: `${f.authConfig.issuer}/oauth2/token`,
            revocation_endpoint: `${f.authConfig.issuer}/oauth2/revoke`,
            jwks_uri: `${f.authConfig.issuer}/jwks`,
            code_challenge_methods_supported: ["S256"],
          });
        if (path.endsWith("/token") && method === "POST")
          return json(200, {
            access_token: "agents-refreshed-access-token",
            refresh_token: "agents-refreshed-refresh-token",
            token_type: "Bearer",
            expires_in: 900,
          });
        if (path.endsWith("/revoke")) return json(200, {});
      }
      void body;
      return json(404, { error: "Not found" });
    };

    let nextCallback = 1;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { windowLabel: "main", label: "main" },
      },
      transformCallback: () => nextCallback++,
      invoke: async (cmd, args, options) => {
        log.invokes.push(cmd);
        // Tauri-side HTTP: plugin-http's fetch / fetch_send / fetch_read_body.
        if (cmd === "plugin:http|fetch") {
          const header = options?.headers?.["client-config"];
          if (!header) throw Error("client-config header missing");
          const config: unknown = JSON.parse(decodeURIComponent(header));
          const method = text(config, "method") ?? "GET";
          const url = text(config, "url") ?? "";
          const headerList = field(config, "headers");
          const headers: Record<string, string> = {};
          if (Array.isArray(headerList))
            for (const pair of headerList)
              if (
                Array.isArray(pair) &&
                typeof pair[0] === "string" &&
                typeof pair[1] === "string"
              )
                headers[pair[0].toLowerCase()] = pair[1];
          const body =
            args instanceof Uint8Array
              ? new TextDecoder().decode(args)
              : args instanceof ArrayBuffer
                ? new TextDecoder().decode(new Uint8Array(args))
                : "";
          log.http.push({ method, url, headers, body });
          const rid = nextRid++;
          requests.set(rid, { ...route(method, url, body), url });
          return rid;
        }
        if (cmd === "plugin:http|fetch_send") {
          const rid = field(args, "rid");
          const pending = typeof rid === "number" ? requests.get(rid) : null;
          if (!pending) throw Error("unknown request");
          if (pending.delayMs)
            await new Promise((r) => setTimeout(r, pending.delayMs));
          const responseRid = nextRid++;
          bodies.set(responseRid, new TextEncoder().encode(pending.body));
          return {
            status: pending.status,
            statusText: pending.status === 200 ? "OK" : "Error",
            url: pending.url,
            headers: [["content-type", "application/json"]],
            rid: responseRid,
          };
        }
        if (cmd === "plugin:http|fetch_read_body") {
          const rid = field(args, "rid");
          if (typeof rid !== "number") throw Error("unknown body");
          const chunk = bodies.get(rid);
          if (chunk?.length) {
            bodies.set(rid, null);
            const out = new Uint8Array(chunk.length + 1);
            out.set(chunk, 0);
            out[chunk.length] = 0;
            return out.buffer;
          }
          return new Uint8Array([1]).buffer;
        }
        if (
          cmd === "plugin:http|fetch_cancel" ||
          cmd === "plugin:http|fetch_cancel_body"
        )
          return;
        // plugin-store
        if (cmd === "plugin:store|load") {
          log.storeOps.push({ cmd, key: text(args, "path") });
          return 7;
        }
        if (cmd === "plugin:store|get_store") return 7;
        if (cmd.startsWith("plugin:store|")) {
          const key = text(args, "key");
          log.storeOps.push({ cmd, key });
          if (cmd === "plugin:store|get")
            return key !== null && store.has(key)
              ? [store.get(key), true]
              : [null, false];
          if (cmd === "plugin:store|has") return key !== null && store.has(key);
          if (cmd === "plugin:store|set") {
            if (key !== null) store.set(key, field(args, "value"));
            return;
          }
          if (cmd === "plugin:store|delete") {
            return key !== null && store.delete(key);
          }
          if (cmd === "plugin:store|clear" || cmd === "plugin:store|reset") {
            store.clear();
            return;
          }
          if (cmd === "plugin:store|keys") return [...store.keys()];
          if (cmd === "plugin:store|values") return [...store.values()];
          if (cmd === "plugin:store|entries") return [...store.entries()];
          if (cmd === "plugin:store|length") return store.size;
          return;
        }
        if (cmd === "plugin:opener|open_url") {
          const url = text(args, "url");
          if (url) log.opened.push(url);
          return;
        }
        if (cmd === "oauth_listen") return f.oauthPort;
        if (cmd === "plugin:event|listen") return nextCallback++;
        // The local-agent surface, as canvas.spec.ts mocks it.
        if (cmd === "plugin:app|version") return "0.4.0";
        if (cmd === "plugin:updater|check") return null;
        if (cmd === "providers") return { codex: true, claude: true };
        if (cmd === "snapshot") return f.localAgents;
        if (cmd === "available_models") return [];
        if (cmd === "read_terminal") {
          const page = new Uint8Array(9);
          new DataView(page.buffer).setBigUint64(0, 0n, true);
          return page.buffer;
        }
        return;
      },
    };
  }, data);
  await page.goto("/");
}

// ── Helpers ────────────────────────────────────────────────────────────────

const log = (page: Page) =>
  page.evaluate((): TestLog => {
    const value = window.__sprintTest;
    if (!value) throw Error("test log missing");
    return value;
  });

const sprintCalls = async (page: Page) =>
  (await log(page)).http.filter((c) => c.url.startsWith(`${API}/sprints`));

const pathOf = (url: string) => new URL(url).pathname;

const card = (page: Page, title: string): Locator =>
  page.locator(".agent-card").filter({ hasText: title });

const sprintCards = (page: Page): Locator =>
  page
    .locator(".agent-card")
    .filter({ has: page.getByText("sprint", { exact: true }) });

const windowOf = (page: Page, title: string): Locator =>
  page.getByRole("region", { name: `${title} window`, exact: true });

/** The window's terminal once it has settled on a single xterm instance. */
async function terminalRows(win: Locator): Promise<Locator> {
  const rows = win.locator(".xterm-rows");
  await expect(rows).toHaveCount(1);
  return rows;
}

async function open(page: Page, title: string) {
  await page
    .getByRole("button", { name: `Expand ${title}`, exact: true })
    .dispatchEvent("click");
}

const inputEvents = async (page: Page, runId: string) =>
  (await sprintCalls(page))
    .filter(
      (c) =>
        c.method === "POST" &&
        pathOf(c.url) === `/api/admin/sprints/runs/${runId}/terminal/input`,
    )
    .map(
      (c): TerminalInputEvent =>
        terminalInputEventSchema.parse(JSON.parse(c.body)),
    );

const typedText = async (page: Page, runId: string) =>
  (await inputEvents(page, runId))
    .flatMap((e) => (e.kind === "input" ? [e.data] : []))
    .join("");

const terminalReads = async (page: Page, runId: string) =>
  (await sprintCalls(page)).filter(
    (c) =>
      c.method === "GET" &&
      pathOf(c.url) === `/api/admin/sprints/runs/${runId}/terminal`,
  );

// ── 1. Signed out ──────────────────────────────────────────────────────────

test("signed out, the toolbar offers sign-in and no sprint is fetched", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sprint = sprintOf([{ title: "Build feature", status: "running" }]);
  await setup(
    page,
    fixture({ ...sprint, session: null, localAgents: [localAgent()] }),
  );
  await expect(
    page.getByRole("button", { name: "Sign in to sprints" }),
  ).toBeVisible();
  await expect(card(page, "Local Claude")).toBeVisible();
  await page.waitForTimeout(2000);
  expect(await sprintCalls(page)).toEqual([]);
  await expect(sprintCards(page)).toHaveCount(0);
  await expect(card(page, "Build feature")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("sign-in opens the issuer's authorize page with PKCE and a loopback redirect", async ({
  page,
}) => {
  await setup(page, fixture({ session: null }));
  await page.getByRole("button", { name: "Sign in to sprints" }).click();
  await expect.poll(async () => (await log(page)).opened.length).toBe(1);
  const state = await log(page);
  expect(
    state.http.some(
      (c) =>
        c.method === "GET" &&
        c.url === "https://denizlg24.com/api/public/desktop-auth",
    ),
  ).toBe(true);
  expect(state.invokes).toContain("oauth_listen");
  const authorize = new URL(state.opened[0]);
  expect(authorize.origin).toBe(new URL(AUTH_CONFIG.issuer).origin);
  expect(authorize.searchParams.get("response_type")).toBe("code");
  expect(authorize.searchParams.get("client_id")).toBe(AUTH_CONFIG.clientId);
  expect(authorize.searchParams.get("redirect_uri")).toBe(
    `http://127.0.0.1:${OAUTH_PORT}/callback`,
  );
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  // base64url(SHA-256) is 43 characters, no padding.
  expect(authorize.searchParams.get("code_challenge")).toMatch(
    /^[A-Za-z0-9_-]{43}$/,
  );
});

// ── 2. Signed in: list, detail, cards ─────────────────────────────────────

const STATUS_ROWS: {
  title: string;
  status: CodingRunStatus;
  label: string;
}[] = [
  { title: "Queue slot", status: "queued", label: "Starting" },
  { title: "Build feature", status: "running", label: "Working" },
  { title: "Write docs", status: "succeeded", label: "Complete" },
  { title: "Review changes", status: "failed", label: "Exited with error" },
  { title: "Cancelled slot", status: "cancelled", label: "Stopped" },
];

function statusSprint() {
  return sprintOf(
    STATUS_ROWS.map((row) =>
      row.status === "failed"
        ? {
            ...row,
            failure: {
              code: "harness-error",
              message: "Typecheck failed in src/widget.ts",
            },
          }
        : row,
    ),
  );
}

test("signed in, the app reads the sprint list and the active sprint's detail with the bearer token", async ({
  page,
}) => {
  await setup(page, fixture({ ...statusSprint(), session: session() }));
  await expect
    .poll(async () => (await sprintCalls(page)).map((c) => pathOf(c.url)))
    .toEqual(
      expect.arrayContaining([
        "/api/admin/sprints",
        `/api/admin/sprints/${SPRINT_ID}`,
      ]),
    );
  const calls = await sprintCalls(page);
  const list = calls.find((c) => pathOf(c.url) === "/api/admin/sprints");
  const detail = calls.find(
    (c) => pathOf(c.url) === `/api/admin/sprints/${SPRINT_ID}`,
  );
  expect(list?.method).toBe("GET");
  expect(list?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
  expect(detail?.method).toBe("GET");
  expect(detail?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
});

test("each run becomes a sprint card titled by its slot, beside local agents", async ({
  page,
}) => {
  await setup(
    page,
    fixture({
      ...statusSprint(),
      session: session(),
      localAgents: [localAgent()],
    }),
  );
  await expect(sprintCards(page)).toHaveCount(STATUS_ROWS.length);
  for (const row of STATUS_ROWS) {
    const c = card(page, row.title);
    await expect(c).toHaveCount(1);
    await expect(c.getByText("sprint", { exact: true })).toBeVisible();
  }
  await expect(card(page, "Local Claude")).toBeVisible();
  await expect(
    card(page, "Local Claude").getByText("sprint", { exact: true }),
  ).toHaveCount(0);
});

for (const row of STATUS_ROWS) {
  test(`a ${row.status} run's card reads "${row.label}"`, async ({ page }) => {
    await setup(page, fixture({ ...statusSprint(), session: session() }));
    await expect(card(page, row.title)).toContainText(row.label);
  });
}

test("a failed run's card shows its failure message", async ({ page }) => {
  await setup(page, fixture({ ...statusSprint(), session: session() }));
  await expect(card(page, "Review changes")).toContainText(
    "Typecheck failed in src/widget.ts",
  );
});

test("the threads sidebar groups sprint cards under owner/repo", async ({
  page,
}) => {
  await setup(
    page,
    fixture({
      ...statusSprint(),
      session: session(),
      localAgents: [localAgent()],
    }),
  );
  const threads = page.getByRole("navigation", { name: "Threads" });
  const repoGroup = threads.getByRole("button", {
    name: new RegExp(`^${REPO}\\b`),
  });
  await expect(repoGroup).toBeVisible();
  await expect(
    threads.getByRole("button", { name: /^local-project\b/ }),
  ).toBeVisible();
  const repoThreads = repoGroup
    .locator("xpath=..")
    .getByRole("button", { name: /^Thread / });
  await expect(repoThreads).toHaveCount(STATUS_ROWS.length);
  const names = await repoThreads.evaluateAll((buttons) =>
    buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent ?? ""),
  );
  for (const row of STATUS_ROWS)
    expect(names.some((name) => name.includes(row.title))).toBe(true);
  expect(names.some((name) => name.includes("Local Claude"))).toBe(false);
});

// ── 3. Tree ───────────────────────────────────────────────────────────────

function treeSprint() {
  const implementRun = oid(1001);
  const reviewOld = oid(1002);
  const reviewNew = oid(1003);
  const fixRun = oid(1004);
  const implement = slot(1, "Implement widget", [], "succeeded", implementRun);
  const review = slot(2, "Review widget", [implement.id], "running", reviewNew);
  const fix = slot(3, "Fix review notes", [review.id], "queued", fixRun);
  const summaries: CodingRunSummary[] = [
    runSummary(1, implement, "succeeded", 60),
    runSummary(2, review, "failed", 40, {
      failure: { code: "timeout", message: "Old attempt timed out" },
    }),
    runSummary(3, review, "running", 10),
    runSummary(4, fix, "queued", 2),
  ];
  const runs: Record<string, CodingRun> = {};
  for (const s of summaries) runs[s.id] = fullRun(s, { terminal: true });
  return {
    ids: { implementRun, reviewOld, reviewNew, fixRun },
    sprints: [sprintItem("active", "running", 3)],
    details: {
      [SPRINT_ID]: {
        sprint: sprintItem("active", "running", 3),
        slots: [implement, review, fix],
        runs: summaries,
      },
    },
    runs,
  };
}

test("a retried slot shows a single card for its newer run", async ({
  page,
}) => {
  const tree = treeSprint();
  await setup(page, fixture({ ...tree, session: session() }));
  await expect(card(page, "Implement widget")).toHaveCount(1);
  await expect(card(page, "Review widget")).toHaveCount(1);
  await expect(card(page, "Review widget")).toContainText("Working");
  await expect(card(page, "Review widget")).not.toContainText(
    "Old attempt timed out",
  );
  await expect(sprintCards(page)).toHaveCount(3);
});

test("a run whose slot depends on another is drawn as that run's child", async ({
  page,
}) => {
  const tree = treeSprint();
  await setup(page, fixture({ ...tree, session: session() }));
  await expect(sprintCards(page)).toHaveCount(3);
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  // Map each edge's two endpoints to the card under them.
  const pairs = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".react-flow__node")].map(
      (node) => ({
        rect: node.getBoundingClientRect(),
        title: node.querySelector("h2")?.textContent?.trim() ?? "",
      }),
    );
    const nearest = (x: number, y: number) => {
      let best = "";
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const { rect, title } of nodes) {
        const dx = Math.max(rect.left - x, 0, x - rect.right);
        const dy = Math.max(rect.top - y, 0, y - rect.bottom);
        const distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = title;
        }
      }
      return best;
    };
    return [...document.querySelectorAll(".react-flow__edge path")]
      .filter(
        (p): p is SVGPathElement =>
          p instanceof SVGPathElement &&
          p.classList.contains("react-flow__edge-path"),
      )
      .map((path) => {
        const matrix = path.getScreenCTM();
        if (!matrix) return [];
        const ends = [0, path.getTotalLength()].map((at) => {
          const point = path.getPointAtLength(at).matrixTransform(matrix);
          return nearest(point.x, point.y);
        });
        return ends.sort();
      });
  });
  expect(pairs.map((p) => p.join(" — ")).sort()).toEqual(
    [
      ["Implement widget", "Review widget"].sort().join(" — "),
      ["Fix review notes", "Review widget"].sort().join(" — "),
    ].sort(),
  );
});

// ── 4. Terminal ───────────────────────────────────────────────────────────

const READY = "sprint agent ready\r\n";

function runningTerminalFixture() {
  const sprint = sprintOf([
    { title: "Build feature", status: "running", terminal: true },
  ]);
  const runId = sprint.summaries[0].id;
  return {
    runId,
    fixture: fixture({
      ...sprint,
      session: session(),
      terminals: {
        [runId]: {
          cursor: READY.length,
          truncated: false,
          data: READY,
          live: true,
        },
      },
    }),
  };
}

test("opening a running run reads its terminal from the start and renders the output", async ({
  page,
}) => {
  const { runId, fixture: f } = runningTerminalFixture();
  await setup(page, f);
  await open(page, "Build feature");
  const win = windowOf(page, "Build feature");
  await expect(win).toBeVisible();
  await expect(await terminalRows(win)).toContainText("sprint agent ready");
  const first = (await terminalReads(page, runId))[0];
  expect(first).toBeDefined();
  const url = new URL(first.url);
  expect(url.searchParams.get("after")).toBe("0");
  expect(url.searchParams.get("wait")).toBe("1");
  expect(first.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
});

test("typing into a live run's terminal posts the text as input events, in order", async ({
  page,
}) => {
  const { runId, fixture: f } = runningTerminalFixture();
  await setup(page, f);
  await open(page, "Build feature");
  const win = windowOf(page, "Build feature");
  await expect(await terminalRows(win)).toContainText("sprint agent ready");
  await win.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("hello sprint");
  await expect.poll(() => typedText(page, runId)).toBe("hello sprint");
  const posts = (await sprintCalls(page)).filter(
    (c) => c.method === "POST" && pathOf(c.url).endsWith("/terminal/input"),
  );
  for (const p of posts)
    expect(p.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
  expect((await log(page)).invokes).not.toContain("write_terminal");
});

test("a live run's terminal reports its size as a resize event", async ({
  page,
}) => {
  const { runId, fixture: f } = runningTerminalFixture();
  await setup(page, f);
  await open(page, "Build feature");
  await expect(
    await terminalRows(windowOf(page, "Build feature")),
  ).toContainText("sprint agent ready");
  await expect
    .poll(async () =>
      (await inputEvents(page, runId)).some((e) => e.kind === "resize"),
    )
    .toBe(true);
  for (const e of await inputEvents(page, runId))
    if (e.kind === "resize") {
      expect(e.cols).toBeGreaterThanOrEqual(2);
      expect(e.rows).toBeGreaterThanOrEqual(2);
    }
});

test("typing into a terminal whose page is not live sends nothing", async ({
  page,
}) => {
  const sprint = sprintOf([
    { title: "Write docs", status: "succeeded", terminal: true },
  ]);
  const runId = sprint.summaries[0].id;
  const done = "run finished\r\n";
  await setup(
    page,
    fixture({
      ...sprint,
      session: session(),
      terminals: {
        [runId]: {
          cursor: done.length,
          truncated: false,
          data: done,
          live: false,
        },
      },
    }),
  );
  await open(page, "Write docs");
  const win = windowOf(page, "Write docs");
  await expect(await terminalRows(win)).toContainText("run finished");
  await win.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("nope");
  await page.waitForTimeout(1500);
  expect(await typedText(page, runId)).toBe("");
});

// ── 5. Stop ───────────────────────────────────────────────────────────────

test("Stop on a live run cancels only after the second click", async ({
  page,
}) => {
  const { runId, fixture: f } = runningTerminalFixture();
  await setup(page, f);
  await open(page, "Build feature");
  const win = windowOf(page, "Build feature");
  await expect(win).toBeVisible();
  const cancels = async () =>
    (await sprintCalls(page)).filter(
      (c) =>
        c.method === "POST" &&
        pathOf(c.url) === `/api/admin/sprints/runs/${runId}/cancel`,
    );
  await win.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(
    win.getByRole("button", { name: "Confirm stop", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(500);
  expect(await cancels()).toHaveLength(0);
  await win.getByRole("button", { name: "Confirm stop", exact: true }).click();
  await expect.poll(async () => (await cancels()).length).toBe(1);
  expect((await cancels())[0].headers.authorization).toBe(
    `Bearer ${ACCESS_TOKEN}`,
  );
});

// ── 6. Finished run without a terminal ───────────────────────────────────

test("a failed run recorded without a terminal shows its failure instead", async ({
  page,
}) => {
  const sprint = sprintOf([
    {
      title: "Review changes",
      status: "failed",
      failure: {
        code: "push-rejected",
        message: "Push rejected: non-fast-forward",
      },
    },
  ]);
  const runId = sprint.summaries[0].id;
  await setup(page, fixture({ ...sprint, session: session() }));
  await open(page, "Review changes");
  const win = windowOf(page, "Review changes");
  await expect(win).toContainText("No terminal");
  await expect(
    win.getByRole("button", { name: "Open in browser" }),
  ).toBeVisible();
  await expect(win).toContainText("Push rejected: non-fast-forward");
  await page.waitForTimeout(1500);
  expect(await terminalReads(page, runId)).toHaveLength(0);
});

test("a succeeded run recorded without a terminal shows its result summary", async ({
  page,
}) => {
  const sprint = sprintOf([
    {
      title: "Write docs",
      status: "succeeded",
      result: { kind: "custom", summary: "Documented the widget endpoint." },
    },
  ]);
  const runId = sprint.summaries[0].id;
  await setup(page, fixture({ ...sprint, session: session() }));
  await open(page, "Write docs");
  const win = windowOf(page, "Write docs");
  await expect(win).toContainText("No terminal");
  await expect(
    win.getByRole("button", { name: "Open in browser" }),
  ).toBeVisible();
  await expect(win).toContainText("Documented the widget endpoint.");
  await page.waitForTimeout(1500);
  expect(await terminalReads(page, runId)).toHaveLength(0);
});

test("the no-terminal window's Open in browser opens the run's page", async ({
  page,
}) => {
  const sprint = sprintOf([
    {
      title: "Review changes",
      status: "failed",
      failure: { code: "no-result", message: "No result.json" },
    },
  ]);
  const runId = sprint.summaries[0].id;
  await setup(page, fixture({ ...sprint, session: session() }));
  await open(page, "Review changes");
  await windowOf(page, "Review changes")
    .getByRole("button", { name: "Open in browser" })
    .click();
  await expect
    .poll(async () => (await log(page)).opened)
    .toEqual([`https://denizlg24.com/admin/dashboard/sprints/runs/${runId}`]);
});

// ── 7. Card context menu ─────────────────────────────────────────────────

function menuSprint() {
  return sprintOf([
    {
      title: "Review changes",
      status: "failed",
      failure: { code: "ci-failed", message: "CI failed" },
    },
    { title: "Write docs", status: "succeeded" },
  ]);
}

test("Retry on a finished sprint card retries its slot", async ({ page }) => {
  const sprint = menuSprint();
  const slotId = sprint.slots[0].id;
  await setup(page, fixture({ ...sprint, session: session() }));
  await card(page, "Review changes").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Retry" }).click();
  await expect
    .poll(async () =>
      (await sprintCalls(page))
        .filter((c) => c.method === "POST")
        .map((c) => pathOf(c.url)),
    )
    .toContain(`/api/admin/sprints/${SPRINT_ID}/slots/${slotId}/retry`);
  const retry = (await sprintCalls(page)).find(
    (c) =>
      pathOf(c.url) === `/api/admin/sprints/${SPRINT_ID}/slots/${slotId}/retry`,
  );
  expect(retry?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
});

test("Open in browser on a sprint card opens the run's dashboard page", async ({
  page,
}) => {
  const sprint = menuSprint();
  const runId = sprint.summaries[0].id;
  await setup(page, fixture({ ...sprint, session: session() }));
  await card(page, "Review changes").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in browser" }).click();
  await expect
    .poll(async () => (await log(page)).opened)
    .toEqual([`https://denizlg24.com/admin/dashboard/sprints/runs/${runId}`]);
});

test("a sprint card's menu does not offer Rename, Resume or Changes", async ({
  page,
}) => {
  await setup(page, fixture({ ...menuSprint(), session: session() }));
  await card(page, "Review changes").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Retry" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Rename/ })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /Resume/ })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /Changes/ })).toHaveCount(0);
});

test("Remove from canvas hides the card, and it stays hidden after a reload", async ({
  page,
}) => {
  await setup(page, fixture({ ...menuSprint(), session: session() }));
  await expect(card(page, "Review changes")).toHaveCount(1);
  await card(page, "Review changes").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from canvas" }).click();
  await expect(card(page, "Review changes")).toHaveCount(0);
  await expect(card(page, "Write docs")).toHaveCount(1);
  await page.reload();
  await expect(card(page, "Write docs")).toHaveCount(1);
  await expect(card(page, "Review changes")).toHaveCount(0);
});

// ── 8. Sign out ───────────────────────────────────────────────────────────

test("signing out from the Sprints menu removes sprint cards and offers sign-in again", async ({
  page,
}) => {
  await setup(
    page,
    fixture({
      ...statusSprint(),
      session: session(),
      localAgents: [localAgent()],
    }),
  );
  await expect(sprintCards(page)).toHaveCount(STATUS_ROWS.length);
  await page.getByRole("button", { name: "Sprints", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(sprintCards(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in to sprints" }),
  ).toBeVisible();
  await expect(card(page, "Local Claude")).toBeVisible();
});
