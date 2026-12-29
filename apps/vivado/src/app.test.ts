import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type VivadoJobStatus,
  vivadoErrorSchema,
  vivadoJobListSchema,
  vivadoJobSchema,
  vivadoLogPageSchema,
  vivadoTerminalSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { createApp, createShellApp, type Services } from "./app";
import { configFromEnv, pathsFor } from "./config";
import { Containers } from "./containers";
import type { Exec } from "./exec";
import { Git } from "./git";
import { Jobs } from "./jobs";
import { Workstation } from "./overview";
import { Parts } from "./parts";
import { Projects } from "./projects";
import { Queue } from "./queue";
import { JobStore } from "./store";
import { Terminals } from "./terminals";
import { FakeTmux } from "./terminals.test-util";

const base = mkdtempSync(join(tmpdir(), "vivado-app-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TOKEN = "correct-horse-battery-staple-0123456789";
const JOB = "a".repeat(32);
const MISSING = "0".repeat(32);

type Built = Services & {
  directory: string;
  projectRoot: string;
  tmux: FakeTmux;
};

/**
 * The real services on an empty directory, with every host command refused
 * but those for terminals.
 */
function build(): Built {
  const root = mkdtempSync(join(base, "root-"));
  const run: Exec = async () => ({ code: 1, stdout: "", stderr: "refused" });
  const log = () => {};
  const config = {
    ...configFromEnv({ VIVADO_TOKEN: TOKEN }),
    root,
    toolsRoot: join(root, "tools"),
    cgroupRoot: join(root, "cgroup"),
    reserveBytes: 0,
  };
  const paths = pathsFor(config);
  for (const path of Object.values(paths)) mkdirSync(path, { recursive: true });
  const containers = new Containers(config, paths, run);
  const store = new JobStore(paths.jobs, log);
  const queue = new Queue({
    store,
    containers,
    statePath: join(paths.meta, "queue.json"),
    ready: async () => false,
    onFinished: () => {},
    log,
  });
  const git = new Git(containers, run);
  const projects = new Projects({
    root: paths.projects,
    metaRoot: paths.meta,
    git,
    jobs: store,
    containers,
    log,
  });
  const jobs = new Jobs({ store, queue, projects, reserveBytes: 0 });
  const tmux = new FakeTmux();
  return {
    tmux,
    projectRoot: paths.projects,
    store,
    queue,
    jobs,
    projects,
    git,
    parts: new Parts({
      path: join(paths.meta, "parts.json"),
      version: () => null,
      containers,
      log,
    }),
    terminals: new Terminals({
      containers: tmux.containers,
      run: tmux.run,
      statePath: join(paths.meta, "terminals.json"),
      tclWork: paths.tclWork,
      snapshot: async (id, destination) => {
        cpSync(join(paths.projects, id), destination, { recursive: true });
      },
      idleMs: 1_000,
      log,
    }),
    workstation: new Workstation({
      config,
      paths,
      store,
      queue,
      jobs,
      containers,
    }),
    log,
    directory: join(paths.jobs, JOB),
  };
}

async function submit(services: Built) {
  mkdirSync(join(services.directory, "work"), { recursive: true });
  writeFileSync(join(services.directory, "log"), "INFO: [A 1-1] olá\n");
  writeFileSync(
    join(services.directory, "state.json"),
    JSON.stringify({
      id: JOB,
      argv: ["-mode", "batch"],
      status: "queued",
      created: 1_798_000_000,
    }),
  );
  await services.store.refresh();
}

let services = build();
beforeEach(() => {
  services = build();
});
const authorized = { headers: { authorization: `Bearer ${TOKEN}` } };

/** What a tar holds, read by tar itself: path to text. */
function unpack(archive: ArrayBuffer): Record<string, string> {
  const bytes = new Uint8Array(archive);
  expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
  const directory = mkdtempSync(join(base, "unpack-"));
  const { exitCode } = Bun.spawnSync(["tar", "-xzf", "-", "-C", directory], {
    stdin: bytes,
  });
  expect(exitCode).toBe(0);
  const files: Record<string, string> = {};
  for (const path of new Bun.Glob("**/*").scanSync({
    cwd: directory,
    dot: true,
  }))
    files[path] = readFileSync(join(directory, path), "utf8");
  return files;
}

/** Never lets a blocked open() hang the run: it reports it instead. */
async function promptly(
  response: Response | Promise<Response>,
  pipe: string,
): Promise<Response> {
  const answer = await Promise.race([response, Bun.sleep(3_000)]);
  if (answer) return answer;
  Bun.spawnSync(["sh", "-c", `: <> "${pipe}"`]);
  throw new Error("blocked on a pipe");
}

const app = () => createApp(services, { token: TOKEN, version: "1.2.3" });

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status);
  const { error } = vivadoErrorSchema.parse(await response.json());
  expect(error.code).not.toBe("");
  expect(error.message).not.toBe("");
}

