import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import {
  type IncidentFix,
  type QueueIncidentFix,
  queueIncidentFixSchema,
} from "@repo/schemas";
import type { Incident, Update } from "./model";

/*
 * The fixer an escalation starts, and the poll that records how it ended.
 * Mocked boundaries: the database, by the in-memory collections below, and
 * `fetch`, by one fake of web, the authorization server, GitHub and the
 * routine's trigger. Any other address throws.
 */

// ── In-memory collections ──────────────────────────────────────────────────

type Doc = Record<string, unknown> & { _id: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function read(doc: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) => (isRecord(value) ? value[key] : undefined),
      doc,
    );
}

function write(doc: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop() ?? "";
  let target = doc;
  for (const key of keys) {
    const next = target[key];
    if (!isRecord(next)) throw new Error(`Cannot set ${path}`);
    target = next;
  }
  if (value === undefined) delete target[last];
  else target[last] = value;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function matchesValue(actual: unknown, wanted: unknown): boolean {
  if (!isRecord(wanted) || !Object.keys(wanted).some((k) => k.startsWith("$")))
    return same(actual, wanted);
  return Object.entries(wanted).every(([operator, operand]) => {
    switch (operator) {
      case "$in":
        return (
          Array.isArray(operand) && operand.some((item) => same(actual, item))
        );
      case "$nin":
        return (
          Array.isArray(operand) && !operand.some((item) => same(actual, item))
        );
      case "$ne":
        return !same(actual, operand);
      case "$eq":
        return same(actual, operand);
      case "$exists":
        return (actual !== undefined) === operand;
      default:
        throw new Error(`The fake database has no ${operator}`);
    }
  });
}

function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === "$or" || key === "$and") {
      const any = Array.isArray(wanted) ? wanted.filter(isRecord) : [];
      return key === "$or"
        ? any.some((part) => matches(doc, part))
        : any.every((part) => matches(doc, part));
    }
    return matchesValue(read(doc, key), wanted);
  });
}

function apply(doc: Doc, update: Record<string, unknown>) {
  for (const [operator, changes] of Object.entries(update)) {
    if (!isRecord(changes)) throw new Error("Not an update document");
    for (const [path, value] of Object.entries(changes)) {
      if (operator === "$set") write(doc, path, value);
      else if (operator === "$unset") write(doc, path, undefined);
      else if (operator === "$push") {
        const list = read(doc, path);
        const added =
          isRecord(value) && Array.isArray(value.$each) ? value.$each : [value];
        write(doc, path, [...(Array.isArray(list) ? list : []), ...added]);
      } else if (operator !== "$setOnInsert") {
        throw new Error(`The fake database has no ${operator}`);
      }
    }
  }
}

function fakeCollection() {
  const docs = new Map<string, Doc>();
  const first = (filter: Record<string, unknown>) =>
    [...docs.values()].find((doc) => matches(doc, filter));
  return {
    docs,
    findOne: async (filter: Record<string, unknown> = {}) =>
      structuredClone(first(filter) ?? null),
    insertOne: async (doc: Doc) => {
      docs.set(doc._id, structuredClone(doc));
      return { insertedId: doc._id };
    },
    updateOne: async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => {
      const doc = first(filter);
      if (doc) apply(doc, structuredClone(update));
      return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
    },
    findOneAndUpdate: async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: { returnDocument?: string } = {},
    ) => {
      const doc = first(filter);
      if (!doc) return null;
      const before = structuredClone(doc);
      apply(doc, structuredClone(update));
      return options.returnDocument === "after" ? structuredClone(doc) : before;
    },
    find: (filter: Record<string, unknown> = {}) => {
      const found = () =>
        structuredClone(
          [...docs.values()].filter((doc) => matches(doc, filter)),
        );
      const cursor = {
        toArray: async () => found(),
        sort: () => cursor,
        limit: () => cursor,
        project: () => cursor,
        async *[Symbol.asyncIterator]() {
          yield* found();
        },
      };
      return cursor;
    },
  };
}

const incidents = fakeCollection();
const audit = fakeCollection();
const fakes = {
  incidents,
  audit,
  snapshots: fakeCollection(),
  maintenance: fakeCollection(),
  config: fakeCollection(),
  sources: fakeCollection(),
  leases: fakeCollection(),
};

