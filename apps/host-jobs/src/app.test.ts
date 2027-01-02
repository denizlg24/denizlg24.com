import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CreateHostJobInput,
  HOST_JOB_MAX_UPLOAD_BYTES,
  hostDirectorySchema,
  hostJobListSchema,
  hostJobLogPageSchema,
  hostJobSchema,
  hostJobsErrorSchema,
  hostJobsOverviewSchema,
  hostTextFileSchema,
  hostWorkspaceCreatedSchema,
  hostWorkspaceListSchema,
} from "@repo/schemas/cloud";
import type { z } from "zod";
import { createApp } from "./app";
import { type Paths, pathsFor } from "./config";
import { Queue } from "./queue";
import { JobStore } from "./store";
import { type UnitEnd, type UnitScript, Units } from "./units";
import { Workspaces } from "./workspaces";

const TOKEN = "x".repeat(32);
const MISSING = "0".repeat(32);
const base = mkdtempSync(join(tmpdir(), "host-jobs-app-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Units that start and end when the test says so. */
class FakeUnits extends Units {
  readonly live = new Set<string>();
  readonly ends = new Map<string, UnitEnd>();

  constructor(jobsRoot: string) {
    super({
      jobsRoot,
      cgroupRoot: join(jobsRoot, "none"),
      slice: "hostjobs.slice",
      run: async () => {
        throw new Error("The fake runs nothing");
      },
    });
  }

  override async hostStopping() {
    return false;
  }
  override async start(script: UnitScript) {
    this.live.add(script.id);
  }
  override async setLimits() {}
  override async active(ids: readonly string[]) {
    return new Set(ids.filter((id) => this.live.has(id)));
  }
  override async end(id: string) {
    return this.ends.get(id) ?? null;
  }
  override async stop() {
    return "";
  }
  override async signal() {
    return "";
  }
  override async usage() {
    return null;
  }

  finish(id: string, exitCode: number) {
    this.live.delete(id);
    this.ends.set(id, {
      result: exitCode === 0 ? "success" : "exit-code",
      exitCode,
      signal: null,
      outOfMemory: false,
      cpuSeconds: 1,
      memoryPeakBytes: 1_000,
      stopped: false,
    });
  }
}

let paths: Paths;
let units: FakeUnits;
let store: JobStore;
let queue: Queue;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  paths = pathsFor({ root: mkdtempSync(join(base, "case-")) });
  for (const path of Object.values(paths)) mkdirSync(path, { recursive: true });
  units = new FakeUnits(paths.jobs);
  const log = () => {};
  const capacity = { cpus: 9, memoryGb: 26 };
  const memoryAvailable = async () => 30_000_000_000;
  store = new JobStore(paths.jobs, log);
  await store.load();
  queue = new Queue({
    store,
    units,
    workspacePath: (id) => join(paths.workspaces, id),
    workspaceExists: (id) => existsSync(join(paths.workspaces, id)),
    statePath: join(paths.meta, "queue.json"),
    capacity,
    reserve: { memoryBytes: 0, diskBytes: 0 },
    memoryAvailable,
    bootId: "boot-1",
    onFinished: () => {},
    log,
  });
  const workspaces = new Workspaces({ paths, store, queue, units, log });
  app = createApp(
    { store, queue, workspaces, capacity, memoryAvailable, log },
    { token: TOKEN, version: "1.2.3" },
  );
});

type Body = ConstructorParameters<typeof Response>[0];

const call = async (
  method: string,
  path: string,
  body?: Body,
  headers: Record<string, string> = {},
): Promise<Response> =>
  app.fetch(
    new Request(`http://host-jobs${path}`, {
      method,
      body,
      headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    }),
  );
const get = (path: string) => call("GET", path);
const send = (method: string, path: string, body: unknown = {}) =>
  call(method, path, JSON.stringify(body), {
    "content-type": "application/json",
  });