describe("createApp", () => {
  test("/healthz is open", async () => {
    expect((await app().request("/healthz")).status).toBe(200);
  });

  test.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["no token", "Bearer "],
    ["another token", `Bearer ${"x".repeat(TOKEN.length)}`],
    ["the start of the token", `Bearer ${TOKEN.slice(0, -1)}`],
    ["the token and more", `Bearer ${TOKEN}x`],
    ["the token without a scheme", TOKEN],
    ["another scheme", `Basic ${TOKEN}`],
  ])("%s is refused", async (_name, authorization) => {
    const headers: Record<string, string> =
      authorization === undefined ? {} : { authorization };
    await expectError(await app().request("/jobs", { headers }), 401);
  });

  test.each([
    ["GET", "/"],
    ["GET", "/overview"],
    ["GET", "/projects"],
    ["GET", "/parts"],
    ["GET", "/terminals"],
    ["GET", "/nothing/here"],
    ["GET", "/healthz/more"],
    ["GET", `/jobs/${JOB}`],
    ["GET", `/jobs/${JOB}/log`],
    ["POST", "/jobs"],
    ["POST", `/jobs/${JOB}/cancel`],
    ["DELETE", `/jobs/${JOB}`],
  ])("%s %s needs the token", async (method, path) => {
    await expectError(await app().request(path, { method }), 401);
  });

  test("the token opens the jobs", async () => {
    const response = await app().request("/jobs", authorized);
    expect(response.status).toBe(200);
    expect(vivadoJobListSchema.parse(await response.json())).toEqual({
      jobs: [],
      nextBefore: null,
    });
  });

  test("an unknown path is 404", async () => {
    await expectError(await app().request("/nothing/here", authorized), 404);
  });

  test("an unknown job is 404", async () => {
    await expectError(await app().request(`/jobs/${MISSING}`, authorized), 404);
  });

  test.each(["{}", "not json", ""])(
    "creating a job from %p is refused",
    async (body) => {
      const response = await app().request("/jobs", {
        method: "POST",
        headers: {
          ...authorized.headers,
          "content-type": "application/json",
        },
        body,
      });
      expect([400, 422]).toContain(response.status);
      vivadoErrorSchema.parse(await response.json());
    },
  );
});