const realDb = { ...(await import("@/lib/db")) };
mock.module("server-only", () => ({}));
mock.module("@/lib/db", () => ({
  ...realDb,
  database: async () => {
    throw new Error("A test must not reach a database");
  },
  collections: async () => fakes,
}));
afterAll(() => {
  mock.module("@/lib/db", () => realDb);
});

const { fixAgent, pollFixes, startFixer } = await import("./fix");
const { escalateIncident } = await import("./admin-ops");
const { agentConfig } = await import("./agent");
const { ESCALATION_LABELS } = await import("./github");
const db = await import("./db");

// ── The network ────────────────────────────────────────────────────────────

const WEB = "https://web.example.test";
const ROUTINE =
  "https://api.anthropic.com/v1/claude_code/routines/trig_01Test/fire";
const ISSUE = "https://github.com/denizlg24/denizlg24.com/issues/7";
const PR = "https://github.com/denizlg24/denizlg24.com/pull/31";
const AT = "2026-12-25T10:00:00.000Z";

type Reply = () => Response | Promise<Response>;

const queuedFix: IncidentFix = { sprintId: "sprint-1", state: "queued" };
const NOT_CONFIGURED: Reply = () =>
  Response.json(
    {
      error: "Local incident fixes are not configured",
      code: "NOT_CONFIGURED",
    },
    { status: 503 },
  );
const UNKNOWN: Reply = () =>
  Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404 });

let queueReply: Reply;
let tokenReply: Reply;
let fixes: Map<string, IncidentFix | Reply>;
let queuedBodies: unknown[];
let polled: string[];
let fired: string[];
let issues: number;

async function network(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.pathname.endsWith("/oauth2/token")) return tokenReply();
  if (url.origin === WEB) {
    if (url.pathname !== "/api/admin/sprints/incident-fixes")
      throw new Error(`Unexpected call to web: ${url.pathname}`);
    if (request.method === "POST") {
      queuedBodies.push(await request.json());
      return queueReply();
    }
    const id = url.searchParams.get("incidentId") ?? "";
    polled.push(id);
    const fix = fixes.get(id);
    if (!fix) return UNKNOWN();
    return typeof fix === "function" ? fix() : Response.json({ fix });
  }
  if (request.url === ROUTINE) {
    fired.push(await request.text());
    return Response.json({
      type: "routine_fire",
      claude_code_session_id: "session_1",
      claude_code_session_url: "https://claude.ai/code/session_1",
    });
  }
  if (url.hostname === "api.github.com" && url.pathname.endsWith("/issues")) {
    issues += 1;
    return Response.json({ number: 7, html_url: ISSUE }, { status: 201 });
  }
  throw new Error(`Unexpected address in a test: ${request.url}`);
}

const NAMES = [
  "STATUS_FIX_AGENT",
  "STATUS_OAUTH_CLIENT_ID",
  "STATUS_OAUTH_CLIENT_SECRET",
  "STATUS_WEB_URL",
  "STATUS_ROUTINE_FIRE_URL",
  "STATUS_ROUTINE_FIRE_TOKEN",
  "STATUS_GITHUB_TOKEN",
  "STATUS_GITHUB_REPO",
] as const;
const savedEnv = NAMES.map((name) => [name, process.env[name]] as const);
const savedLabels = [...ESCALATION_LABELS];

interface Setup {
  agent?: "local" | "routine";
  web?: boolean;
  routine?: boolean;
}

function configure({ agent, web = true, routine = true }: Setup) {
  for (const name of NAMES) delete process.env[name];
  process.env.STATUS_GITHUB_TOKEN = "ghp_test";
  process.env.STATUS_GITHUB_REPO = "denizlg24/denizlg24.com";
  process.env.STATUS_WEB_URL = WEB;
  if (agent) process.env.STATUS_FIX_AGENT = agent;
  if (web) {
    process.env.STATUS_OAUTH_CLIENT_ID = "status";
    process.env.STATUS_OAUTH_CLIENT_SECRET = "secret";
  }
  if (routine) {
    process.env.STATUS_ROUTINE_FIRE_URL = ROUTINE;
    process.env.STATUS_ROUTINE_FIRE_TOKEN = "token";
  }
}

