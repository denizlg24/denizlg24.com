import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CreateHostJobInput,
  type HostJobUsage,
  hostJobSchema,
} from "@repo/schemas/cloud";
import { AgentError } from "./errors";
import { Queue } from "./queue";
import { type JobRecord, JobStore } from "./store";
import { type Limits, type UnitEnd, type UnitScript, Units } from "./units";

const GIB = 1_024 ** 3;
const MINUTE = 60_000;
const base = mkdtempSync(join(tmpdir(), "host-jobs-queue-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => void setSystemTime());

/** systemd, as far as the queue sees it. */
class FakeUnits extends Units {
  readonly live = new Set<string>();
  readonly ends = new Map<string, UnitEnd>();
  readonly readings = new Map<string, Omit<HostJobUsage, "cpus">>();
  readonly started: { script: UnitScript; limits: Limits }[] = [];
  readonly limited: { id: string; limits: Limits }[] = [];
  readonly stopped: string[] = [];
  readonly signalled: string[] = [];
  goingDown = false;
  /** Reads `out/ended` as the daemon does. */
  realEnds = false;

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
    return this.goingDown;
  }
  override async start(script: UnitScript, limits: Limits) {
    this.started.push({ script, limits });
    this.ends.delete(script.id);
    this.live.add(script.id);
  }
  override async setLimits(id: string, limits: Limits) {
    this.limited.push({ id, limits });
  }
  override async active(ids: readonly string[]) {
    return new Set(ids.filter((id) => this.live.has(id)));
  }
  override async end(id: string) {
    if (this.realEnds) return super.end(id);
    return this.ends.get(id) ?? null;
  }
  override async stop(id: string) {
    this.stopped.push(id);
    return "";
  }
  override async signal(id: string, signal: "SIGINT" | "SIGSTOP" | "SIGCONT") {
    this.signalled.push(signal);
    return "";
  }
  override async usage(id: string) {
    return this.readings.get(id) ?? null;
  }

  finish(id: string, end: Partial<UnitEnd> | null) {
    this.live.delete(id);
    if (!end) return;
    this.ends.set(id, {
      result: "success",
      exitCode: 0,
      signal: null,
      outOfMemory: false,
      cpuSeconds: 1,
      memoryPeakBytes: 1_000,
      stopped: false,
      ...end,
    });
  }
}

let root: string;
let units: FakeUnits;
let store: JobStore;
let queue: Queue;
let finished: JobRecord[];
let available: number | null;

const settings = {
  capacity: { cpus: 9, memoryGb: 26 },
  reserve: { memoryBytes: 2 * GIB, diskBytes: 0 },
};

/** A daemon on the files of the last one; the test does its loop's work. */
async function daemon(bootId = "boot-1", reserve = settings.reserve) {
  store = new JobStore(join(root, "jobs"), () => {});
  await store.load();
  queue = new Queue({
    store,
    units,
    workspacePath: (id) => join(root, "workspaces", id),
    workspaceExists: (id) => existsSync(join(root, "workspaces", id)),
    statePath: join(root, "queue.json"),
    capacity: settings.capacity,
    reserve,
    memoryAvailable: async () => available,
    bootId,
    onFinished: (record) => void finished.push(structuredClone(record)),
    log: () => {},
  });
}

/** The next daemon after a restart, with its first look at the jobs done. */
async function restart(bootId = "boot-1", paused = false) {
  await daemon(bootId);
  if (paused) await queue.setPaused(true);
  await queue.pass();
}

async function until(condition: () => boolean) {
  const deadline = performance.now() + 3_000;
  while (!condition() && performance.now() < deadline) await Bun.sleep(10);
  expect(condition()).toBe(true);
}

beforeEach(async () => {
  root = mkdtempSync(join(base, "case-"));
  mkdirSync(join(root, "jobs"));
  mkdirSync(join(root, "workspaces", "proofs"), { recursive: true });
  units = new FakeUnits(join(root, "jobs"));
  finished = [];
  available = null;
  await daemon();
});

const submit = async (input: Partial<CreateHostJobInput> = {}) =>
  (await queue.submit({ workspaceId: "proofs", command: "./run.sh", ...input }))
    .id;
const running = async (input: Partial<CreateHostJobInput> = {}) => {
  const id = await submit(input);
  await queue.pass();
  expect(store.get(id)?.status).toBe("running");
  return id;
};
const job = (id: string) => queue.view(queue.require(id));
const started = () => units.started.map(({ script }) => script.id);
const order = () => store.queued().map((record) => record.id);
const log = (id: string, text: string) =>
  appendFileSync(join(store.directory(id), "log"), text);
const forward = (minutes: number) =>
  void setSystemTime(new Date(Date.now() + minutes * MINUTE));
const ends = async (id: string, end: Partial<UnitEnd> | null) => {
  units.finish(id, end);
  await queue.pass();
  return job(id);
};
/** What systemd reports of a unit that it was asked to stop. */
const TERM = {
  result: "signal",
  exitCode: null,
  signal: "TERM",
  stopped: true,
};
const exit = (exitCode: number, stopped: boolean) => ({
  result: exitCode === 0 ? "success" : "exit-code",
  exitCode,
  stopped,
});

async function refusal(action: () => unknown): Promise<number> {
  try {
    await action();
  } catch (error) {
    if (error instanceof AgentError) return error.status;
    throw error;
  }
  throw new Error("Not refused");
}

describe("submit", () => {
  test("queues a job with the contract's defaults", async () => {
    const id = await submit();
    expect(job(id)).toMatchObject({
      workspaceId: "proofs",
      command: "./run.sh",
      status: "queued",
      position: 1,
      cpus: 4,
      memoryGb: 8,
      weight: 100,
      timeoutMinutes: 1_440,
      interactive: false,
      resume: false,
      attempts: 0,
      startedAt: null,
      finishedAt: null,
      retryOf: null,
    });
  });

  test("an unknown workspace is a 404", async () => {
    expect(await refusal(() => submit({ workspaceId: "none" }))).toBe(404);
    expect(store.list()).toEqual([]);
  });

  test("refuses more than the whole capacity with 422, and takes all of it", async () => {
    expect(await refusal(() => submit({ cpus: 10 }))).toBe(422);
    expect(await refusal(() => submit({ memoryGb: 27 }))).toBe(422);
    await running({ cpus: 9, memoryGb: 26 });
  });

  test("goes to the back, or ahead of everything with front", async () => {
    const a = await submit();
    const b = await submit();
    const c = await submit({ front: true });
    const d = await submit({ front: true });
    const e = await submit();
    expect(order()).toEqual([d, c, a, b, e]);
  });

  test("jobs submitted at once all get a place of their own", async () => {
    const ids = await Promise.all(Array.from({ length: 20 }, () => submit()));
    expect(new Set(order())).toEqual(new Set(ids));
    expect(
      ids.map((id) => job(id).position ?? 0).sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });
});

describe("starting", () => {
  test("starts a job in its workspace with its limits", async () => {
    const id = await running({
      command: "echo 'x'\nexit 3",
      cpus: 3,
      memoryGb: 5,
      weight: 200,
      interactive: true,
    });
    expect(units.started).toMatchObject([
      {
        script: {
          id,
          cwd: join(root, "workspaces", "proofs"),
          command: "echo 'x'\nexit 3",
          interactive: true,
        },
        limits: { cpus: 3, memoryGb: 5, weight: 200 },
      },
    ]);
    const view = job(id);
    expect(view).toMatchObject({
      status: "running",
      attempts: 1,
      position: null,
    });
    expect(view.startedAt).not.toBeNull();
  });

  test("starts in order all that fits, up to the last core", async () => {
    const a = await submit({ cpus: 5, memoryGb: 8 });
    const b = await submit({ cpus: 4, memoryGb: 8 });
    const c = await submit({ cpus: 1, memoryGb: 1 });
    await queue.pass();
    expect(started()).toEqual([a, b]);
    expect(queue.reserved()).toEqual({ cpus: 9, memoryGb: 16 });
    expect(job(c)).toMatchObject({ position: 1, waitingFor: "cpus" });
  });

  test("starts nothing past a job that does not fit", async () => {
    const a = await submit({ cpus: 6, memoryGb: 1 });
    const b = await submit({ cpus: 4, memoryGb: 1 });
    const c = await submit({ cpus: 1, memoryGb: 1 });
    await queue.pass();
    await queue.pass();
    expect(started()).toEqual([a]);
    expect(job(b)).toMatchObject({ position: 1, waitingFor: "cpus" });
    expect(job(c)).toMatchObject({ position: 2, waitingFor: null });
    await ends(a, {});
    await queue.pass();
    expect(started()).toEqual([a, b, c]);
  });

  test("waits for memory of the capacity", async () => {
    await submit({ cpus: 1, memoryGb: 20 });
    const b = await submit({ cpus: 1, memoryGb: 7 });
    await queue.pass();
    expect(job(b)).toMatchObject({ position: 1, waitingFor: "memory" });
  });

  test("starts nothing while paused, and running jobs carry on", async () => {
    const a = await running();
    await queue.setPaused(true);
    const b = await submit();
    await queue.pass();
    expect(started()).toEqual([a]);
    expect((await ends(a, {})).status).toBe("succeeded");
    expect(job(b).status).toBe("queued");
    await queue.setPaused(false);
    await queue.pass();
    expect(started()).toEqual([a, b]);
  });

  test("paused survives a restart, and so does its end", async () => {
    await queue.setPaused(true);
    const id = await submit();
    await daemon();
    await queue.start();
    expect(queue.paused).toBe(true);
    await Bun.sleep(100);
    await queue.stop();
    expect(started()).toEqual([]);
    await queue.setPaused(false);
    await daemon();
    await queue.start();
    expect(queue.paused).toBe(false);
    await until(() => started().length > 0);
    await queue.stop();
    expect(started()).toEqual([id]);
    expect(job(id).status).toBe("running");
  });

  test("starts nothing while the host goes down", async () => {
    units.goingDown = true;
    const id = await submit();
    await queue.pass();
    expect(started()).toEqual([]);
    expect(job(id).status).toBe("queued");
  });
});

describe("a job that clones a workspace", () => {
  const clone = async (workspaceId = "proofs") =>
    (
      await queue.submit(
        { workspaceId, command: "git clone", cpus: 1, memoryGb: 1 },
        { clone: true },
      )
    ).id;
  const small = (workspaceId = "proofs") =>
    submit({ workspaceId, cpus: 1, memoryGb: 1 });
  beforeEach(() => void mkdirSync(join(root, "workspaces", "other")));

  test("holds back the next job of its workspace while it runs", async () => {
    const first = await clone();
    const next = await small();
    await queue.pass();
    await queue.pass();
    expect(started()).toEqual([first]);
    expect(job(next)).toMatchObject({
      status: "queued",
      position: 1,
      waitingFor: "clone",
    });
    await ends(first, {});
    await queue.pass();
    expect(job(next)).toMatchObject({ status: "running", waitingFor: null });
  });

  test("lets a job of another workspace at the head start", async () => {
    const first = await clone();
    const other = await small("other");
    const next = await small();
    await queue.pass();
    await queue.pass();
    expect(started()).toEqual([first, other]);
    expect(job(next)).toMatchObject({ position: 1, waitingFor: "clone" });
  });

  test("lets nothing pass the job that waits for it", async () => {
    const first = await clone();
    const next = await small();
    const other = await small("other");
    await queue.pass();
    await queue.pass();
    expect(started()).toEqual([first]);
    expect(job(next).waitingFor).toBe("clone");
    expect(job(other)).toMatchObject({ position: 2, waitingFor: null });
  });

  test.each([
    ["failed", { result: "exit-code", exitCode: 128 }],
    ["was interrupted", null],
  ])("holds nothing back once it %s", async (_, end) => {
    const first = await clone();
    const next = await small();
    await queue.pass();
    await ends(first, end);
    await queue.pass();
    expect(job(next).status).toBe("running");
  });

  test("still holds the job back after a restart of the daemon", async () => {
    const first = await clone();
    const next = await small();
    await queue.pass();
    await restart();
    expect(started()).toEqual([first]);
    expect(job(next)).toMatchObject({ position: 1, waitingFor: "clone" });
  });

  test("an ordinary job holds back nothing in its workspace", async () => {
    const first = await small();
    const next = await small();
    await queue.pass();
    expect(started()).toEqual([first, next]);
  });

  // A retry has the same settings, and the folder is as incomplete.
  test("is still one when it is retried", async () => {
    const first = await clone();
    await queue.pass();
    await ends(first, { result: "exit-code", exitCode: 128 });
    const again = (await queue.retry(first)).id;
    const next = await small();
    await queue.pass();
    await queue.pass();
    expect(started()).toEqual([first, again]);
    expect(job(next).waitingFor).toBe("clone");
  });
});

describe("the host's memory", () => {
  test("holds back a job that does not fit next to the reserve", async () => {
    available = 9 * GIB;
    const id = await submit({ memoryGb: 8 });
    await queue.pass();
    expect(job(id)).toMatchObject({ status: "queued", waitingFor: "memory" });
    available = 11 * GIB;
    await queue.pass();
    expect(job(id).status).toBe("running");
  });

  test("counts what running jobs asked for but do not use yet", async () => {
    available = 20 * GIB;
    const a = await running({ cpus: 1, memoryGb: 8 });
    units.readings.set(a, {
      cpuSeconds: 1,
      memoryBytes: GIB,
      memoryPeakBytes: GIB,
    });
    // 7 still to come, 4 for the job and 2 in reserve: 13.
    available = 12 * GIB;
    const b = await submit({ cpus: 1, memoryGb: 4 });
    await queue.pass();
    await queue.pass();
    expect(job(b)).toMatchObject({ status: "queued", waitingFor: "memory" });
    // 1 still to come: 7. Readings are a few seconds old at most.
    forward(1);
    units.readings.set(a, {
      cpuSeconds: 2,
      memoryBytes: 7 * GIB,
      memoryPeakBytes: 7 * GIB,
    });
    await queue.pass();
    await queue.pass();
    expect(job(b).status).toBe("running");
  });

  test("counts a job that was started a moment ago", async () => {
    // 4 and 2 fit, another 4 do not.
    available = 9 * GIB;
    const a = await submit({ cpus: 1, memoryGb: 4 });
    const b = await submit({ cpus: 1, memoryGb: 4 });
    await queue.pass();
    expect(started()).toEqual([a]);
    expect(job(b)).toMatchObject({ position: 1, waitingFor: "memory" });
  });

  test("a full disk holds jobs back too", async () => {
    await daemon("boot-1", {
      memoryBytes: 0,
      diskBytes: Number.MAX_SAFE_INTEGER,
    });
    const id = await submit();
    await queue.pass();
    expect(job(id)).toMatchObject({ status: "queued", waitingFor: "disk" });
  });
});

describe("how a job ends", () => {
  test("exit 0 succeeded", async () => {
    const view = await ends(await running(), {});
    expect(view).toMatchObject({
      status: "succeeded",
      exitCode: 0,
      error: null,
    });
    expect(view.finishedAt).not.toBeNull();
  });

  test("another code failed", async () => {
    const view = await ends(await running(), {
      result: "exit-code",
      exitCode: 3,
    });
    expect(view).toMatchObject({ status: "failed", exitCode: 3 });
    expect(view.error).toContain("Exit code 3");
  });

  test.each([
    { result: "exit-code", exitCode: 137, signal: null },
    { result: "oom-kill", exitCode: null, signal: "KILL" },
  ])("out of memory names the limit: %p", async (end) => {
    const view = await ends(await running({ memoryGb: 11 }), {
      ...end,
      outOfMemory: true,
    });
    expect(view.status).toBe("failed");
    expect(view.error).toMatch(/memory/i);
    expect(view.error).toMatch(/\b11\b/);
  });

  test("exit 0 is a success although a process ran out of memory", async () => {
    const view = await ends(await running(), { outOfMemory: true });
    expect(view).toMatchObject({ status: "succeeded", error: null });
  });

  test.each(["TERM", "SEGV", "KILL"])(
    "signal %s that nobody asked for failed",
    async (signal) => {
      const view = await ends(await running({ resume: true }), {
        result: "signal",
        exitCode: null,
        signal,
      });
      expect(view).toMatchObject({ status: "failed", exitCode: null });
      expect(view.error).not.toBeNull();
    },
  );

  test("without a word of its end it was interrupted, even with resume", async () => {
    const id = await running({ resume: true });
    expect((await ends(id, null)).status).toBe("interrupted");
    await queue.pass();
    expect(started()).toEqual([id]);
  });

  test("a job with resume that fails by itself is not run again", async () => {
    const id = await running({ resume: true });
    const view = await ends(id, { result: "exit-code", exitCode: 1 });
    await queue.pass();
    expect(view.status).toBe("failed");
    expect(started()).toEqual([id]);
  });

  test("keeps the final usage", async () => {
    const id = await running();
    units.readings.set(id, {
      cpuSeconds: 10,
      memoryBytes: 500,
      memoryPeakBytes: 900,
    });
    await queue.pass();
    expect(job(id).usage).toMatchObject({
      cpuSeconds: 10,
      memoryBytes: 500,
      memoryPeakBytes: 900,
    });
    const view = await ends(id, { cpuSeconds: 42.5, memoryPeakBytes: 7_000 });
    expect(view.usage).toMatchObject({
      cpuSeconds: 42.5,
      memoryPeakBytes: 7_000,
    });
    await restart();
    expect(job(id).usage).toMatchObject({
      cpuSeconds: 42.5,
      memoryPeakBytes: 7_000,
    });
  });

  test("onFinished comes once for each, with how it ended", async () => {
    const a = await running();
    const b = await running();
    await ends(a, {});
    await ends(b, { result: "exit-code", exitCode: 2 });
    await queue.pass();
    await restart();
    expect(finished.map(({ id, status }) => [id, status])).toEqual([
      [a, "succeeded"],
      [b, "failed"],
    ]);
  });

  test("a job is not taken for ended when systemd does not answer", async () => {
    const id = await running();
    const active = units.active.bind(units);
    units.active = async () => {
      throw new Error("Failed to connect to bus");
    };
    await queue.pass().catch(() => {});
    expect(job(id).status).toBe("running");
    units.active = active;
    expect((await ends(id, {})).status).toBe("succeeded");
  });
});

describe("cancel", () => {
  test.each([
    ["a signal", TERM],
    ["exit 0", exit(0, true)],
    ["exit 1", exit(1, true)],
    ["no word of its end", null],
  ])("a running job is stopped and cancelled after %s", async (_, end) => {
    const id = await running();
    await queue.cancel(id);
    expect(units.stopped).toContain(id);
    await queue.pass();
    expect(job(id).status).toBe("running");
    expect((await ends(id, end)).status).toBe("cancelled");
    expect(finished.map((record) => record.status)).toEqual(["cancelled"]);
  });

  test("a job that was done before the stop reached it succeeded", async () => {
    const id = await running();
    await queue.cancel(id);
    expect(await ends(id, exit(0, false))).toMatchObject({
      status: "succeeded",
      exitCode: 0,
      error: null,
    });
  });

  test("a queued job is cancelled at once and never starts", async () => {
    const id = await submit();
    await queue.cancel(id);
    expect(job(id)).toMatchObject({ status: "cancelled", position: null });
    expect(job(id).finishedAt).not.toBeNull();
    await queue.pass();
    expect(started()).toEqual([]);
    expect(units.stopped).toEqual([]);
  });

  test("is remembered over a restart of the daemon", async () => {
    const id = await running();
    await queue.cancel(id);
    units.finish(id, TERM);
    await restart();
    expect(job(id).status).toBe("cancelled");
  });

  test("holds over a reboot, also with resume", async () => {
    const id = await running({ resume: true });
    await queue.cancel(id);
    units.finish(id, null);
    await restart("boot-2");
    expect(job(id).status).toBe("cancelled");
    expect(started()).toEqual([id]);
  });

  test("an unknown job is a 404", async () => {
    expect(await refusal(() => queue.cancel("0".repeat(32)))).toBe(404);
  });
});

describe("progress", () => {
  test("follows the log while the job runs", async () => {
    const id = await running({
      progressRule: { template: "layer {done}", total: 32 },
    });
    log(id, "layer 3\nlayer 4\nlayer 5");
    await queue.pass();
    expect(job(id).progress).toMatchObject({ done: 4, total: 32 });
    log(id, "\n::progress 1/2 linking\n");
    await queue.pass();
    expect(job(id).progress).toMatchObject({
      done: 1,
      total: 2,
      label: "linking",
    });
  });

  test("counts output written right up to the end, and is kept", async () => {
    const id = await running();
    log(id, "::progress 1/10\n");
    await queue.pass();
    log(id, "::progress 9/10 last\n");
    expect((await ends(id, {})).progress).toMatchObject({
      done: 9,
      total: 10,
      label: "last",
    });
    await restart();
    expect(job(id).progress).toMatchObject({ done: 9, total: 10 });
  });

  test("counts the last of much output too", async () => {
    const id = await running();
    log(id, "::progress 1/10\n");
    await queue.pass();
    log(id, `${"a line of 32 bytes in the log..\n".repeat(400_000)}`);
    log(id, "::progress 10/10\n");
    expect((await ends(id, {})).progress).toMatchObject({ done: 10 });
  });
});

describe("what a job writes", () => {
  const ended = (id: string) => join(store.directory(id), "out", "ended");

  test.each<[string, (path: string) => void]>([
    ["garbage", (path) => writeFileSync(path, "garbage\n")],
    ["a directory", (path) => mkdirSync(path)],
    ["an endless link", (path) => symlinkSync("/dev/zero", path)],
    ["a FIFO", (path) => void Bun.spawnSync(["mkfifo", path])],
  ])(
    "%s in place of its end makes it failed",
    async (_, make) => {
      units.realEnds = true;
      const id = await running({ resume: true });
      mkdirSync(join(store.directory(id), "out"), { recursive: true });
      make(ended(id));
      const view = await ends(id, null);
      expect(view).toMatchObject({ status: "failed", exitCode: null });
      expect(view.error).not.toBeNull();
      expect(view.finishedAt).not.toBeNull();
      await queue.pass();
      expect(started()).toEqual([id]);
    },
    3_000,
  );

  test("an end with endless numbers leaves a record that loads", async () => {
    units.realEnds = true;
    const id = await running();
    mkdirSync(join(store.directory(id), "out"), { recursive: true });
    const long = "9".repeat(400);
    writeFileSync(ended(id), `success exited 0 0 ${long} ${long} no\n`);
    const view = await ends(id, null);
    expect(view.status).not.toBe("running");
    expect(hostJobSchema.parse(view)).toEqual(view);
    await daemon();
    expect(job(id)).toEqual(view);
  });

  const long = "9".repeat(400);
  test.each([
    ["item {done}", 1e11, "item 1\n", "item 2\n"],
    ["item {done}", 1e12, "item 1\n", "item 2\n"],
    ["item {done}", 1e12, "item 1\n", `item ${long}\n`],
    ["item {done}", 10, `::progress 1/${long}\n`, `::progress 2/${long}\n`],
    ["{done}/{total}", null, `1/${long}\n`, `${long}/${long}\n`],
  ])(
    "the rule %s of %p and its log leave a job that reads and loads",
    async (template, total, first, second) => {
      const id = await running({ progressRule: { template, total } });
      for (const text of [first, second]) {
        log(id, text);
        await queue.pass();
        forward(1);
        const view = job(id);
        expect(hostJobSchema.parse(view)).toEqual(view);
      }
      const view = await ends(id, {});
      expect(hostJobSchema.parse(view)).toEqual(view);
      await daemon();
      expect(job(id)).toEqual(view);
    },
  );

  test("a log beyond 1 GB stops the job in one pass", async () => {
    const id = await running();
    log(id, "");
    truncateSync(join(store.directory(id), "log"), 2 * GIB);
    await queue.pass();
    expect(units.stopped).toEqual([id]);
    const view = await ends(id, TERM);
    expect(view.status).toBe("failed");
    expect(view.error).toMatch(/\blog\b/i);
  });

  test("a log below 1 GB does not", async () => {
    const id = await running();
    log(id, "");
    truncateSync(join(store.directory(id), "log"), 900_000_000);
    await queue.pass();
    expect(units.stopped).toEqual([]);
    expect(job(id).status).toBe("running");
  });
});

describe("a reboot", () => {
  test.each([
    ["no word of its end", null],
    ["TERM", TERM],
  ])("interrupts a job without resume, after %s", async (_, end) => {
    const id = await running();
    units.finish(id, end);
    await restart("boot-2");
    expect(job(id).status).toBe("interrupted");
    expect(job(id).finishedAt).not.toBeNull();
    expect(started()).toEqual([id]);
    expect(finished.map((record) => record.status)).toEqual(["interrupted"]);
  });

  test.each([
    ["no word of its end", null],
    ["TERM", TERM],
  ])("starts a job with resume again, after %s", async (_, end) => {
    const id = await running({ resume: true });
    log(id, "first attempt\n");
    await queue.pass();
    units.finish(id, end);
    await restart("boot-2");
    await queue.pass();
    expect(started()).toEqual([id, id]);
    expect(job(id)).toMatchObject({
      status: "running",
      attempts: 2,
      finishedAt: null,
      exitCode: null,
      error: null,
    });
    expect(readFileSync(join(store.directory(id), "log"), "utf8")).toStartWith(
      "first attempt\n",
    );
    expect(finished).toEqual([]);
    expect((await ends(id, {})).status).toBe("succeeded");
    expect(finished.map((record) => record.status)).toEqual(["succeeded"]);
  });

  test("queues the job with resume ahead of the others", async () => {
    const a = await running({ resume: true });
    await queue.setPaused(true);
    const b = await submit();
    units.finish(a, null);
    await restart("boot-2", true);
    expect(order()).toEqual([a, b]);
    expect(job(a)).toMatchObject({ status: "queued", position: 1 });
    expect(finished).toEqual([]);
  });

  test("keeps the order of two jobs with resume", async () => {
    const a = await running({ resume: true });
    const b = await running({ resume: true });
    await queue.setPaused(true);
    units.finish(a, null);
    units.finish(b, null);
    await restart("boot-2", true);
    expect(new Set(order())).toEqual(new Set([a, b]));
  });

  const stoppedByIt: [string, Partial<UnitEnd>][] = [
    ["exit 0", exit(0, true)],
    ["exit 1", exit(1, true)],
    ["exit 143", exit(143, true)],
    ["KILL after the stop", { ...TERM, signal: "KILL" }],
    ["KILL", { ...TERM, signal: "KILL", stopped: false }],
    ["SEGV", { ...TERM, signal: "SEGV", stopped: false }],
  ];

  test.each(stoppedByIt)("%s interrupts a job", async (_, end) => {
    const id = await running();
    units.finish(id, end);
    await restart("boot-2");
    expect(job(id).status).toBe("interrupted");
    expect(started()).toEqual([id]);
  });

  test.each(stoppedByIt)(
    "%s queues a job with resume again, at the front",
    async (_, end) => {
      const id = await running({ resume: true });
      await queue.setPaused(true);
      const other = await submit();
      units.finish(id, end);
      await restart("boot-2", true);
      expect(order()).toEqual([id, other]);
      expect(finished).toEqual([]);
      await queue.setPaused(false);
      await queue.pass();
      expect(job(id)).toMatchObject({ status: "running", attempts: 2 });
    },
  );

  test.each([
    { result: "oom-kill", exitCode: null, signal: "KILL", outOfMemory: true },
    { result: "exit-code", exitCode: 137, signal: null, outOfMemory: true },
  ])("out of memory before it stays failed: %p", async (end) => {
    const id = await running({ resume: true });
    units.finish(id, end);
    await restart("boot-2");
    expect(job(id).status).toBe("failed");
    expect(job(id).error).toMatch(/memory/i);
    expect(started()).toEqual([id]);
  });

  test("a job that had failed by itself before it is not run again", async () => {
    const id = await running({ resume: true });
    units.finish(id, exit(1, false));
    await restart("boot-2");
    expect(job(id)).toMatchObject({ status: "failed", exitCode: 1 });
    expect(started()).toEqual([id]);
  });

  test("a job that had succeeded before it stays so", async () => {
    const id = await running({ resume: true });
    units.finish(id, {});
    await restart("boot-2");
    expect(job(id).status).toBe("succeeded");
  });

  test.each([
    ["TERM", TERM],
    ["exit 0", exit(0, true)],
    ["exit 1", exit(1, true)],
  ])("%s while the host goes down interrupts too", async (_, end) => {
    const plain = await running();
    const again = await running({ resume: true });
    units.goingDown = true;
    units.finish(plain, end);
    units.finish(again, end);
    await queue.pass();
    await queue.pass();
    expect(job(plain).status).toBe("interrupted");
    expect(job(again)).toMatchObject({ status: "queued", position: 1 });
    expect(started()).toEqual([plain, again]);
    units.goingDown = false;
    await restart("boot-2");
    await queue.pass();
    expect(job(plain).status).toBe("interrupted");
    expect(job(again)).toMatchObject({ status: "running", attempts: 2 });
    expect(finished.map(({ id }) => id)).toEqual([plain]);
  });
});

describe("a restart of the daemon", () => {
  test("picks a running job up without starting it again", async () => {
    const id = await running();
    log(id, "::progress 1/10\n::progress 4/10\n");
    await restart();
    expect(started()).toEqual([id]);
    expect(job(id)).toMatchObject({ status: "running", attempts: 1 });
    expect(job(id).progress).toMatchObject({ done: 4, etaAt: null });
    expect(units.stopped).toEqual([]);
    expect((await ends(id, {})).status).toBe("succeeded");
  });

  test("notices a job that ended in between", async () => {
    const id = await running();
    units.finish(id, { result: "exit-code", exitCode: 5 });
    await restart();
    expect(job(id)).toMatchObject({ status: "failed", exitCode: 5 });
    expect(finished).toHaveLength(1);
  });

  test("keeps the order of the queue", async () => {
    await queue.setPaused(true);
    const a = await submit();
    const b = await submit({ front: true });
    await restart("boot-1", true);
    const c = await submit();
    const d = await submit({ front: true });
    expect(order()).toEqual([d, b, a, c]);
  });
});

describe("the time limit", () => {
  test("leaves a job alone until it is over", async () => {
    const id = await running({ timeoutMinutes: 90 });
    forward(88);
    await queue.pass();
    expect(units.stopped).toEqual([]);
    expect(job(id).status).toBe("running");
  });

  test.each([
    ["a signal", TERM],
    ["exit 0", exit(0, true)],
    ["exit 143", exit(143, true)],
  ])("stops the job, which failed after %s", async (_, end) => {
    const id = await running({ timeoutMinutes: 90, resume: true });
    forward(91);
    await queue.pass();
    expect(units.stopped).toContain(id);
    expect(job(id).status).toBe("running");
    const view = await ends(id, end);
    expect(view.status).toBe("failed");
    expect(view.error).toContain("Stopped after 90 min");
    expect(finished).toHaveLength(1);
  });

  test("a job that was done before the stop reached it succeeded", async () => {
    const id = await running({ timeoutMinutes: 90 });
    forward(91);
    await queue.pass();
    expect(units.stopped).toContain(id);
    expect(await ends(id, exit(0, false))).toMatchObject({
      status: "succeeded",
      error: null,
    });
  });

  test("is remembered by a daemon that only sees the end", async () => {
    const id = await running({ timeoutMinutes: 90 });
    forward(91);
    await queue.pass();
    units.finish(id, TERM);
    await restart();
    expect(job(id).status).toBe("failed");
    expect(job(id).error).toContain("Stopped after 90 min");
  });

  test("holds for a job that another daemon started", async () => {
    const id = await running({ timeoutMinutes: 90 });
    forward(60);
    await restart();
    expect(units.stopped).toEqual([]);
    forward(31);
    await queue.pass();
    expect(units.stopped).toContain(id);
  });

  test("a longer limit counts for a running job", async () => {
    const id = await running({ timeoutMinutes: 90 });
    await queue.update(id, { timeoutMinutes: 200 });
    forward(100);
    await queue.pass();
    expect(units.stopped).toEqual([]);
  });
});

describe("signal", () => {
  test("pause stops the processes and resume continues them", async () => {
    const id = await running();
    await queue.signal(id, "pause");
    expect(units.signalled).toEqual(["SIGSTOP"]);
    expect(job(id)).toMatchObject({ status: "running", paused: true });
    await queue.signal(id, "resume");
    expect(units.signalled).toEqual(["SIGSTOP", "SIGCONT"]);
    expect(job(id).paused).toBe(false);
  });

  test("interrupt sends SIGINT", async () => {
    await queue.signal(await running(), "interrupt");
    expect(units.signalled).toEqual(["SIGINT"]);
  });

  test("interrupt continues a paused job first", async () => {
    const id = await running();
    await queue.signal(id, "pause");
    await queue.signal(id, "interrupt");
    expect(units.signalled).toEqual(["SIGSTOP", "SIGCONT", "SIGINT"]);
    expect(job(id).paused).toBe(false);
  });

  test("is a 409 for a job that does not run", async () => {
    const id = await submit();
    for (const signal of ["interrupt", "pause", "resume"] as const) {
      expect(await refusal(() => queue.signal(id, signal))).toBe(409);
    }
    await queue.pass();
    await ends(id, {});
    expect(await refusal(() => queue.signal(id, "interrupt"))).toBe(409);
    expect(units.signalled).toEqual([]);
  });
});

describe("update", () => {
  test("passes the limits of a running job on at once", async () => {
    const id = await running({ cpus: 2, memoryGb: 4 });
    await queue.update(id, { cpus: 5 });
    expect(units.limited.at(-1)).toMatchObject({
      id,
      limits: { cpus: 5, memoryGb: 4, weight: 100 },
    });
    await queue.update(id, { memoryGb: 6, weight: 300 });
    expect(units.limited.at(-1)).toMatchObject({
      id,
      limits: { cpus: 5, memoryGb: 6, weight: 300 },
    });
    expect(job(id)).toMatchObject({ cpus: 5, memoryGb: 6, weight: 300 });
    expect(queue.reserved()).toEqual({ cpus: 5, memoryGb: 6 });
  });

  test("changes only what it names, and null clears the label", async () => {
    const id = await submit({ label: "old", resume: true, cpus: 2 });
    const before = job(id);
    await queue.update(id, { timeoutMinutes: 5 });
    expect(job(id)).toEqual({ ...before, timeoutMinutes: 5 });
    await queue.update(id, { label: null });
    expect(job(id)).toEqual({ ...before, timeoutMinutes: 5, label: null });
    expect(units.limited).toEqual([]);
  });

  test("is a 409 for an ended job", async () => {
    const id = await running();
    await ends(id, {});
    expect(await refusal(() => queue.update(id, { cpus: 2 }))).toBe(409);
  });

  test("is a 422 beyond the capacity and changes nothing", async () => {
    const id = await running({ cpus: 2, memoryGb: 4 });
    expect(await refusal(() => queue.update(id, { cpus: 10 }))).toBe(422);
    expect(await refusal(() => queue.update(id, { memoryGb: 27 }))).toBe(422);
    expect(job(id)).toMatchObject({ cpus: 2, memoryGb: 4 });
    expect(units.limited).toEqual([]);
  });

  test("reads the log so far by a new rule, without an ETA", async () => {
    const id = await running();
    log(id, "layer 3\nlayer 4\n");
    await queue.pass();
    expect(job(id).progress).toBeNull();
    await queue.update(id, {
      progressRule: { template: "layer {done}", total: 10 },
    });
    await queue.pass();
    expect(job(id).progress).toMatchObject({
      done: 4,
      total: 10,
      etaAt: null,
    });
    log(id, "layer 5\n");
    await queue.pass();
    expect(job(id).progress).toMatchObject({ done: 5, etaAt: null });
  });
});

describe("move", () => {
  const four = async () =>
    [await submit(), await submit(), await submit(), await submit()] as const;

  test("moves to the front, to the back and by one", async () => {
    const [a, b, c, d] = await four();
    await queue.move(c, "front");
    expect(order()).toEqual([c, a, b, d]);
    await queue.move(a, "back");
    expect(order()).toEqual([c, b, d, a]);
    await queue.move(d, "up");
    expect(order()).toEqual([c, d, b, a]);
    await queue.move(c, "down");
    expect(order()).toEqual([d, c, b, a]);
  });

  test("goes up and down many times without losing its place", async () => {
    const [a, b, c, d] = await four();
    for (let count = 0; count < 100; count++) {
      await queue.move(b, "down");
      expect(order()).toEqual([a, c, b, d]);
      await queue.move(b, "up");
      expect(order()).toEqual([a, b, c, d]);
    }
  });

  test("the ends of the queue are its ends", async () => {
    const [a, b, c, d] = await four();
    await queue.move(a, "up");
    await queue.move(a, "front");
    await queue.move(d, "down");
    await queue.move(d, "back");
    expect(order()).toEqual([a, b, c, d]);
  });

  test("is a 409 for a job that is not queued", async () => {
    const id = await running();
    expect(await refusal(() => queue.move(id, "front"))).toBe(409);
    await ends(id, {});
    expect(await refusal(() => queue.move(id, "back"))).toBe(409);
  });
});

describe("remove", () => {
  test("is a 409 while the job is active, then deletes its folder", async () => {
    const id = await submit();
    expect(await refusal(() => queue.remove(id))).toBe(409);
    await queue.pass();
    expect(await refusal(() => queue.remove(id))).toBe(409);
    await ends(id, {});
    const folder = store.directory(id);
    expect(existsSync(folder)).toBe(true);
    await queue.remove(id);
    expect(existsSync(folder)).toBe(false);
    expect(await refusal(() => queue.require(id))).toBe(404);
  });
});

describe("retry", () => {
  test("queues the same job anew once it ended", async () => {
    const input = {
      command: "make proof",
      label: "proof",
      cpus: 2,
      memoryGb: 3,
      weight: 50,
      timeoutMinutes: 77,
      interactive: true,
      resume: true,
      progressRule: { template: "layer {done}", total: 32 },
    };
    const id = await submit(input);
    expect(await refusal(() => queue.retry(id))).toBe(409);
    await queue.pass();
    expect(await refusal(() => queue.retry(id))).toBe(409);
    await ends(id, { result: "exit-code", exitCode: 1 });
    const again = await queue.retry(id);
    expect(again.id).not.toBe(id);
    expect(job(again.id)).toMatchObject({
      ...input,
      workspaceId: "proofs",
      status: "queued",
      retryOf: id,
      attempts: 0,
      progress: null,
      usage: null,
      exitCode: null,
      error: null,
    });
    expect(job(id)).toMatchObject({ status: "failed", retryOf: null });
  });

  test("keeps settings that were changed later", async () => {
    const id = await running({ cpus: 2 });
    await queue.update(id, { cpus: 5, label: "five" });
    await ends(id, {});
    const again = await queue.retry(id);
    expect(job(again.id)).toMatchObject({ cpus: 5, label: "five" });
  });
});

describe("input", () => {
  test("is a 409 unless the job runs and is interactive", async () => {
    const plain = await running({ cpus: 1 });
    expect(await refusal(() => queue.input(plain, "x"))).toBe(409);
    await queue.setPaused(true);
    const waiting = await submit({ cpus: 1, interactive: true });
    expect(await refusal(() => queue.input(waiting, "x"))).toBe(409);
    await queue.setPaused(false);
    await queue.pass();
    await ends(waiting, {});
    expect(await refusal(() => queue.input(waiting, "x"))).toBe(409);
  });

  test("arrives in the job's FIFO as typed", async () => {
    const id = await running({ interactive: true });
    const fifo = join(store.directory(id), "input");
    if (!existsSync(fifo)) Bun.spawnSync(["mkfifo", fifo]);
    // The job's side holds it open before anyone types.
    const reader = Bun.spawn(
      ["bash", "-c", 'exec 3<>"$0"; printf ready; exec cat <&3', fifo],
      { stdin: "ignore", stdout: "pipe" },
    );
    try {
      const output = reader.stdout.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const read = async (expected: string) => {
        while (text.length < expected.length) {
          const { done, value } = await output.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        expect(text).toBe(expected);
      };
      await read("ready");
      await queue.input(id, "é ls\r");
      await read("readyé ls\r");
      await queue.input(id, "\u0003");
      await read("readyé ls\r\u0003");
    } finally {
      reader.kill();
    }
  });
});
