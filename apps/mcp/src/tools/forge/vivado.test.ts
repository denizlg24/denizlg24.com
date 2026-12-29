import { beforeEach, describe, expect, test } from "bun:test";
import {
  MCP_ACTIONS_META_KEY,
  MCP_CATALOG_CALL_TOOLS,
  MCP_TOOL_PROFILE_HEADER,
  mcpActionsMetaSchema,
} from "@repo/schemas";
import {
  createVivadoJobInputSchema,
  type VivadoMessage,
  type VivadoPart,
  vivadoMessageSchema,
  vivadoPartSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import type { ToolRegistrar } from "../../server";
import { createApi } from "../define";
import {
  createClient,
  type RecordedCall,
  type Responder,
  recordingUpstream,
} from "../harness.test-util";
import { registerForgeVivado } from "./vivado";

const register: ToolRegistrar = (server, upstream) => {
  registerForgeVivado(server, createApi(upstream));
};

const ROOT = "/api/vivado";
const PROJECT = "blinky-soc";
const JOB = "0123456789abcdef0123456789abcdef";
const LIMIT = 60_000;

const json = (value: unknown, status = 200) => Response.json(value, { status });
const plain = (text: string) =>
  new Response(text, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/** Answers in the shapes `apps/vivado` answers in. */
function agent(
  data: {
    parts?: VivadoPart[];
    messages?: VivadoMessage[];
    log?: string;
    artifact?: () => Response;
  } = {},
): Responder {
  return ({ method, path }) => {
    const { pathname } = new URL(path, "http://agent");
    const route = `${method} ${pathname.slice(ROOT.length)}`;
    if (route === "GET /parts")
      return json({ parts: data.parts ?? [], refreshing: false });
    if (route === "GET /projects") return json({ projects: [] });
    if (route === "GET /jobs") return json({ jobs: [], nextBefore: null });
    if (route === `GET /jobs/${JOB}/messages`)
      return json({ messages: data.messages ?? [] });
    if (route === `GET /jobs/${JOB}/log/raw`) return plain(data.log ?? "");
    if (route === `GET /jobs/${JOB}/log`)
      return json({
        cursor: Buffer.byteLength(data.log ?? ""),
        data: data.log ?? "",
        truncated: false,
        done: true,
      });
    if (route === `GET /jobs/${JOB}/artifact`)
      return data.artifact?.() ?? plain("report");
    if (route === `GET /projects/${PROJECT}/file`) return plain("module top;");
    if (method === "DELETE") return new Response(null, { status: 204 });
    return json({ ok: true });
  };
}

const { upstream, calls } = recordingUpstream((call) => respond(call));
let respond = agent();
const client = createClient(upstream, register);

beforeEach(() => {
  calls.length = 0;
  respond = agent();
});

function only(): RecordedCall {
  const [call] = calls;
  if (!call || calls.length !== 1)
    throw new Error(`expected one upstream call, got ${calls.length}`);
  return call;
}

const READS: [string, Record<string, unknown>, string][] = [
  ["overview", {}, "/overview"],
  ["parts", { match: "xc7" }, "/parts"],
  ["projects", {}, "/projects"],
  ["project_files", { projectId: PROJECT }, `/projects/${PROJECT}/files`],
  ["project_branches", { projectId: PROJECT }, `/projects/${PROJECT}/branches`],
  [
    "project_file",
    { projectId: PROJECT, path: "rtl/a b&c.v" },
    `/projects/${PROJECT}/file?path=rtl/a b&c.v`,
  ],
  ["job", { jobId: JOB }, `/jobs/${JOB}`],
  ["job_messages", { jobId: JOB }, `/jobs/${JOB}/messages`],
  ["job_artifacts", { jobId: JOB }, `/jobs/${JOB}/artifacts`],
  [
    "job_report",
    { jobId: JOB, path: "results/route timing.rpt" },
    `/jobs/${JOB}/artifact?path=results/route timing.rpt`,
  ],
];

const WRITES: [string, Record<string, unknown>, string, string, unknown][] = [
  ["job_cancel", { jobId: JOB }, "POST", `/jobs/${JOB}/cancel`, null],
  [
    "job_move",
    { jobId: JOB, to: "front" },
    "POST",
    `/jobs/${JOB}/move`,
    { to: "front" },
  ],
  ["job_delete", { jobId: JOB }, "DELETE", `/jobs/${JOB}`, null],
  ["queue", { paused: true }, "PUT", "/queue", { paused: true }],
  ["queue", { paused: false }, "PUT", "/queue", { paused: false }],
  ["project_create", { id: "empty" }, "POST", "/projects", { id: "empty" }],
  [
    "project_create",
    { repository: "denizlg24/blinky", ref: "main" },
    "POST",
    "/projects",
    { repository: "denizlg24/blinky", ref: "main" },
  ],
  [
    "project_update",
    { projectId: PROJECT, design: { top: "soc" } },
    "PATCH",
    `/projects/${PROJECT}`,
    { design: { top: "soc" } },
  ],
  [
    "project_pull",
    { projectId: PROJECT, ref: "v1.2" },
    "POST",
    `/projects/${PROJECT}/pull`,
    { ref: "v1.2" },
  ],
  [
    "project_delete",
    { projectId: PROJECT },
    "DELETE",
    `/projects/${PROJECT}`,
    null,
  ],
];

/** One decoded string per call, whichever way the query was escaped. */
function target(call: RecordedCall): string {
  const { pathname, searchParams } = new URL(call.url);
  const query = [...searchParams].map(([key, value]) => `${key}=${value}`);
  return pathname + (query.length > 0 ? `?${query.join("&")}` : "");
}

describe("surfaces", () => {
  const everything = createClient(upstream, undefined, {
    headers: { [MCP_TOOL_PROFILE_HEADER]: "compact" },
  });

  test("the compact surface lists forge_vivado_run and not forge_vivado", async () => {
    const names = (await everything.listTools()).map((tool) => tool.name);
    expect(names).toContain("forge_vivado_run");
    expect(names).not.toContain("forge_vivado");
  });

  test("forge_vivado is reached through the catalog", async () => {
    const result = await everything.call(MCP_CATALOG_CALL_TOOLS.read, {
      resource: "forge_vivado",
      operation: "job",
      args: { jobId: JOB },
    });
    expect(result.isError).toBeFalsy();
    expect(target(only())).toBe(`${ROOT}/jobs/${JOB}`);
  });

  test.each(["file_write", "job_submit", "job_retry"])(
    "the catalog refuses forge_vivado_run %s",
    async (operation) => {
      for (const tool of Object.values(MCP_CATALOG_CALL_TOOLS)) {
        const result = await everything.call(tool, {
          resource: "forge_vivado_run",
          operation,
          args: { jobId: JOB, projectId: PROJECT, flow: "synth" },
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
      const meta = mcpActionsMetaSchema.safeParse(
        tool._meta?.[MCP_ACTIONS_META_KEY],
      );
      for (const [name, flags] of Object.entries(meta.data ?? {}))
        actions.set(name, flags.readOnly);
    }
    const reads = [...READS.map(([name]) => name), "jobs", "job_log"].sort();
    expect(
      [...actions]
        .filter(([, readOnly]) => readOnly)
        .map(([name]) => name)
        .sort(),
    ).toEqual(reads);
    const writes = new Set([
      ...WRITES.map(([name]) => name),
      "file_write",
      "job_submit",
      "job_retry",
    ]);
    expect([...actions.keys()].sort()).toEqual([...reads, ...writes].sort());
  });
});

describe("forge_vivado routes", () => {
  test.each(READS)("%s", async (action, args, path) => {
    const result = await client.call("forge_vivado", { action, ...args });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("GET");
    expect(target(only())).toBe(ROOT + path);
  });

  test("jobs passes its filters on", async () => {
    await client.call("forge_vivado", {
      action: "jobs",
      project: PROJECT,
      status: "failed",
      flow: "impl",
      q: "a&b",
      before: "cursor",
      limit: 5,
    });
    const url = new URL(only().url);
    expect(url.pathname).toBe(`${ROOT}/jobs`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      project: PROJECT,
      status: "failed",
      flow: "impl",
      q: "a&b",
      before: "cursor",
      limit: "5",
    });
  });

  test.each(WRITES)(
    "%s %p is %s %s",
    async (action, args, method, path, body) => {
      const result = await client.call("forge_vivado", { action, ...args });
      expect(result.isError).toBeFalsy();
      expect(only().side).toBe("cloud");
      expect(only().method).toBe(method);
      expect(target(only())).toBe(ROOT + path);
      if (body !== null)
        expect(JSON.parse(only().body ?? "null")).toEqual(body);
    },
  );

  test("project_pull without a ref names none", async () => {
    await client.call("forge_vivado", {
      action: "project_pull",
      projectId: PROJECT,
    });
    expect(only().method).toBe("POST");
    expect(JSON.parse(only().body || "{}")).toEqual({});
  });

  test.each([
    [
      "a project id that climbs",
      { action: "project_files", projectId: "../x" },
    ],
    ["a job id that is no id", { action: "job", jobId: "latest" }],
    ["no job id", { action: "job_cancel" }],
    ["an unknown direction", { action: "job_move", jobId: JOB, to: "top" }],
    ["no paused", { action: "queue" }],
    ["no path", { action: "job_report", jobId: JOB }],
  ])("%s is refused before any request", async (_name, args) => {
    const result = await client.call("forge_vivado", args);
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test("the workstation's refusal is an error result", async () => {
    respond = () =>
      json({ error: { code: "CONFLICT", message: "job is running" } }, 409);
    const result = await client.call("forge_vivado", {
      action: "job_delete",
      jobId: JOB,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("job is running");
  });
});

describe("parts", () => {
  const part = (name: string): VivadoPart => ({
    name,
    family: "artix7",
    device: name.slice(0, 7),
    package: "csg324",
    speed: "-1",
  });
  const parts = [
    part("xc7a100tcsg324-1"),
    part("xc7a35tcpg236-1"),
    part("xc7z020clg400-1"),
  ];

  async function matching(match: string): Promise<string[]> {
    respond = agent({ parts });
    const result = await client.call("forge_vivado", {
      action: "parts",
      match,
    });
    return z
      .object({ parts: z.array(vivadoPartSchema) })
      .parse(result.structuredContent)
      .parts.map((entry) => entry.name);
  }

  test.each([
    ["xc7a", ["xc7a100tcsg324-1", "xc7a35tcpg236-1"]],
    ["clg400", ["xc7z020clg400-1"]],
    ["xc7a100tcsg324-1", ["xc7a100tcsg324-1"]],
    ["xcvu9p", []],
  ])("only the names containing %s", async (match, expected) => {
    expect(await matching(match)).toEqual(expected);
  });
});

describe("job_messages", () => {
  const messages = (["info", "critical", "warning", "error"] as const).map(
    (severity): VivadoMessage => ({
      severity,
      id: "Synth 8-1",
      text: `a ${severity} message`,
      file: "rtl/top.v",
      line: 3,
      count: 1,
    }),
  );

  const floors: [string | undefined, VivadoMessage["severity"][]][] = [
    ["error", ["error"]],
    ["critical", ["critical", "error"]],
    ["warning", ["critical", "error", "warning"]],
    ["info", ["critical", "error", "info", "warning"]],
    [undefined, ["critical", "error", "warning"]],
  ];
  test.each(floors)("severity %p is a floor", async (severity, expected) => {
    respond = agent({ messages });
    const result = await client.call("forge_vivado", {
      action: "job_messages",
      jobId: JOB,
      ...(severity === undefined ? {} : { severity }),
    });
    const kept = z
      .object({ messages: z.array(vivadoMessageSchema) })
      .parse(result.structuredContent).messages;
    expect(kept.map((message) => message.severity).sort()).toEqual(expected);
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

function longest(value: Record<string, unknown> | undefined): string {
  return Object.values(value ?? {})
    .filter((entry) => typeof entry === "string")
    .reduce((a, b) => (b.length > a.length ? b : a), "");
}

describe.each([
  ["job_log", {}, (text: string) => agent({ log: text })],
  [
    "job_report",
    { path: "results/route_timing.rpt" },
    (text: string) => agent({ artifact: () => plain(text) }),
  ],
])("%s", (action, args, answering) => {
  async function read(text: string) {
    respond = answering(text);
    const result = await client.call("forge_vivado", {
      action,
      jobId: JOB,
      ...args,
    });
    expect(result.isError).toBeFalsy();
    expect(only().method).toBe("GET");
    return {
      text: longest(result.structuredContent),
      truncated: result.structuredContent?.truncated,
    };
  }

  test("a short text comes whole", async () => {
    const answer = await read("WNS(ns)\n0.214\n");
    expect(answer.text).toBe("WNS(ns)\n0.214\n");
    expect(answer.truncated).not.toBe(true);
  });

  test("a text at the limit comes whole", async () => {
    const text = lines(LIMIT);
    expect(text).toHaveLength(LIMIT);
    const answer = await read(text);
    expect(answer.text === text).toBe(true);
    expect(answer.truncated).not.toBe(true);
  });

  test.each([LIMIT + 1, LIMIT * 5])(
    "of %d characters only the end comes, and says so",
    async (length) => {
      const text = lines(length);
      const answer = await read(text);
      expect(answer.truncated).toBe(true);
      expect(answer.text.length).toBeLessThanOrEqual(LIMIT);
      expect(answer.text.length).toBeGreaterThan(LIMIT / 2);
      expect(text.endsWith(answer.text)).toBe(true);
    },
  );
});

describe("job_report", () => {
  test.each([
    [
      "a bitstream",
      () =>
        new Response(new Uint8Array([0, 9, 15, 240, 255, 0, 1]), {
          headers: { "content-type": "application/octet-stream" },
        }),
    ],
    [
      "a checkpoint",
      () =>
        new Response(new Uint8Array([80, 75, 3, 4, 0, 255]), {
          headers: { "content-type": "application/octet-stream" },
        }),
    ],
  ])("%s is an error, not text", async (_name, artifact) => {
    respond = agent({ artifact });
    const result = await client.call("forge_vivado", {
      action: "job_report",
      jobId: JOB,
      path: "results/top.bit",
    });
    expect(result.isError).toBe(true);
  });

  test("a report that is not there is an error", async () => {
    respond = () =>
      json({ error: { code: "NOT_FOUND", message: "no such file" } }, 404);
    const result = await client.call("forge_vivado", {
      action: "job_report",
      jobId: JOB,
      path: "results/none.rpt",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("no such file");
  });
});

describe("forge_vivado_run", () => {
  const run = (args: Record<string, unknown>) =>
    client.call("forge_vivado_run", args);

  test("file_write puts the text itself, not JSON", async () => {
    const text = 'module top;\n  initial $display("µ\\n");\nendmodule\n';
    const result = await run({
      action: "file_write",
      projectId: PROJECT,
      path: "rtl/a b.v",
      text,
    });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("PUT");
    expect(target(only())).toBe(
      `${ROOT}/projects/${PROJECT}/file?path=rtl/a b.v`,
    );
    expect(only().body).toBe(text);
    expect(only().headers["content-type"] ?? "").not.toContain("json");
  });

  test("text that happens to be JSON is still sent as it is", async () => {
    const text = '{ "a": 1 }\n';
    await run({
      action: "file_write",
      projectId: PROJECT,
      path: "config.json",
      text,
    });
    expect(only().body).toBe(text);
  });

  test("job_submit queues the flow", async () => {
    const result = await run({
      action: "job_submit",
      projectId: PROJECT,
      flow: "impl",
      label: "try explore",
      design: { placeDirective: "Explore" },
      next: true,
      timeoutMinutes: 90,
    });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("POST");
    expect(target(only())).toBe(`${ROOT}/jobs`);
    expect(JSON.parse(only().body ?? "null")).toEqual({
      projectId: PROJECT,
      flow: "impl",
      label: "try explore",
      design: { placeDirective: "Explore" },
      next: true,
      timeoutMinutes: 90,
    });
  });

  test("job_submit with the least it needs is a valid job at the back of the queue", async () => {
    await run({ action: "job_submit", projectId: PROJECT, flow: "lint" });
    const input = createVivadoJobInputSchema.parse(
      JSON.parse(only().body ?? "null"),
    );
    expect(input).toEqual({
      projectId: PROJECT,
      flow: "lint",
      next: false,
      timeoutMinutes: 360,
    });
  });

  test("job_retry", async () => {
    const result = await run({ action: "job_retry", jobId: JOB });
    expect(result.isError).toBeFalsy();
    expect(only().side).toBe("cloud");
    expect(only().method).toBe("POST");
    expect(target(only())).toBe(`${ROOT}/jobs/${JOB}/retry`);
  });

  test.each([
    ["job_submit without a project", { action: "job_submit", flow: "synth" }],
    ["job_submit without a flow", { action: "job_submit", projectId: PROJECT }],
    [
      "job_submit with an unknown flow",
      { action: "job_submit", projectId: PROJECT, flow: "deploy" },
    ],
    [
      "file_write without a path",
      { action: "file_write", projectId: PROJECT, text: "x" },
    ],
    [
      "file_write without text",
      { action: "file_write", projectId: PROJECT, path: "top.v" },
    ],
    ["job_retry without a job", { action: "job_retry" }],
  ])("%s is refused before any request", async (_name, args) => {
    const result = await run(args);
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});