let fetcher: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  for (const collection of Object.values(fakes)) collection.docs.clear();
  queueReply = () => Response.json({ fix: queuedFix });
  // Already stale, so no test runs on a token an earlier one was given.
  tokenReply = () => Response.json({ access_token: "token", expires_in: 1 });
  fixes = new Map();
  queuedBodies = [];
  polled = [];
  fired = [];
  issues = 0;
  fetcher = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(network, { preconnect: globalThis.fetch.preconnect }),
  );
});

afterEach(() => {
  fetcher.mockRestore();
  ESCALATION_LABELS.splice(0, ESCALATION_LABELS.length, ...savedLabels);
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function incident(id: string, overrides: Partial<Incident> = {}): Incident {
  return {
    _id: id,
    betterStackId: null,
    title: "Storage is down",
    serviceIds: ["storage"],
    startedAt: "2026-12-25T09:00:00.000Z",
    acknowledgedAt: null,
    resolvedAt: null,
    cause: "Timeout",
    evidence: [],
    updates: [],
    ...overrides,
  };
}

async function stored(id: string): Promise<Incident> {
  const found = await (await db.collections()).incidents.findOne({ _id: id });
  if (!found) throw new Error(`${id} is not stored`);
  return found;
}

const add = async (...added: Incident[]) => {
  for (const item of added) await incidents.insertOne(item);
};

const actor = { id: "owner", username: "deniz" };
const DIAGNOSIS = "The pool is never closed.";

async function escalate(body = DIAGNOSIS, overrides: Partial<Incident> = {}) {
  await add(incident("auto:1", overrides));
  const outcome = await escalateIncident(actor, "auto:1", { body, labels: [] });
  return { outcome, after: await stored("auto:1") };
}

const ask: QueueIncidentFix = {
  incidentId: "auto:1",
  title: "Storage is down",
  issueUrl: ISSUE,
  report: DIAGNOSIS,
};

// ── Tests ──────────────────────────────────────────────────────────────────

describe("fixAgent", () => {
  test("reads the pinned agent, or none", () => {
    expect(fixAgent({ STATUS_FIX_AGENT: "local" })).toBe("local");
    expect(fixAgent({ STATUS_FIX_AGENT: "routine" })).toBe("routine");
    expect(fixAgent({})).toBeNull();
    expect(fixAgent({ STATUS_FIX_AGENT: "" })).toBeNull();
  });
});

describe("with no agent pinned", () => {
  test("web takes the fix and the routine stays quiet", async () => {
    configure({});
    const { outcome, after } = await escalate();
    expect(outcome).toMatchObject({ issueUrl: ISSUE, created: true });
    expect(fired).toEqual([]);
    expect(queuedBodies).toHaveLength(1);
    const body = queueIncidentFixSchema.parse(queuedBodies[0]);
    expect(body.incidentId).toBe("auto:1");
    expect(body.issueUrl).toBe(ISSUE);
    expect(body.report).toContain(DIAGNOSIS);
    expect(after.fix).toEqual({
      sprintId: "sprint-1",
      state: "queued",
      prUrl: null,
    });
  });

  test("the routine takes it when web says NOT_CONFIGURED", async () => {
    configure({});
    queueReply = NOT_CONFIGURED;
    const { after } = await escalate();
    expect(fired).toHaveLength(1);
    expect(fired[0]).toContain(ISSUE);
    expect(after.fix ?? null).toBeNull();
  });

  test("the routine takes it when there is no web client", async () => {
    configure({ web: false });
    await escalate();
    expect(queuedBodies).toEqual([]);
    expect(fired).toHaveLength(1);
  });

  test.each<[string, Setup]>([
    ["web has no model and there is no routine", { routine: false }],
    ["neither is configured", { web: false, routine: false }],
  ])("nothing happens and nothing is written when %s", async (_name, setup) => {
    configure(setup);
    queueReply = NOT_CONFIGURED;
    expect(await startFixer(ask)).toBeNull();

    await add(incident("auto:other"));
    configure({ ...setup, agent: undefined });
    const { outcome, after } = await escalate();
    expect(outcome.issueUrl).toBe(ISSUE);
    expect(fired).toEqual([]);
    expect(after.fix ?? null).toBeNull();
    for (const update of after.updates) {
      expect(update.text).not.toMatch(/queue|routine|local|fixer/i);
    }
  });
});

describe("with the agent pinned", () => {
  test("routine never calls web", async () => {
    configure({ agent: "routine" });
    await escalate();
    expect(queuedBodies).toEqual([]);
    expect(fired).toHaveLength(1);
  });

  test("routine without its trigger still never calls web", async () => {
    configure({ agent: "routine", routine: false });
    const { outcome } = await escalate();
    expect(outcome.issueUrl).toBe(ISSUE);
    expect(queuedBodies).toEqual([]);
    expect(fired).toEqual([]);
  });

  test("local queues on web", async () => {
    configure({ agent: "local" });
    const { after } = await escalate();
    expect(queuedBodies).toHaveLength(1);
    expect(fired).toEqual([]);
    expect(after.fix?.state).toBe("queued");
  });

  test("local never fires the routine, whatever web answers", async () => {
    const replies: Reply[] = [
      NOT_CONFIGURED,
      () => new Response("down", { status: 500 }),
      UNKNOWN,
      () => new Response(null, { status: 405 }),
    ];
    for (const reply of replies) {
      incidents.docs.clear();
      configure({ agent: "local" });
      queueReply = reply;
      const { outcome } = await escalate();
      expect(outcome.issueUrl).toBe(ISSUE);
    }
    incidents.docs.clear();
    configure({ agent: "local", web: false });
    const { outcome } = await escalate();
    expect(outcome.issueUrl).toBe(ISSUE);
    expect(fired).toEqual([]);
  });
});

describe("web having no route to queue on", () => {
  const missing: [string, Reply][] = [
    ["404 with a page", () => new Response("<html>", { status: 404 })],
    ["404 with an error body", UNKNOWN],
    ["405", () => new Response(null, { status: 405 })],
  ];

  test.each(missing)(
    "it answers %s: the routine takes the fix",
    async (_name, reply) => {
      configure({});
      queueReply = reply;
      const { outcome, after } = await escalate();
      expect(outcome).toMatchObject({ issueUrl: ISSUE, created: true });
      expect(queuedBodies).toHaveLength(1);
      expect(fired).toHaveLength(1);
      expect(fired[0]).toContain(ISSUE);
      expect(after.fix ?? null).toBeNull();
    },
  );

  test.each(missing)(
    "it answers %s and there is no routine: nothing starts",
    async (_name, reply) => {
      configure({ routine: false });
      queueReply = reply;
      expect(await startFixer(ask)).toBeNull();
      expect(queuedBodies).toHaveLength(1);
      expect(fired).toEqual([]);
    },
  );
});

describe("web failing in any other way", () => {
  const failures: [string, () => void][] = [
    [
      "answers 500",
      () => {
        queueReply = () => new Response("boom", { status: 500 });
      },
    ],
    [
      "answers 503 for another reason",
      () => {
        queueReply = () => new Response("upstream down", { status: 503 });
      },
    ],
    [
      "refuses the request",
      () => {
        queueReply = () =>
          Response.json({ error: "Bad", code: "INVALID" }, { status: 400 });
      },
    ],
    [
      "refuses the token",
      () => {
        queueReply = () => new Response("no", { status: 401 });
      },
    ],
    [
      "forbids the request",
      () => {
        queueReply = () => new Response("no", { status: 403 });
      },
    ],
    [
      "drops the connection",
      () => {
        queueReply = () => {
          throw new TypeError("fetch failed");
        };
      },
    ],
    [
      "answers something else entirely",
      () => {
        queueReply = () => Response.json({ ok: true });
      },
    ],
    [
      "cannot be authenticated to",
      () => {
        tokenReply = () => new Response("no", { status: 500 });
      },
    ],
    [
      "has a token endpoint that is not found",
      () => {
        tokenReply = () => new Response("no", { status: 404 });
      },
    ],
  ];

  test.each(failures)(
    "it %s: no routine, a private update, and the escalation stands",
    async (_name, breakWeb) => {
      configure({});
      breakWeb();
      const { outcome, after } = await escalate();
      expect(outcome).toMatchObject({ issueUrl: ISSUE, created: true });
      expect(after.issueUrl).toBe(ISSUE);
      expect(fired).toEqual([]);
      const notes = after.updates.filter((update) =>
        /not (be )?queued/i.test(update.text),
      );
      expect(notes).toHaveLength(1);
      expect(notes[0]?.visibility).toBe("private");
    },
  );
});

describe("an escalation's edges", () => {
  test("without the agent-fix label neither agent starts", async () => {
    for (const setup of [
      {},
      { agent: "local" },
      { agent: "routine" },
    ] satisfies Setup[]) {
      incidents.docs.clear();
      ESCALATION_LABELS.splice(0, ESCALATION_LABELS.length, "incident");
      configure(setup);
      const { outcome } = await escalate();
      expect(outcome.issueUrl).toBe(ISSUE);
    }
    expect(queuedBodies).toEqual([]);
    expect(fired).toEqual([]);
  });

  test("a second escalation opens and starts nothing more", async () => {
    configure({});
    await escalate();
    const again = await escalateIncident(actor, "auto:1", {
      body: "Again",
      labels: [],
    });
    expect(again).toMatchObject({ issueUrl: ISSUE, created: false });
    expect(issues).toBe(1);
    expect(queuedBodies).toHaveLength(1);
    expect(fired).toEqual([]);
  });

  const evidence = (count: number, length: number) =>
    Array.from({ length: count }, (_, index) => ({
      source: `Source ${index}`,
      status: "down" as const,
      at: AT,
      latencyMs: null,
      detail: "e".repeat(length),
    }));

  const long: [string, string, Partial<Incident>][] = [
    [
      // An edge outage names every service it took down; GitHub takes 256.
      "an automatic title naming dozens of services",
      DIAGNOSIS,
      { title: `${"Some service, ".repeat(16)}edge.` },
    ],
    ["the longest diagnosis", "d".repeat(60_000), {}],
    [
      "the longest diagnosis with ordinary evidence",
      "d".repeat(60_000),
      { evidence: evidence(20, 200) },
    ],
  ];

  test.each(long)(
    "%s still makes a request web accepts",
    async (_name, body, overrides) => {
      configure({});
      const { after } = await escalate(body, overrides);
      expect(queuedBodies).toHaveLength(1);
      const parsed = queueIncidentFixSchema.safeParse(queuedBodies[0]);
      expect(
        parsed.error?.issues.map((issue) => [issue.path, issue.message]) ?? [],
      ).toEqual([]);
      expect(after.fix?.state).toBe("queued");
    },
  );
});

const UNFIXED = /no[ -]fix|not fixed|without a fix/i;

describe("pollFixes", () => {
  const withFix = (
    id: string,
    state: NonNullable<Incident["fix"]>["state"],
    overrides: Partial<Incident> = {},
  ) =>
    incident(id, {
      issueUrl: ISSUE,
      fix: { sprintId: `sprint-${id}`, state, prUrl: null },
      ...overrides,
    });

  async function poll() {
    const config = agentConfig();
    if (!config) throw new Error("web is not configured");
    const { incidents: collection } = await db.collections();
    return pollFixes(config, collection, AT).then(
      () => null,
      (error: unknown) => error,
    );
  }

  async function finish(fix: Partial<IncidentFix>): Promise<{
    fix: Incident["fix"];
    updates: Update[];
  }> {
    await add(withFix("auto:1", "running"));
    fixes.set("auto:1", {
      sprintId: "sprint-auto:1",
      state: "succeeded",
      ...fix,
    });
    expect(await poll()).toBeNull();
    const { fix: after, updates } = await stored("auto:1");
    return { fix: after, updates };
  }

  beforeEach(() => configure({}));

  test("asks only about fixes that are queued or running", async () => {
    await add(
      incident("none"),
      incident("null", { fix: null }),
      withFix("queued", "queued"),
      withFix("running", "running"),
      withFix("resolved", "running", { resolvedAt: AT }),
      withFix("succeeded", "succeeded"),
      withFix("failed", "failed"),
      withFix("cancelled", "cancelled"),
      withFix("gone", "gone"),
    );
    for (const id of ["queued", "running", "resolved"]) {
      fixes.set(id, { sprintId: `sprint-${id}`, state: "running" });
    }
    expect(await poll()).toBeNull();
    expect([...polled].sort()).toEqual(["queued", "resolved", "running"]);
  });

  test("starting to run is stored without an update", async () => {
    await add(withFix("auto:1", "queued"));
    fixes.set("auto:1", { sprintId: "sprint-auto:1", state: "queued" });
    await poll();
    expect(await stored("auto:1")).toMatchObject({
      fix: { state: "queued" },
      updates: [],
    });
    fixes.set("auto:1", { sprintId: "sprint-auto:1", state: "running" });
    await poll();
    expect(await stored("auto:1")).toMatchObject({
      fix: { state: "running" },
      updates: [],
    });
  });

  test("a pull request ends in one private update with its URL and outcome", async () => {
    const { fix, updates } = await finish({
      outcome: "fixed",
      summary: "Closed the pool.",
      prUrl: PR,
    });
    expect(fix).toEqual({
      sprintId: "sprint-auto:1",
      state: "succeeded",
      prUrl: PR,
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ visibility: "private", at: AT });
    expect(updates[0]?.text).toContain(PR);
    expect(updates[0]?.text).toMatch(/\b(fixed|a fix)\b/i);
    expect(updates[0]?.text).not.toMatch(UNFIXED);
  });

  test("an unfixed pull request is not called fixed", async () => {
    const { updates } = await finish({
      outcome: "no-fix",
      summary: "Found the cause.",
      prUrl: PR,
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.text).toContain(PR);
    expect(updates[0]?.text).toMatch(UNFIXED);
  });

  test("not reproducing ends in one private update that says so", async () => {
    const { fix, updates } = await finish({
      outcome: "could-not-reproduce",
      summary: "Every check passed.",
    });
    expect(fix).toMatchObject({ state: "succeeded", prUrl: null });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.visibility).toBe("private");
    expect(updates[0]?.text).toMatch(/could not reproduce/i);
  });

  test("a failure ends in one private update with what went wrong", async () => {
    const { fix, updates } = await finish({
      state: "failed",
      failure: { code: "no-result", message: "wrote no result.json" },
    });
    expect(fix?.state).toBe("failed");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.visibility).toBe("private");
    expect(updates[0]?.text).toContain("wrote no result.json");
  });

  test("a cancelled fix ends in one private update", async () => {
    const { fix, updates } = await finish({ state: "cancelled" });
    expect(fix?.state).toBe("cancelled");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.visibility).toBe("private");
    expect(updates[0]?.text).toMatch(/cancel/i);
  });

  test("a finished fix is written once however often the poll runs", async () => {
    await finish({ outcome: "fixed", summary: "Done.", prUrl: PR });
    polled = [];
    await poll();
    await poll();
    expect(polled).toEqual([]);
    expect((await stored("auto:1")).updates).toHaveLength(1);
  });

  test("two polls at once write one update", async () => {
    await add(withFix("auto:1", "running"));
    fixes.set("auto:1", {
      sprintId: "sprint-auto:1",
      state: "succeeded",
      outcome: "fixed",
      summary: "Done.",
      prUrl: PR,
    });
    await Promise.all([poll(), poll()]);
    expect((await stored("auto:1")).updates).toHaveLength(1);
  });

  test("a fix web no longer knows is recorded as gone, once", async () => {
    await add(withFix("auto:1", "queued"));
    await poll();
    await poll();
    const after = await stored("auto:1");
    expect(after.fix?.state).toBe("gone");
    expect(after.updates).toHaveLength(1);
    expect(after.updates[0]?.visibility).toBe("private");
    expect(polled).toEqual(["auto:1"]);
  });

  test("an unreachable web is not a fix that is gone", async () => {
    await add(withFix("auto:1", "running"));
    for (const reply of [
      () => new Response("down", { status: 502 }),
      () => new Response("no", { status: 401 }),
      () => Response.json({ nonsense: true }),
    ] satisfies Reply[]) {
      fixes.set("auto:1", reply);
      await poll();
      expect(await stored("auto:1")).toMatchObject({
        fix: { state: "running" },
        updates: [],
      });
    }
  });

  test("one incident's error leaves the others recorded, wherever it falls", async () => {
    const ids = ["auto:1", "auto:2", "auto:3"];
    for (const broken of ids) {
      incidents.docs.clear();
      await add(...ids.map((id) => withFix(id, "running")));
      for (const id of ids) {
        fixes.set(id, {
          sprintId: `sprint-${id}`,
          state: "succeeded",
          outcome: "fixed",
          summary: "Done.",
          prUrl: PR,
        });
      }
      fixes.set(broken, () => {
        throw new TypeError("fetch failed");
      });
      expect(await poll()).toBeInstanceOf(Error);
      for (const id of ids) {
        const after = await stored(id);
        expect(after.fix?.state).toBe(id === broken ? "running" : "succeeded");
        expect(after.updates).toHaveLength(id === broken ? 0 : 1);
      }
    }
  });
});