describe("createShellApp", () => {
  const shell = () => createShellApp(services);

  test("lists and reads jobs without a token", async () => {
    await submit(services);
    const list = await shell().request("/jobs");
    expect(list.status).toBe(200);
    const { jobs } = vivadoJobListSchema.parse(await list.json());
    expect(jobs.map((job) => job.id)).toEqual([JOB]);
    const one = await shell().request(`/jobs/${JOB}`);
    expect(vivadoJobSchema.parse(await one.json()).id).toBe(JOB);
  });

  test("reads a job's log", async () => {
    await submit(services);
    const response = await shell().request(`/jobs/${JOB}/log`);
    expect(response.status).toBe(200);
    expect(vivadoLogPageSchema.parse(await response.json()).data).toBe(
      "INFO: [A 1-1] olá\n",
    );
  });

  test("cancels a job", async () => {
    await submit(services);
    const response = await shell().request(`/jobs/${JOB}/cancel`, {
      method: "POST",
    });
    expect(response.ok).toBe(true);
    expect(services.store.get(JOB)?.status).toBe("cancelled");
  });

  test("has a route to create a job, which checks its input", async () => {
    const response = await shell().request("/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect([400, 422]).toContain(response.status);
  });

  test("cannot delete a job", async () => {
    await submit(services);
    const response = await shell().request(`/jobs/${JOB}`, {
      method: "DELETE",
    });
    expect([404, 405]).toContain(response.status);
    expect(existsSync(services.directory)).toBe(true);
    expect(services.store.get(JOB)?.status).toBe("queued");
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/projects"],
    ["POST", "/projects"],
    ["GET", "/parts"],
    ["GET", "/terminals"],
    ["POST", "/terminals"],
    ["PATCH", "/queue"],
    ["POST", `/jobs/${JOB}/move`],
    ["POST", `/jobs/${JOB}/retry`],
  ])("does not serve %s %s", async (method, path) => {
    await submit(services);
    expect((await shell().request(path, { method })).status).toBe(404);
  });
});

describe("archives and consoles in the shell", () => {
  const shell = () => createShellApp(services);
  const archive = (id: string) => shell().request(`/jobs/${id}/archive`);

  async function finish(status: VivadoJobStatus = "succeeded") {
    await submit(services);
    await services.store.update(JOB, { status });
  }
  function result(path: string, text: string) {
    const full = join(services.directory, "work", path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, text);
  }

  test.each(["queued", "running"] as const)(
    "a %s job has no archive yet",
    async (status) => {
      await finish(status);
      result("results/timing.rpt", "x");
      await expectError(await archive(JOB), 409);
    },
  );

  test("a job without files has none to give", async () => {
    await finish();
    await expectError(await archive(JOB), 404);
  });

  test("an unknown job is 404", async () => {
    await expectError(await archive(MISSING), 404);
  });

  test.each(["succeeded", "failed"] as const)(
    "a %s job's files come as a gzipped tar",
    async (status) => {
      await finish(status);
      result("results/timing.rpt", "WNS 0.214\n");
      result("results/a b/top.bit", "bits");
      const response = await archive(JOB);
      expect(response.status).toBe(200);
      const files = unpack(await response.arrayBuffer());
      const named = (name: string) =>
        Object.entries(files).find(([path]) => path.endsWith(name))?.[1];
      expect(named("timing.rpt")).toBe("WNS 0.214\n");
      expect(named("a b/top.bit")).toBe("bits");
    },
  );

  test("a link out of the job does not carry a host file along", async () => {
    await finish();
    const secret = join(services.directory, "../../secret.txt");
    writeFileSync(secret, "host secret");
    result("results/timing.rpt", "x");
    symlinkSync(secret, join(services.directory, "work/results/leak.rpt"));
    const files = unpack(await (await archive(JOB)).arrayBuffer());
    // Read through the unpacked link too: the secret itself must go first.
    expect(JSON.stringify(Object.keys(files))).toContain("timing.rpt");
    const carried = Object.entries(files).filter(([path]) =>
      path.endsWith("leak.rpt"),
    );
    expect(carried).toEqual([]);
  });

  async function consoles() {
    mkdirSync(join(services.projectRoot, "p1/rtl"), { recursive: true });
    writeFileSync(join(services.projectRoot, "p1/rtl/top.v"), "module top;");
    await services.terminals.start();
    const tcl = await services.terminals.create(
      { kind: "tcl", projectId: "p1" },
      null,
    );
    const bash = await services.terminals.create(
      { kind: "shell", projectId: "p1" },
      null,
    );
    services.terminals.stop();
    return { tcl, bash };
  }

  test("lists Tcl consoles and no shells", async () => {
    const { tcl } = await consoles();
    const response = await shell().request("/consoles");
    expect(response.status).toBe(200);
    const body = z
      .strictObject({ consoles: z.array(vivadoTerminalSchema) })
      .parse(await response.json());
    expect(body.consoles.map(({ id, kind }) => [id, kind])).toEqual([
      [tcl.id, "tcl"],
    ]);
  });

  test("lists none when there are none", async () => {
    const response = await shell().request("/consoles");
    expect(await response.json()).toEqual({ consoles: [] });
  });

  test("a shell and an unknown id have no archive", async () => {
    const { bash } = await consoles();
    for (const id of [bash.id, "0123456789ab"])
      await expectError(await shell().request(`/consoles/${id}/archive`), 404);
  });

  test.each([
    ["DELETE", "/consoles/ID"],
    ["POST", "/consoles"],
    ["DELETE", "/projects/p1"],
    ["GET", "/projects/p1"],
    ["GET", "/projects/p1/file?path=rtl/top.v"],
    ["PUT", "/projects/p1/file?path=rtl/top.v"],
    ["GET", "/terminals/ID"],
    ["POST", "/terminals/ID/input"],
    ["DELETE", "/terminals/ID"],
  ])("does not serve %s %s", async (method, path) => {
    const { tcl } = await consoles();
    const response = await shell().request(path.replace("ID", tcl.id), {
      method,
    });
    expect([404, 405]).toContain(response.status);
    expect(services.terminals.list()).toHaveLength(2);
  });
});

describe("files that are not files", () => {
  test("a pipe in a project is 404, at once", async () => {
    mkdirSync(join(services.projectRoot, "p1"));
    const pipe = join(services.projectRoot, "p1/top.v");
    Bun.spawnSync(["mkfifo", pipe]);
    const response = await promptly(
      app().request("/projects/p1/file?path=top.v", authorized),
      pipe,
    );
    await expectError(response, 404);
  }, 10_000);

  test("a pipe among a job's results is 404, at once", async () => {
    await submit(services);
    mkdirSync(join(services.directory, "work/results"));
    const pipe = join(services.directory, "work/results/timing.rpt");
    Bun.spawnSync(["mkfifo", pipe]);
    const response = await promptly(
      app().request(
        `/jobs/${JOB}/artifact?path=results/timing.rpt`,
        authorized,
      ),
      pipe,
    );
    await expectError(response, 404);
  }, 10_000);

  test.each([
    ["/jobs", { projectId: "link", flow: "script" }],
    ["/terminals", { kind: "tcl", projectId: "link" }],
    ["/terminals", { kind: "shell", projectId: "link" }],
  ])("POST %s refuses a project that is a symlink", async (path, body) => {
    const real = join(services.projectRoot, "../outside");
    mkdirSync(real);
    writeFileSync(join(real, "build.tcl"), "");
    symlinkSync(real, join(services.projectRoot, "link"));
    const response = await app().request(path, {
      method: "POST",
      headers: { ...authorized.headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(404);
    expect(services.terminals.list()).toEqual([]);
    expect(services.store.list()).toEqual([]);
  });
});
