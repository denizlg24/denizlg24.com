import { beforeEach, describe, expect, test } from "bun:test";
import {
  MCP_ACTIONS_META_KEY,
  MCP_CATALOG_CALL_TOOLS,
  MCP_TOOL_PROFILE_HEADER,
  mcpActionsMetaSchema,
} from "@repo/schemas";
import {
  createHostJobInputSchema,
  type HostJobLogPage,
  type HostTextFile,
} from "@repo/schemas/cloud";
import type { ToolRegistrar } from "../../server";
import { createApi } from "../define";
import {
  createClient,
  type RecordedCall,
  type Responder,
  recordingUpstream,
} from "../harness.test-util";
import { registerForgeHostJobs } from "./host-jobs";

const register: ToolRegistrar = (server, upstream) => {
  registerForgeHostJobs(server, createApi(upstream));
};

const ROOT = "/api/host-jobs";
const WORKSPACE = "aznik-rtl";
const JOB = "0123456789abcdef0123456789abcdef";
const LIMIT = 60_000;
const AT = "2027-01-02T10:00:00.000Z";

const json = (value: unknown, status = 200) => Response.json(value, { status });

/** Answers in the shapes of `packages/schemas/src/cloud/host-jobs.ts`. */
function daemon(
  data: { log?: Partial<HostJobLogPage>; file?: Partial<HostTextFile> } = {},
): Responder {
  return ({ method, path }) => {
    const { pathname } = new URL(path, "http://daemon");
    const route = `${method} ${pathname.slice(ROOT.length)}`;
    if (route === "GET /jobs") return json({ jobs: [], total: 0 });
    if (route === "GET /workspaces") return json({ workspaces: [] });
    if (route === `GET /jobs/${JOB}/log`)
      return json({
        cursor: 0,
        data: "",
        truncated: false,
        done: true,
        ...data.log,
      } satisfies HostJobLogPage);
    if (route === `GET /workspaces/${WORKSPACE}/files`)
      return json({ path: "", entries: [], truncated: false });
    if (route === `GET /workspaces/${WORKSPACE}/text`)
      return json({
        path: "out.txt",
        data: "",
        bytes: 0,
        modifiedAt: AT,
        truncated: false,
        ...data.file,
      } satisfies HostTextFile);
    if (method === "DELETE") return new Response(null, { status: 204 });
    return json({ ok: true });
  };
}

const { upstream, calls } = recordingUpstream((call) => respond(call));
let respond = daemon();
const client = createClient(upstream, register);

beforeEach(() => {
  calls.length = 0;
  respond = daemon();
});

function only(): RecordedCall {
  const [call] = calls;
  if (!call || calls.length !== 1)
    throw new Error(`expected one upstream call, got ${calls.length}`);
  return call;
}

/** One decoded string per call, whichever way the query was escaped. */
function target(call: RecordedCall): string {
  const { pathname, searchParams } = new URL(call.url);
  const query = [...searchParams].map(([key, value]) => `${key}=${value}`);
  return pathname + (query.length > 0 ? `?${query.join("&")}` : "");
}

type Args = Record<string, unknown>;

const READS: [string, Args, string][] = [
  ["overview", {}, "/overview"],
  ["job", { jobId: JOB }, `/jobs/${JOB}`],
  ["workspaces", {}, "/workspaces"],
  ["files", { workspaceId: WORKSPACE }, `/workspaces/${WORKSPACE}/files`],
  [
    "files",
    { workspaceId: WORKSPACE, path: "runs/a b&c" },
    `/workspaces/${WORKSPACE}/files?path=runs/a b&c`,
  ],
  [
    "file",
    { workspaceId: WORKSPACE, path: "runs/a b&c=1#x.txt" },
    `/workspaces/${WORKSPACE}/text?path=runs/a b&c=1#x.txt`,
  ],
];