async function parsed<Schema extends z.ZodType>(
  response: Response | Promise<Response>,
  schema: Schema,
  status = 200,
): Promise<z.output<Schema>> {
  const answer = await response;
  const body: unknown = await answer.json();
  if (answer.status !== status) {
    throw new Error(`${answer.status}: ${JSON.stringify(body)}`);
  }
  return schema.parse(body);
}

async function refused(response: Response | Promise<Response>, status: number) {
  const answer = await response;
  const text = await answer.text();
  expect([answer.status, text]).toEqual([status, text]);
  return hostJobsErrorSchema.strict().parse(JSON.parse(text)).error;
}

const workspace = (id: string) =>
  parsed(send("POST", "/workspaces", { id }), hostWorkspaceCreatedSchema, 201);
const submit = (input: Partial<CreateHostJobInput> = {}) =>
  parsed(
    send("POST", "/jobs", {
      workspaceId: "proofs",
      command: "./run.sh",
      ...input,
    }),
    hostJobSchema,
    201,
  );
const job = (id: string) => parsed(get(`/jobs/${id}`), hostJobSchema);
async function ended(exitCode = 0) {
  const { id } = await submit({ front: true });
  await queue.pass();
  units.finish(id, exitCode);
  await queue.pass();
  return id;
}
const fileUrl = (path: string, more = "") =>
  `/workspaces/proofs/file?path=${encodeURIComponent(path)}${more}`;
const inWorkspace = (path: string) => join(paths.workspaces, "proofs", path);

describe("access", () => {
  test("anyone may ask for /healthz", async () => {
    const response = await app.fetch(new Request("http://host-jobs/healthz"));
    expect(response.status).toBe(200);
  });

  test.each([
    undefined,
    "",
    TOKEN,
    "Bearer",
    "Bearer ",
    `Bearer ${TOKEN.slice(1)}`,
    `Bearer ${TOKEN}x`,
    `Basic ${TOKEN}`,
  ])("401 with the authorization %p", async (authorization) => {
    await workspace("proofs");
    for (const [method, path] of [
      ["GET", "/overview"],
      ["PUT", "/queue"],
      ["GET", "/jobs"],
      ["POST", "/jobs"],
      ["GET", `/jobs/${MISSING}/log/raw`],
      ["GET", "/workspaces"],
      ["DELETE", "/workspaces/proofs"],
      ["GET", "/workspaces/proofs/file?path=x"],
      ["GET", "/nothing/here"],
    ] as const) {
      const response = await app.fetch(
        new Request(`http://host-jobs${path}`, {
          method,
          headers: authorization === undefined ? {} : { authorization },
        }),
      );
      await refused(response, 401);
    }
    expect(existsSync(inWorkspace(""))).toBe(true);
  });

  test("an unknown route is a 404 in the same shape", async () => {
    await refused(get("/nothing"), 404);
  });
});

describe("overview and queue", () => {
  test("counts jobs and what they reserve", async () => {
    await workspace("proofs");
    await submit({ cpus: 5, memoryGb: 10 });
    await queue.pass();
    await submit({ cpus: 5, memoryGb: 10 });
    await submit({ cpus: 1, memoryGb: 1 });
    const overview = await parsed(get("/overview"), hostJobsOverviewSchema);
    expect(overview).toMatchObject({
      version: "1.2.3",
      paused: false,
      running: 1,
      queued: 2,
      cpus: { total: 9, reserved: 5 },
      memoryGb: { total: 26, reserved: 10 },
      hostMemoryAvailableBytes: 30_000_000_000,
    });
    expect(overview.disk.totalBytes).toBeGreaterThan(0);
    expect(overview.disk.freeBytes).toBeLessThanOrEqual(
      overview.disk.totalBytes,
    );
  });

  test("pauses and continues the queue", async () => {
    for (const paused of [true, false]) {
      const response = await send("PUT", "/queue", { paused });
      expect(response.ok).toBe(true);
      expect(await parsed(get("/overview"), hostJobsOverviewSchema)).toEqual(
        expect.objectContaining({ paused }),
      );
    }
    await refused(send("PUT", "/queue", { paused: "yes" }), 400);
  });
});