const WRITES: [string, Args, string, string, unknown][] = [
  ...(["interrupt", "pause", "resume"] as const).map(
    (signal): [string, Args, string, string, unknown] => [
      "signal",
      { jobId: JOB, signal },
      "POST",
      `/jobs/${JOB}/signal`,
      { signal },
    ],
  ),
  ...(["front", "up", "down", "back"] as const).map(
    (to): [string, Args, string, string, unknown] => [
      "move",
      { jobId: JOB, to },
      "POST",
      `/jobs/${JOB}/move`,
      { to },
    ],
  ),
  ["cancel", { jobId: JOB }, "POST", `/jobs/${JOB}/cancel`, null],
  ["delete", { jobId: JOB }, "DELETE", `/jobs/${JOB}`, null],
  ["queue", { paused: true }, "PUT", "/queue", { paused: true }],
  ["queue", { paused: false }, "PUT", "/queue", { paused: false }],
  [
    "workspace_create",
    { workspaceId: WORKSPACE },
    "POST",
    "/workspaces",
    { id: WORKSPACE },
  ],
  [
    "workspace_create",
    {
      workspaceId: WORKSPACE,
      repository: "https://github.com/denizlg24/blinky.git",
    },
    "POST",
    "/workspaces",
    {
      id: WORKSPACE,
      repository: "https://github.com/denizlg24/blinky.git",
    },
  ],
  [
    "workspace_delete",
    { workspaceId: WORKSPACE },
    "DELETE",
    `/workspaces/${WORKSPACE}`,
    null,
  ],
];

const RUNS = ["file_write", "submit", "retry", "input"];