describe("jobs", () => {
  beforeEach(() => workspace("proofs"));

  test("creates a job and returns it", async () => {
    const created = await submit({ label: "  first  ", cpus: 2 });
    expect(created).toMatchObject({
      workspaceId: "proofs",
      command: "./run.sh",
      label: "first",
      cpus: 2,
      memoryGb: 8,
      status: "queued",
      position: 1,
    });
    expect(await job(created.id)).toEqual(created);
  });

  test.each([
    ["no command", { workspaceId: "proofs" }],
    ["a blank command", { workspaceId: "proofs", command: "  " }],
    ["a zero byte", { workspaceId: "proofs", command: "a\0b" }],
    ["no cores", { workspaceId: "proofs", command: "x", cpus: 0 }],
    ["half a core", { workspaceId: "proofs", command: "x", cpus: 1.5 }],
    ["a path as workspace", { workspaceId: "../x", command: "x" }],
    [
      "a rule without a total",
      {
        workspaceId: "proofs",
        command: "x",
        progressRule: { template: "layer {done}" },
      },
    ],
    [
      "a key it does not know",
      { workspaceId: "proofs", command: "x", memory: 16 },
    ],
    [
      "the internal clone",
      { workspaceId: "proofs", command: "x", clone: true },
    ],
    ["no object", ["x"]],
  ])("400 on %s", async (_, body) => {
    await refused(send("POST", "/jobs", body), 400);
    expect(store.list()).toEqual([]);
  });

  test("400 on a body that is not JSON", async () => {
    const headers = { "content-type": "application/json" };
    await refused(call("POST", "/jobs", "{", headers), 400);
    await refused(call("POST", "/jobs", undefined, headers), 400);
  });

  test("404 for an unknown workspace, 422 beyond the capacity", async () => {
    await refused(
      send("POST", "/jobs", { workspaceId: "none", command: "x" }),
      404,
    );
    await refused(
      send("POST", "/jobs", { workspaceId: "proofs", command: "x", cpus: 10 }),
      422,
    );
  });

  test("lists with filters, pages and the total of what matches", async () => {
    await workspace("other");
    const done = await ended(0);
    const failed = await ended(1);
    await queue.setPaused(true);
    const a = (await submit()).id;
    const b = (await submit({ workspaceId: "other" })).id;
    const c = (await submit()).id;
    const list = async (query: string) => {
      const { jobs, total } = await parsed(
        get(`/jobs${query}`),
        hostJobListSchema,
      );
      return { ids: jobs.map(({ id }) => id), total };
    };
    const all = [a, b, c, failed, done];
    expect(await list("")).toEqual({ ids: all, total: 5 });
    expect(await list("?limit=2")).toEqual({ ids: [a, b], total: 5 });
    expect(await list("?limit=2&offset=2")).toEqual({
      ids: [c, failed],
      total: 5,
    });
    expect(await list("?offset=5")).toEqual({ ids: [], total: 5 });
    expect(await list("?status=queued")).toEqual({ ids: [a, b, c], total: 3 });
    expect(await list("?status=failed")).toEqual({ ids: [failed], total: 1 });
    expect(await list("?workspaceId=other")).toEqual({ ids: [b], total: 1 });
    expect(
      await list("?workspaceId=proofs&status=queued&limit=1&offset=1"),
    ).toEqual({ ids: [c], total: 2 });
  });

  test.each([
    "limit=0",
    "limit=201",
    "limit=x",
    "offset=-1",
    "status=done",
    "workspaceId=..",
  ])("400 on a list with %s", async (query) => {
    await refused(get(`/jobs?${query}`), 400);
  });

  test("404 for an unknown job", async () => {
    await refused(get(`/jobs/${MISSING}`), 404);
    await refused(send("PATCH", `/jobs/${MISSING}`, { label: "x" }), 404);
    await refused(call("DELETE", `/jobs/${MISSING}`), 404);
    await refused(send("POST", `/jobs/${MISSING}/cancel`), 404);
    await refused(send("POST", `/jobs/${MISSING}/retry`), 404);
    await refused(get(`/jobs/${MISSING}/log`), 404);
    await refused(get(`/jobs/${MISSING}/log/raw`), 404);
  });

  test("an id of another form never gets to a file", async () => {
    for (const id of ["..", "%2e%2e%2fmeta", "abc", "A".repeat(32)]) {
      expect((await get(`/jobs/${id}/log/raw`)).status).toBeWithin(400, 405);
    }
  });

  test("changes a job", async () => {
    const { id } = await submit({ label: "old" });
    const changed = await parsed(
      send("PATCH", `/jobs/${id}`, { label: null, weight: 300 }),
      hostJobSchema,
    );
    expect(changed).toMatchObject({ label: null, weight: 300, cpus: 4 });
    expect(await job(id)).toEqual(changed);
    await refused(send("PATCH", `/jobs/${id}`, { cpus: 0 }), 400);
    await refused(send("PATCH", `/jobs/${id}`, { label: "x", cpu: 2 }), 400);
    await refused(send("PATCH", `/jobs/${id}`, { command: "x" }), 400);
    expect(await job(id)).toEqual(changed);
    await refused(send("PATCH", `/jobs/${id}`, { cpus: 10 }), 422);
    await refused(send("PATCH", `/jobs/${await ended()}`, { cpus: 1 }), 409);
  });

  test("cancels a queued job", async () => {
    const { id } = await submit();
    await parsed(send("POST", `/jobs/${id}/cancel`), hostJobSchema);
    expect((await job(id)).status).toBe("cancelled");
  });

  test("retries an ended job", async () => {
    const id = await ended(1);
    const response = await send("POST", `/jobs/${id}/retry`);
    expect(response.ok).toBe(true);
    const again = hostJobSchema.parse(await response.json());
    expect(again).toMatchObject({ status: "queued", retryOf: id });
    expect(again.id).not.toBe(id);
    await refused(send("POST", `/jobs/${again.id}/retry`), 409);
  });

  test("moves a queued job", async () => {
    const a = await submit();
    const b = await submit();
    const response = await send("POST", `/jobs/${b.id}/move`, { to: "front" });
    expect(response.ok).toBe(true);
    expect((await job(b.id)).position).toBe(1);
    expect((await job(a.id)).position).toBe(2);
    await refused(send("POST", `/jobs/${b.id}/move`, { to: "top" }), 400);
    await refused(
      send("POST", `/jobs/${await ended()}/move`, { to: "up" }),
      409,
    );
  });

  test("signals a running job", async () => {
    const { id } = await submit();
    await refused(send("POST", `/jobs/${id}/signal`, { signal: "pause" }), 409);
    await queue.pass();
    const paused = await send("POST", `/jobs/${id}/signal`, {
      signal: "pause",
    });
    expect(paused.ok).toBe(true);
    expect((await job(id)).paused).toBe(true);
    await refused(send("POST", `/jobs/${id}/signal`, { signal: "KILL" }), 400);
  });

  test("refuses input that is invalid or for a job without a terminal", async () => {
    const { id } = await submit();
    await queue.pass();
    await refused(send("POST", `/jobs/${id}/input`, { data: "" }), 400);
    await refused(send("POST", `/jobs/${id}/input`, { data: "x" }), 409);
  });

  test("deletes an ended job only", async () => {
    const { id } = await submit();
    await refused(call("DELETE", `/jobs/${id}`), 409);
    const gone = await ended();
    const response = await call("DELETE", `/jobs/${gone}`);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    await refused(get(`/jobs/${gone}`), 404);
  });
});