describe("surfaces", () => {
  const everything = createClient(upstream, undefined, {
    headers: { [MCP_TOOL_PROFILE_HEADER]: "compact" },
  });

  test("the compact surface lists forge_jobs_run and not forge_jobs", async () => {
    const names = (await everything.listTools()).map((tool) => tool.name);
    expect(names).toContain("forge_jobs_run");
    expect(names).not.toContain("forge_jobs");
  });

  test("forge_jobs is reached through the catalog", async () => {
    const result = await everything.call(MCP_CATALOG_CALL_TOOLS.read, {
      resource: "forge_jobs",
      operation: "job",
      args: { jobId: JOB },
    });
    expect(result.isError).toBeFalsy();
    expect(only().method).toBe("GET");
    expect(target(only())).toBe(`${ROOT}/jobs/${JOB}`);
  });

  test.each(RUNS)(
    "the catalog refuses forge_jobs_run %s",
    async (operation) => {
      for (const tool of Object.values(MCP_CATALOG_CALL_TOOLS)) {
        const result = await everything.call(tool, {
          resource: "forge_jobs_run",
          operation,
          args: {
            id: WORKSPACE,
            workspaceId: WORKSPACE,
            jobId: JOB,
            command: "id",
            path: "a",
            text: "a",
            data: "a",
          },
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.error).toMatchObject({
          code: "DIRECT_TOOL",
        });
      }
      expect(calls).toEqual([]);
    },
  );

  test("only what reads is marked read-only", async () => {
    const actions = new Map<string, boolean>();
    for (const tool of await client.listTools()) {
      const meta = mcpActionsMetaSchema.parse(
        tool._meta?.[MCP_ACTIONS_META_KEY],
      );
      for (const [name, flags] of Object.entries(meta))
        actions.set(`${tool.name} ${name}`, flags.readOnly);
    }
    const marked = (readOnly: boolean) =>
      [...actions]
        .filter(([, flag]) => flag === readOnly)
        .map(([name]) => name)
        .sort();
    expect(marked(true)).toEqual(
      ["overview", "jobs", "job", "log", "workspaces", "files", "file"]
        .map((name) => `forge_jobs ${name}`)
        .sort(),
    );
    expect(marked(false)).toEqual(
      [
        "update",
        "signal",
        "move",
        "cancel",
        "delete",
        "queue",
        "workspace_create",
        "workspace_delete",
      ]
        .map((name) => `forge_jobs ${name}`)
        .concat(RUNS.map((name) => `forge_jobs_run ${name}`))
        .sort(),
    );
  });
});

describe("forge_jobs routes", () => {
  test.each(READS)("%s %j", async (action, args, path) => {
    const result = await client.call("forge_jobs", { action, ...args });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("GET");
    expect(target(only())).toBe(ROOT + path);
  });

  test("jobs passes its filters on", async () => {
    const result = await client.call("forge_jobs", {
      action: "jobs",
      workspaceId: WORKSPACE,
      status: "interrupted",
      limit: 5,
      offset: 10,
    });
    expect(result.isError).toBeFalsy();
    expect(only().method).toBe("GET");
    const url = new URL(only().url);
    expect(url.pathname).toBe(`${ROOT}/jobs`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      workspaceId: WORKSPACE,
      status: "interrupted",
      limit: "5",
      offset: "10",
    });
  });

  test("jobs without filters names none", async () => {
    await client.call("forge_jobs", { action: "jobs" });
    const url = new URL(only().url);
    expect(url.pathname).toBe(`${ROOT}/jobs`);
    expect(url.searchParams.has("workspaceId")).toBe(false);
    expect(url.searchParams.has("status")).toBe(false);
  });

  test.each([
    ["nothing", {}, { wait: "0" }],
    ["wait", { wait: true }, { wait: "1" }],
    ["no wait", { wait: false }, { wait: "0" }],
    ["an offset", { after: 4096 }, { after: "4096", wait: "0" }],
    ["the start", { after: 0, wait: true }, { after: "0", wait: "1" }],
  ])("log with %s", async (_name, args, query) => {
    const result = await client.call("forge_jobs", {
      action: "log",
      jobId: JOB,
      ...args,
    });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("GET");
    const url = new URL(only().url);
    expect(url.pathname).toBe(`${ROOT}/jobs/${JOB}/log`);
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
  });

  test.each(WRITES)(
    "%s %j is %s %s",
    async (action, args, method, path, body) => {
      const result = await client.call("forge_jobs", { action, ...args });
      expect(result.isError).toBeFalsy();
      expect(only().side).toBe("cloud");
      expect(only().method).toBe(method);
      expect(target(only())).toBe(ROOT + path);
      if (body !== null)
        expect(JSON.parse(only().body ?? "null")).toEqual(body);
    },
  );

  test.each<Args>([
    { label: "Night run" },
    { label: null },
    { cpus: 2 },
    { memoryGb: 16 },
    { weight: 10 },
    { timeoutMinutes: 60 },
    { resume: false },
    { progressRule: null },
    { progressRule: { template: "layer {done}", total: 36 } },
    { cpus: 12, memoryGb: 48, label: "More room" },
  ])("update passes on only %j", async (fields) => {
    const result = await client.call("forge_jobs", {
      action: "update",
      jobId: JOB,
      ...fields,
    });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("PATCH");
    expect(target(only())).toBe(`${ROOT}/jobs/${JOB}`);
    expect(JSON.parse(only().body ?? "null")).toEqual(fields);
  });

  test.each<[string, Args]>([
    ["a job id that is no id", { action: "job", jobId: "latest" }],
    ["no job id", { action: "cancel" }],
    ["a workspace that climbs", { action: "files", workspaceId: ".." }],
    ["no workspace", { action: "workspace_delete" }],
    [
      "a path that climbs",
      { action: "file", workspaceId: WORKSPACE, path: "../../etc/passwd" },
    ],
    [
      "an absolute path",
      { action: "files", workspaceId: WORKSPACE, path: "/etc" },
    ],
    ["a file without a path", { action: "file", workspaceId: WORKSPACE }],
    ["an unknown direction", { action: "move", jobId: JOB, to: "top" }],
    ["an unknown signal", { action: "signal", jobId: JOB, signal: "kill" }],
    ["no paused", { action: "queue" }],
    ["workspace_create without a name", { action: "workspace_create" }],
    [
      "a repository with credentials",
      {
        action: "workspace_create",
        workspaceId: WORKSPACE,
        repository: "https://user:secret@github.com/a/b",
      },
    ],
    [
      "a repository that is no URL",
      {
        action: "workspace_create",
        workspaceId: WORKSPACE,
        repository: "github.com/a/b",
      },
    ],
    ["an update to no processors", { action: "update", jobId: JOB, cpus: 0 }],
  ])("%s is refused before any request", async (_name, args) => {
    const result = await client.call("forge_jobs", args);
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test.each<[string, Args]>([
    ["forge_jobs", { action: "overview" }],
    ["forge_jobs", { action: "jobs" }],
    ["forge_jobs", { action: "job", jobId: JOB }],
    ["forge_jobs", { action: "log", jobId: JOB }],
    ["forge_jobs", { action: "file", workspaceId: WORKSPACE, path: "a" }],
    ["forge_jobs", { action: "delete", jobId: JOB }],
    ["forge_jobs", { action: "update", jobId: JOB, cpus: 1 }],
    ["forge_jobs_run", { action: "retry", jobId: JOB }],
    [
      "forge_jobs_run",
      { action: "submit", workspaceId: WORKSPACE, command: "make" },
    ],
    [
      "forge_jobs_run",
      { action: "file_write", workspaceId: WORKSPACE, path: "a", text: "b" },
    ],
  ])("the daemon's refusal of %s %j is an error result", async (tool, args) => {
    respond = () =>
      json({ error: { code: "CONFLICT", message: "job is running" } }, 409);
    const result = await client.call(tool, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("job is running");
  });
});

/** 10 characters a line, each line different, so an end is recognisable. */
const lines = (characters: number) =>
  Array.from(
    { length: Math.ceil(characters / 10) },
    (_, i) => `${String(i).padStart(9, "0")}\n`,
  )
    .join("")
    .slice(-characters);

describe.each([
  [
    "log",
    { jobId: JOB },
    (data: string, truncated: boolean) =>
      daemon({
        log: { data, truncated, cursor: Buffer.byteLength(data) },
      }),
  ],
  [
    "file",
    { workspaceId: WORKSPACE, path: "out.txt" },
    (data: string, truncated: boolean) =>
      daemon({
        file: { data, truncated, bytes: Buffer.byteLength(data) },
      }),
  ],
])("the text of %s", (action, args, answering) => {
  async function read(text: string, truncated = false) {
    respond = answering(text, truncated);
    const result = await client.call("forge_jobs", { action, ...args });
    expect(result.isError).toBeFalsy();
    return {
      data: result.structuredContent?.data,
      truncated: result.structuredContent?.truncated,
    };
  }

  test("a short one comes whole", async () => {
    expect(await read("epoch 1\nloss 0.214\n")).toEqual({
      data: "epoch 1\nloss 0.214\n",
      truncated: false,
    });
  });

  test("one at the limit comes whole", async () => {
    const text = lines(LIMIT);
    expect(text).toHaveLength(LIMIT);
    const answer = await read(text);
    expect(answer.data === text).toBe(true);
    expect(answer.truncated).toBe(false);
  });

  test.each([LIMIT + 1, LIMIT * 5])(
    "of %d characters only the last 60,000 come, and it says so",
    async (length) => {
      const text = lines(length);
      const answer = await read(text);
      expect(answer.truncated).toBe(true);
      expect(answer.data === text.slice(-LIMIT)).toBe(true);
    },
  );

  test("one the daemon already cut still says so", async () => {
    expect(await read("the end\n", true)).toEqual({
      data: "the end\n",
      truncated: true,
    });
  });
});

test("a cut log still says where to go on", async () => {
  respond = daemon({
    log: { data: lines(LIMIT * 2), cursor: 987_654, done: false },
  });
  const result = await client.call("forge_jobs", { action: "log", jobId: JOB });
  expect(result.structuredContent).toMatchObject({
    cursor: 987_654,
    done: false,
  });
});

describe("forge_jobs_run", () => {
  const run = (args: Args) => client.call("forge_jobs_run", args);

  async function sent(args: Args) {
    const result = await run(args);
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    return {
      method: only().method,
      target: target(only()),
      body: only().body,
    };
  }

  test("file_write puts the text itself, not JSON", async () => {
    const text = 'echo "µ\\n"\nexit 0\n';
    const call = await sent({
      action: "file_write",
      workspaceId: WORKSPACE,
      path: "scripts/a b&c.sh",
      text,
    });
    expect(call).toEqual({
      method: "PUT",
      target: `${ROOT}/workspaces/${WORKSPACE}/file?path=scripts/a b&c.sh`,
      body: text,
    });
    expect(only().headers["content-type"] ?? "").not.toContain("json");
  });

  test.each(['{ "a": 1 }\n', '"quoted"', "  padded  \n\n"])(
    "the text %j is sent as it is",
    async (text) => {
      const call = await sent({
        action: "file_write",
        workspaceId: WORKSPACE,
        path: "config.json",
        text,
      });
      expect(call.body).toBe(text);
    },
  );

  const named = {
    workspaceId: WORKSPACE,
    command: "cd sim\nmake all",
    cpus: 12,
    memoryGb: 48,
  };

  test("submit sends its settings beside the named fields", async () => {
    const settings = {
      label: "Overnight run",
      weight: 20,
      timeoutMinutes: 2880,
      interactive: true,
      resume: true,
      progressRule: { template: "layer {done}", total: 36 },
      front: true,
    };
    const call = await sent({ action: "submit", ...named, settings });
    expect(call.method).toBe("POST");
    expect(call.target).toBe(`${ROOT}/jobs`);
    const body = JSON.parse(call.body ?? "null");
    expect(body).toEqual({ ...named, ...settings });
    expect(createHostJobInputSchema.parse(body)).toEqual({
      ...named,
      ...settings,
    });
  });

  test("submit sends only the settings given", async () => {
    const call = await sent({
      action: "submit",
      ...named,
      settings: { resume: true },
    });
    expect(JSON.parse(call.body ?? "null")).toEqual({ ...named, resume: true });
  });

  test.each([
    ["no settings", {}],
    ["empty settings", { settings: {} }],
  ])("submit with %s sends the four named fields", async (_name, settings) => {
    const call = await sent({ action: "submit", ...named, ...settings });
    expect(JSON.parse(call.body ?? "null")).toEqual(named);
  });

  test.each([
    ["workspaceId", "other"],
    ["command", "id"],
    ["cpus", 16],
    ["memoryGb", 64],
  ])("submit refuses %s inside the settings", async (key, value) => {
    const others = Object.fromEntries(
      Object.entries(named).filter(([name]) => name !== key),
    );
    for (const fields of [named, others]) {
      const result = await run({
        action: "submit",
        ...fields,
        settings: { label: "Night run", [key]: value },
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(key);
      expect(calls).toEqual([]);
    }
  });

  test("submit with the least it needs is a default job", async () => {
    const call = await sent({
      action: "submit",
      workspaceId: WORKSPACE,
      command: "make",
    });
    expect(
      createHostJobInputSchema.parse(JSON.parse(call.body ?? "null")),
    ).toEqual({
      workspaceId: WORKSPACE,
      command: "make",
      cpus: 4,
      memoryGb: 8,
      weight: 100,
      timeoutMinutes: 1440,
      interactive: false,
      resume: false,
      front: false,
    });
  });

  test("retry", async () => {
    const call = await sent({ action: "retry", jobId: JOB });
    expect([call.method, call.target]).toEqual([
      "POST",
      `${ROOT}/jobs/${JOB}/retry`,
    ]);
  });

  test.each(["y\r", "\u0003", " "])("input types %j", async (data) => {
    const call = await sent({ action: "input", jobId: JOB, data });
    expect([call.method, call.target]).toEqual([
      "POST",
      `${ROOT}/jobs/${JOB}/input`,
    ]);
    expect(JSON.parse(call.body ?? "null")).toEqual({ data });
  });

  test.each<[string, Args]>([
    ["submit without a workspace", { action: "submit", command: "make" }],
    ["submit without a command", { action: "submit", workspaceId: WORKSPACE }],
    [
      "submit of a blank command",
      { action: "submit", workspaceId: WORKSPACE, command: "  \n" },
    ],
    [
      "file_write without a path",
      { action: "file_write", workspaceId: WORKSPACE, text: "x" },
    ],
    [
      "file_write without text",
      { action: "file_write", workspaceId: WORKSPACE, path: "a" },
    ],
    [
      "file_write outside the workspace",
      {
        action: "file_write",
        workspaceId: WORKSPACE,
        path: "../a",
        text: "x",
      },
    ],
    ["retry without a job", { action: "retry" }],
    ["input without data", { action: "input", jobId: JOB }],
  ])("%s is refused before any request", async (_name, args) => {
    const result = await run(args);
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});