describe("logs", () => {
  const LOG = "olá\nmundo\n";
  let id: string;
  beforeEach(async () => {
    await workspace("proofs");
    id = await ended();
    writeFileSync(join(store.directory(id), "log"), LOG);
  });

  test("returns pages that go on from the cursor", async () => {
    expect(await parsed(get(`/jobs/${id}/log`), hostJobLogPageSchema)).toEqual({
      cursor: 11,
      data: LOG,
      truncated: false,
      done: true,
    });
    expect(
      await parsed(get(`/jobs/${id}/log?after=5&wait=1`), hostJobLogPageSchema),
    ).toMatchObject({ cursor: 11, data: "mundo\n", done: true });
    await refused(get(`/jobs/${id}/log?after=-1`), 400);
    await refused(get(`/jobs/${id}/log?after=x`), 400);
  });

  test("a job that has not started has an empty log", async () => {
    const waiting = await submit();
    expect(
      await parsed(get(`/jobs/${waiting.id}/log`), hostJobLogPageSchema),
    ).toEqual({ cursor: 0, data: "", truncated: false, done: false });
  });

  test("returns the whole log as it is", async () => {
    const response = await get(`/jobs/${id}/log/raw`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(LOG);
  });
});

describe("workspaces", () => {
  const list = async () =>
    (await parsed(get("/workspaces"), hostWorkspaceListSchema)).workspaces;

  test("creates an empty one", async () => {
    const created = await workspace("proofs");
    expect(created).toMatchObject({
      workspace: { id: "proofs", activeJobs: 0, lastJob: null },
      cloneJob: null,
    });
    expect(
      (await parsed(get("/workspaces/proofs/files"), hostDirectorySchema))
        .entries,
    ).toEqual([]);
  });

  test("409 EXISTS for a name that is taken, whose files stay", async () => {
    await workspace("proofs");
    writeFileSync(inWorkspace("kept"), "x");
    const error = await refused(
      send("POST", "/workspaces", { id: "proofs" }),
      409,
    );
    expect(error.code).toBe("EXISTS");
    expect(existsSync(inWorkspace("kept"))).toBe(true);
  });

  test("clones a repository with a job ahead of the others", async () => {
    await workspace("proofs");
    await queue.setPaused(true);
    const other = await submit();
    const repository = "https://github.com/example/repo.git";
    const { cloneJob } = await parsed(
      send("POST", "/workspaces", { id: "cloned", repository }),
      hostWorkspaceCreatedSchema,
      201,
    );
    expect(cloneJob).toMatchObject({
      workspaceId: "cloned",
      status: "queued",
      position: 1,
    });
    expect(cloneJob?.command).toContain(repository);
    expect((await job(other.id)).position).toBe(2);
  });

  test("a job waits until its workspace is cloned", async () => {
    const { cloneJob } = await parsed(
      send("POST", "/workspaces", {
        id: "proofs",
        repository: "https://github.com/example/repo",
      }),
      hostWorkspaceCreatedSchema,
      201,
    );
    if (!cloneJob) throw new Error("No clone job");
    const { id } = await submit({ cpus: 1, memoryGb: 1 });
    await queue.pass();
    await queue.pass();
    expect((await job(cloneJob.id)).status).toBe("running");
    expect(await job(id)).toMatchObject({
      status: "queued",
      position: 1,
      waitingFor: "clone",
    });
    units.finish(cloneJob.id, 0);
    await queue.pass();
    await queue.pass();
    expect((await job(id)).status).toBe("running");
  });

  test.each([
    "http://github.com/example/repo.git",
    "https://user:secret@github.com/example/repo.git",
    "https://user@github.com/example/repo.git",
    "ssh://git@github.com/example/repo.git",
    "file:///etc",
    "--upload-pack=x",
    "https://example.com/'; rm -rf ~; '",
    "https://example.com/a b",
    " https://example.com/repo",
    "https://example.com/repo ",
    "https://example.com/repo\n",
    "https://example.com/\trepo",
    "https://example.com/a\u00a0b",
    "https:example.com/repo",
    "https://",
    "example.com/repo",
    "",
  ])("400 for the repository %p", async (repository) => {
    await refused(
      send("POST", "/workspaces", { id: "cloned", repository }),
      400,
    );
    expect(await list()).toEqual([]);
    expect(store.list()).toEqual([]);
  });

  test.each(["", "..", ".hidden", "a/b", "a b", "a".repeat(101)])(
    "400 for the name %p",
    async (id) => {
      await refused(send("POST", "/workspaces", { id }), 400);
    },
  );

  test("lists them with their jobs", async () => {
    await workspace("proofs");
    await workspace("idle");
    const done = await ended();
    await submit();
    const last = await submit();
    const all = await list();
    expect(all.map(({ id }) => id).sort()).toEqual(["idle", "proofs"]);
    const proofs = all.find(({ id }) => id === "proofs");
    expect(proofs?.activeJobs).toBe(2);
    expect(proofs?.lastJob?.id).not.toBe(done);
    expect(last.status).toBe("queued");
    expect(all.find(({ id }) => id === "idle")).toMatchObject({
      activeJobs: 0,
      lastJob: null,
    });
  });

  test("is deleted only without active jobs", async () => {
    await workspace("proofs");
    writeFileSync(inWorkspace("file"), "x");
    const { id } = await submit();
    await refused(call("DELETE", "/workspaces/proofs"), 409);
    await queue.pass();
    await refused(call("DELETE", "/workspaces/proofs"), 409);
    expect(existsSync(inWorkspace("file"))).toBe(true);
    units.finish(id, 0);
    await queue.pass();
    expect((await call("DELETE", "/workspaces/proofs")).ok).toBe(true);
    expect(await list()).toEqual([]);
    await refused(get("/workspaces/proofs/files"), 404);
    await refused(call("DELETE", "/workspaces/proofs"), 404);
  });

  test("is a real directory, not a link or a file", async () => {
    await workspace("proofs");
    writeFileSync(inWorkspace("kept"), "x");
    symlinkSync(paths.meta, join(paths.workspaces, "far"));
    symlinkSync(inWorkspace(""), join(paths.workspaces, "near"));
    writeFileSync(join(paths.workspaces, "file"), "x");
    writeFileSync(join(paths.meta, "kept"), "x");
    expect((await list()).map(({ id }) => id)).toEqual(["proofs"]);
    for (const id of ["far", "near", "file"]) {
      await refused(get(`/workspaces/${id}/files`), 404);
      await refused(get(`/workspaces/${id}/text?path=kept`), 404);
      await refused(get(`/workspaces/${id}/file?path=kept`), 404);
      await refused(call("PUT", `/workspaces/${id}/file?path=new`, "x"), 404);
      await refused(call("DELETE", `/workspaces/${id}/file?path=kept`), 404);
      await refused(call("DELETE", `/workspaces/${id}`), 404);
    }
    expect(readdirSync(paths.meta)).toEqual(["kept"]);
    expect(readdirSync(inWorkspace(""))).toEqual(["kept"]);
  });

  test("a name is free again after it was deleted", async () => {
    await workspace("proofs");
    writeFileSync(inWorkspace("old"), "x");
    expect((await call("DELETE", "/workspaces/proofs")).ok).toBe(true);
    await workspace("proofs");
    expect(existsSync(inWorkspace("old"))).toBe(false);
  });
});

describe("workspace files", () => {
  beforeEach(() => workspace("proofs"));

  test("lists a directory and reads text", async () => {
    mkdirSync(inWorkspace("out"));
    writeFileSync(inWorkspace("out/log.txt"), "olá\n");
    const root = await parsed(
      get("/workspaces/proofs/files"),
      hostDirectorySchema,
    );
    expect(root).toMatchObject({
      path: "",
      entries: [{ name: "out", kind: "directory" }],
    });
    const out = await parsed(
      get("/workspaces/proofs/files?path=out"),
      hostDirectorySchema,
    );
    expect(out).toMatchObject({
      path: "out",
      entries: [{ name: "log.txt", kind: "file", bytes: 5 }],
    });
    expect(
      await parsed(
        get("/workspaces/proofs/text?path=out%2Flog.txt"),
        hostTextFileSchema,
      ),
    ).toMatchObject({
      path: "out/log.txt",
      data: "olá\n",
      bytes: 5,
      truncated: false,
    });
  });

  test("415 for text of a binary file", async () => {
    writeFileSync(inWorkspace("blob"), Uint8Array.of(0, 1, 2));
    await refused(get("/workspaces/proofs/text?path=blob"), 415);
  });

  test("binary content survives PUT and GET", async () => {
    const content = Uint8Array.from({ length: 3_000_000 }, (_, i) => i % 256);
    const url = fileUrl("new folder/ü #1?.bin");
    expect((await call("PUT", url, content)).ok).toBe(true);
    const response = await get(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("3000000");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const got = new Uint8Array(await response.arrayBuffer());
    expect(Buffer.from(got).equals(content)).toBe(true);
  });

  test("takes uploads up to the limit", async () => {
    const content = new Uint8Array(HOST_JOB_MAX_UPLOAD_BYTES);
    expect((await call("PUT", fileUrl("big"), content)).ok).toBe(true);
    expect(statSync(inWorkspace("big")).size).toBe(104_857_600);
  });

  test.each<[string, () => Body]>([
    ["at once", () => new Uint8Array(HOST_JOB_MAX_UPLOAD_BYTES + 1)],
    [
      "in pieces of no stated length",
      () => {
        let left = 101;
        return new ReadableStream<Uint8Array>({
          pull(controller) {
            if (left-- > 0) controller.enqueue(new Uint8Array(1_024 ** 2));
            else controller.close();
          },
        });
      },
    ],
  ])("413 beyond the limit %s, and nothing is left", async (_, body) => {
    writeFileSync(inWorkspace("old"), "old");
    await refused(call("PUT", fileUrl("new"), body()), 413);
    await refused(call("PUT", fileUrl("old"), body()), 413);
    expect(readdirSync(inWorkspace(""))).toEqual(["old"]);
    expect(readFileSync(inWorkspace("old"), "utf8")).toBe("old");
  });

  test("an empty file works both ways", async () => {
    const url = fileUrl("empty");
    expect((await call("PUT", url)).ok).toBe(true);
    const response = await get(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("0");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  test("shows an image inline unless it is downloaded", async () => {
    const image = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10);
    writeFileSync(inWorkspace("plot.png"), image);
    const shown = await get(fileUrl("plot.png"));
    expect(shown.headers.get("content-type")).toStartWith("image/png");
    expect(shown.headers.get("content-disposition") ?? "inline").toStartWith(
      "inline",
    );
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shown.headers.get("content-length")).toBe("8");
    const saved = await get(fileUrl("plot.png", "&download=1"));
    expect(saved.headers.get("content-disposition")).toStartWith("attachment");
    expect(new Uint8Array(await saved.arrayBuffer())).toEqual(image);
  });

  test.each(["page.html", "page.HTML", "code.js", "doc.pdf", "data", "x.xml"])(
    "never shows %s in the browser",
    async (name) => {
      writeFileSync(inWorkspace(name), "<script>alert(1)</script>");
      const { headers } = await get(fileUrl(name));
      expect(headers.get("content-disposition")).toStartWith("attachment");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("content-length")).toBe("25");
    },
  );

  test.each(['quo"te.txt', "ü 漢字 🚀.txt", "semi;colon.txt", "100%.txt"])(
    "sends the file %s",
    async (name) => {
      writeFileSync(inWorkspace(name), "x");
      const response = await get(fileUrl(name));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("x");
    },
  );

  test("deletes a file, and no directory", async () => {
    writeFileSync(inWorkspace("file"), "x");
    mkdirSync(inWorkspace("folder"));
    expect((await call("DELETE", fileUrl("file"))).ok).toBe(true);
    expect(existsSync(inWorkspace("file"))).toBe(false);
    await refused(call("DELETE", fileUrl("file")), 404);
    await refused(call("DELETE", fileUrl("folder")), 409);
  });

  test("404 for what is not there", async () => {
    await refused(get(fileUrl("none")), 404);
    await refused(get("/workspaces/proofs/text?path=none"), 404);
    await refused(get("/workspaces/proofs/files?path=none"), 404);
    await refused(get("/workspaces/none/files"), 404);
    await refused(call("PUT", "/workspaces/none/file?path=x", "x"), 404);
  });

  test.each(["../other", "a/../../other", "..", "/etc/hosts", "a\nb"])(
    "400 for the path %p",
    async (path) => {
      const query = encodeURIComponent(path);
      await refused(get(`/workspaces/proofs/files?path=${query}`), 400);
      await refused(get(`/workspaces/proofs/text?path=${query}`), 400);
      await refused(get(fileUrl(path)), 400);
      await refused(call("PUT", fileUrl(path), "x"), 400);
      await refused(call("DELETE", fileUrl(path)), 400);
    },
  );

  test("400 for a file without a path", async () => {
    await refused(get("/workspaces/proofs/file"), 400);
    await refused(call("PUT", "/workspaces/proofs/file", "x"), 400);
    await refused(call("DELETE", "/workspaces/proofs/file"), 400);
  });

  test("a link does not lead out of the workspace", async () => {
    const secret = join(paths.meta, "secret");
    writeFileSync(secret, "secret");
    symlinkSync(secret, inWorkspace("file"));
    symlinkSync(paths.meta, inWorkspace("folder"));
    for (const response of [
      await get(fileUrl("file")),
      await get(fileUrl("folder/secret")),
      await get("/workspaces/proofs/text?path=file"),
      await get("/workspaces/proofs/files?path=folder"),
      await call("PUT", fileUrl("folder/new"), "planted"),
      await call("DELETE", fileUrl("folder/secret")),
    ]) {
      expect(response.status).toBeWithin(400, 500);
      expect(await response.text()).not.toContain('"secret"');
    }
    expect(readFileSync(secret, "utf8")).toBe("secret");
    expect(existsSync(join(paths.meta, "new"))).toBe(false);
  });
});

test("an entry of the trash that stays does not keep the others", async () => {
  const stuck = join(paths.trash, "b-stuck");
  for (const name of ["a", "b-stuck", "c"]) {
    mkdirSync(join(paths.trash, name, "folder"), { recursive: true });
    writeFileSync(join(paths.trash, name, "folder", "file"), "x");
  }
  // Its folder takes no change, so nobody but root can empty it.
  chmodSync(join(stuck, "folder"), 0o500);
  const logged: string[] = [];
  const workspaces = new Workspaces({
    paths,
    store,
    queue,
    units: {
      active: async () => new Set<string>(),
      start: async ({ cwd, command }) => {
        await Bun.spawn(["bash", "-c", command], {
          cwd,
          stdout: "ignore",
          stderr: "ignore",
        }).exited;
      },
    },
    log: (message) => void logged.push(message),
  });
  try {
    await workspaces.emptyTrash();
    expect(readdirSync(paths.trash)).toEqual(["b-stuck"]);
    expect(logged.length).toBeGreaterThan(0);
  } finally {
    chmodSync(join(stuck, "folder"), 0o700);
  }
});

test("a job from upload to result", async () => {
  await workspace("proofs");
  expect((await call("PUT", fileUrl("run.sh"), "echo 1\n")).ok).toBe(true);
  const { id } = await submit({
    command: "bash run.sh",
    progressRule: { template: "layer {done}", total: 4 },
  });
  await queue.pass();
  expect(await job(id)).toMatchObject({ status: "running", attempts: 1 });
  writeFileSync(join(store.directory(id), "log"), "layer 1\nlayer 4\n");
  writeFileSync(inWorkspace("result.txt"), "1\n");
  units.finish(id, 0);
  await queue.pass();
  expect(await job(id)).toMatchObject({
    status: "succeeded",
    exitCode: 0,
    progress: { done: 4, total: 4 },
  });
  const log = await parsed(
    get(`/jobs/${id}/log?after=0&wait=1`),
    hostJobLogPageSchema,
  );
  expect(log).toMatchObject({ data: "layer 1\nlayer 4\n", done: true });
  expect(await (await get(fileUrl("result.txt"))).text()).toBe("1\n");
  const { workspaces } = await parsed(
    get("/workspaces"),
    hostWorkspaceListSchema,
  );
  expect(workspaces).toMatchObject([
    { id: "proofs", activeJobs: 0, lastJob: { id, status: "succeeded" } },
  ]);
});
