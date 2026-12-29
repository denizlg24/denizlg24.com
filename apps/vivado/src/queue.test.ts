import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VivadoJobStatus } from "@repo/schemas/cloud";
import { configFromEnv, pathsFor } from "./config";
import { type ContainerState, Containers, jobContainer } from "./containers";
import { AgentError } from "./errors";
import { completeUtf8, Queue, readLogPage } from "./queue";
import { type JobRecord, JobStore } from "./store";

const base = mkdtempSync(join(tmpdir(), "vivado-queue-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const config = configFromEnv({ VIVADO_TOKEN: "t".repeat(32) });

/** Docker in memory. The constructor takes the class itself, so this overrides it. */
class FakeContainers extends Containers {
  readonly started: string[] = [];
  readonly stopped: string[] = [];
  readonly states = new Map<string, ContainerState>();

  constructor() {
    super(config, pathsFor(config), async (command) => {
      throw new Error(`ran ${command.join(" ")}`);
    });
  }

  override async startJob(options: { id: string }): Promise<void> {
    this.started.push(options.id);
    this.states.set(jobContainer(options.id), {
      running: true,
      exitCode: 0,
      outOfMemory: false,
    });
  }

  override async state(name: string): Promise<ContainerState | null> {
    return this.states.get(name) ?? null;
  }

  override async stop(name: string): Promise<void> {
    this.stopped.push(name);
    if (this.states.get(name)?.running) {
      this.states.set(name, {
        running: false,
        exitCode: 137,
        outOfMemory: false,
      });
    }
  }

  override async remove(name: string): Promise<void> {
    this.states.delete(name);
  }

  exit(id: string, exitCode: number, outOfMemory = false) {
    this.states.set(jobContainer(id), {
      running: false,
      exitCode,
      outOfMemory,
    });
  }

  vanish(id: string) {
    this.states.delete(jobContainer(id));
  }

  get running(): string[] {
    return [...this.states]
      .filter(([, state]) => state.running)
      .map(([name]) => name);
  }
}

const id = (digit: string) => digit.repeat(32);
const [A, B, C, D] = [id("a"), id("b"), id("c"), id("d")];
const TERMINAL: readonly VivadoJobStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
];

let root = "";
let containers = new FakeContainers();
let open: Queue[] = [];
beforeEach(() => {
  root = mkdtempSync(join(base, "run-"));
  mkdirSync(join(root, "jobs"));
  containers = new FakeContainers();
});
afterEach(async () => {
  await Promise.all(open.map((queue) => queue.stop()));
  open = [];
});

const directory = (job: string) => join(root, "jobs", job);

/** Submits as the `vivado` command does, by writing a directory. */
function submit(...jobs: string[]) {
  jobs.forEach((job, index) => {
    mkdirSync(join(directory(job), "work/results"), { recursive: true });
    const state = {
      id: job,
      argv: ["-mode", "batch", "-source", "build.tcl"],
      status: "queued",
      created: Math.floor(Date.now() / 1000) - 1_000 + index,
    };
    writeFileSync(join(directory(job), "state.json"), JSON.stringify(state));
  });
}

const log = (job: string, text: string | Uint8Array) =>
  writeFileSync(join(directory(job), "log"), text);

/** A queue on the shared directory, as a new process would make it. */
async function service(ready: () => Promise<boolean> = async () => true) {
  const store = new JobStore(join(root, "jobs"), () => {});
  await store.refresh();
  const finished: JobRecord[] = [];
  const queue = new Queue({
    store,
    containers,
    statePath: join(root, "queue.json"),
    ready,
    onFinished: (record) => finished.push(record),
    log: () => {},
  });
  open.push(queue);
  return { store, queue, finished };
}

async function until(what: string, holds: () => boolean, ms = 12_000) {
  const limit = Date.now() + ms;
  while (!holds()) {
    if (Date.now() > limit) throw new Error(`never happened: ${what}`);
    await Bun.sleep(10);
  }
}
/** Long enough for the queue to act on what it should be leaving alone. */
const settle = () => Bun.sleep(1_500);

const hasStarted = (job: string) =>
  until(`${job[0]} starts`, () => containers.started.includes(job));

async function ended(store: JobStore, job: string): Promise<JobRecord> {
  const current = () => store.get(job);
  await until(`${job[0]} ends`, () =>
    TERMINAL.includes(current()?.status ?? "queued"),
  );
  const record = current();
  if (record === null) throw new Error("the job is gone");
  return record;
}

const order = (store: JobStore) => store.queued().map((job) => job.id[0]);

describe("running the queue", () => {
  test("runs one job at a time, in order", async () => {
    submit(A, B, C);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    await until("a runs", () => store.get(A)?.status === "running");
    await settle();
    expect(containers.started).toEqual([A]);
    containers.exit(A, 0);
    await hasStarted(B);
    expect(store.get(A)?.status).toBe("succeeded");
    expect(containers.started).toEqual([A, B]);
    containers.exit(B, 1);
    await hasStarted(C);
    expect(containers.started).toEqual([A, B, C]);
    expect(containers.running).toEqual([jobContainer(C)]);
  }, 40_000);

  test("picks up a job submitted while it is idle", async () => {
    const { queue } = await service();
    await queue.start();
    submit(A);
    await hasStarted(A);
  }, 20_000);

  test("exit 0 succeeds", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    containers.exit(A, 0);
    const record = await ended(store, A);
    expect(record).toMatchObject({ status: "succeeded", code: 0 });
    expect(record.error).toBeUndefined();
    expect(record.finished).toBeGreaterThanOrEqual(record.started ?? Infinity);
  }, 20_000);

  test("a failure gives the first error of the log", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    log(
      A,
      "WARNING: [Synth 8-1] careful\nERROR: [Synth 8-439] module 'x' not found [/work/top.v:12]\nERROR: [Common 17-69] Command failed\n",
    );
    containers.exit(A, 1);
    const record = await ended(store, A);
    expect(record).toMatchObject({ status: "failed", code: 1 });
    expect(record.error).toContain("module 'x' not found");
    expect(record.error).not.toContain("Command failed");
    expect(record.messages).toMatchObject({ error: 2, warning: 1 });
  }, 20_000);

  test("a failure without an error in the log gives the exit code", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    containers.exit(A, 42);
    const record = await ended(store, A);
    expect(record).toMatchObject({ status: "failed", code: 42 });
    expect(record.error).toContain("42");
  }, 20_000);

  test.each([
    ["exit code 137", 137, false],
    ["an out of memory container", 1, true],
  ] as const)(
    "%s is out of memory, whatever the log says",
    async (_name, code, oom) => {
      submit(A);
      const { store, queue } = await service();
      await queue.start();
      await hasStarted(A);
      log(A, "ERROR: [Common 17-69] Command failed\n");
      containers.exit(A, code, oom);
      const record = await ended(store, A);
      expect(record.status).toBe("failed");
      expect(record.error).toContain("Out of memory");
    },
    20_000,
  );

  test("a container that disappears interrupts its job", async () => {
    submit(A, B);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    await until("a runs", () => store.get(A)?.status === "running");
    containers.vanish(A);
    expect((await ended(store, A)).status).toBe("interrupted");
    await hasStarted(B);
  }, 30_000);

  test("reads a real build's stages, messages and metrics", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    const fixtures = join(import.meta.dir, "fixtures");
    log(A, readFileSync(join(fixtures, "flow-log.txt")));
    for (const name of ["route_timing", "route_utilization", "power"]) {
      copyFileSync(
        join(fixtures, `${name}.txt`),
        join(directory(A), "work/results", `${name}.rpt`),
      );
    }
    containers.exit(A, 0);
    const record = await ended(store, A);
    expect(record.stages.map((stage) => `${stage.id} ${stage.status}`)).toEqual(
      [
        "synth_design done",
        "synth_design done",
        "opt_design done",
        "place_design done",
        "phys_opt_design done",
        "route_design done",
        "write_bitstream done",
      ],
    );
    expect(record.messages).toEqual({
      error: 0,
      critical: 0,
      warning: 2,
      info: 157,
    });
    expect(record.metrics?.from).toBe("route");
    expect(record.metrics?.timing?.wnsNs).toBe(7.324);
    expect(record.metrics?.power?.totalW).toBe(0.101);
  }, 20_000);
});

describe("cancelling", () => {
  test("a queued job is cancelled at once and never starts", async () => {
    submit(A, B);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    expect((await queue.cancel(B)).status).toBe("cancelled");
    expect(store.get(B)?.status).toBe("cancelled");
    containers.exit(A, 0);
    await ended(store, A);
    await settle();
    expect(containers.started).toEqual([A]);
  }, 30_000);

  test("a running job's container is stopped, and the next job runs", async () => {
    submit(A, B);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    await until("a runs", () => store.get(A)?.status === "running");
    await queue.cancel(A);
    expect((await ended(store, A)).status).toBe("cancelled");
    expect(containers.stopped).toContain(jobContainer(A));
    await hasStarted(B);
  }, 30_000);

  test("a cancel file does the same to a running job", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    await until("a runs", () => store.get(A)?.status === "running");
    writeFileSync(join(directory(A), "cancel"), "");
    expect((await ended(store, A)).status).toBe("cancelled");
    expect(containers.stopped).toContain(jobContainer(A));
  }, 20_000);

  test("a cancel file does the same to a queued job", async () => {
    submit(A, B);
    writeFileSync(join(directory(A), "cancel"), "");
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(B);
    expect((await ended(store, A)).status).toBe("cancelled");
    expect(containers.started).toEqual([B]);
  }, 20_000);
});

/** A start in three steps, each of which the test can hold. */
class SlowContainers extends FakeContainers {
  most = 0;
  before: () => Promise<void> = async () => {};
  after: () => Promise<void> = async () => {};

  override async startJob(options: { id: string }): Promise<void> {
    await this.before();
    await super.startJob(options);
    this.most = Math.max(this.most, this.running.length);
    await this.after();
  }
}

describe("cancelling around the start", () => {
  let slow = new SlowContainers();
  beforeEach(() => {
    slow = new SlowContainers();
    containers = slow;
  });

  async function expectCancelled(store: JobStore) {
    expect((await ended(store, A)).status).toBe("cancelled");
    await hasStarted(B);
    await settle();
    expect(store.get(A)?.status).toBe("cancelled");
    expect(store.get(B)?.status).toBe("running");
    expect(containers.running).toEqual([jobContainer(B)]);
    expect(slow.most).toBe(1);
  }

  const ways = [
    ["cancel()", (queue: Queue) => void queue.cancel(A).catch(() => {})],
    ["a cancel file", () => writeFileSync(join(directory(A), "cancel"), "")],
  ] as const;

  describe.each(ways)("%s", (_way, cancel) => {
    test("while the queue asks whether it is ready", async () => {
      submit(A, B);
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<boolean>();
      const { store, queue } = await service(() => {
        asked.resolve();
        return answer.promise;
      });
      await queue.start();
      await asked.promise;
      cancel(queue);
      await Bun.sleep(100);
      answer.resolve(true);
      await expectCancelled(store);
    }, 40_000);

    test.each(["before", "after"] as const)(
      "while it starts, %s its container exists",
      async (step) => {
        submit(A, B);
        const reached = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        slow[step] = async () => {
          reached.resolve();
          await release.promise;
        };
        const { store, queue } = await service();
        await queue.start();
        await reached.promise;
        cancel(queue);
        await Bun.sleep(300);
        release.resolve();
        await expectCancelled(store);
      },
      40_000,
    );

    test("as soon as it has started", async () => {
      submit(A, B);
      const { store, queue } = await service();
      slow.after = async () => {
        slow.after = async () => {};
        queueMicrotask(() => cancel(queue));
      };
      await queue.start();
      await expectCancelled(store);
    }, 40_000);
  });

  test("at any of many moments", async () => {
    const trial = async (delay: number, index: number) => {
      const place = mkdtempSync(join(base, "trial-"));
      const jobs = join(place, "jobs");
      for (const [offset, job] of [A, B].entries()) {
        mkdirSync(join(jobs, job, "work"), { recursive: true });
        writeFileSync(
          join(jobs, job, "state.json"),
          JSON.stringify({
            id: job,
            argv: [],
            status: "queued",
            created: 1_798_000_000 + offset,
          }),
        );
      }
      const own = new SlowContainers();
      own.before = () => Bun.sleep(index % 3 === 0 ? 0 : 20);
      own.after = () => Bun.sleep(index % 2 === 0 ? 0 : 20);
      const store = new JobStore(jobs, () => {});
      await store.refresh();
      const queue = new Queue({
        store,
        containers: own,
        statePath: join(place, "queue.json"),
        ready: async () => true,
        onFinished: () => {},
        log: () => {},
      });
      open.push(queue);
      await queue.start();
      await Bun.sleep(delay);
      await queue.cancel(A);
      await until(`b runs after ${delay} ms`, () =>
        own.running.includes(jobContainer(B)),
      );
      await until(
        `a is cancelled after ${delay} ms`,
        () => store.get(A)?.status === "cancelled",
      );
      await settle();
      return {
        delay,
        status: store.get(A)?.status,
        running: own.running,
        most: own.most,
      };
    };
    const delays = Array.from({ length: 40 }, (_, i) => i * 3);
    const results = await Promise.all(delays.map(trial));
    expect(results).toEqual(
      delays.map((delay) => ({
        delay,
        status: "cancelled",
        running: [jobContainer(B)],
        most: 1,
      })),
    );
  }, 60_000);
});

describe("a job that prints without pause", () => {
  let printing: ReturnType<typeof setInterval> | undefined;
  afterEach(() => clearInterval(printing));

  function print(job: string) {
    const chunk = "INFO: [Synth 8-1] still going, still going\n".repeat(800);
    printing = setInterval(
      () => appendFileSync(join(directory(job), "log"), chunk),
      1,
    );
  }

  test("can be cancelled", async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    print(A);
    await Bun.sleep(1_000);
    await queue.cancel(A);
    expect((await ended(store, A)).status).toBe("cancelled");
    expect(containers.running).toEqual([]);
  }, 30_000);

  test("still times out", async () => {
    submit(A);
    const path = join(directory(A), "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf8")),
        status: "running",
        started: Math.floor(Date.now() / 1000) - 58,
        timeoutMinutes: 1,
      }),
    );
    await containers.startJob({ id: A });
    print(A);
    const { store, queue } = await service();
    await queue.start();
    const record = await ended(store, A);
    expect(record.status).toBe("failed");
    expect(record.error).toBeTruthy();
    expect(containers.running).toEqual([]);
  }, 30_000);
});

// Half a minute: reading a gigabyte is what is tested.
test.skipIf(!process.env.VIVADO_SLOW_TESTS)(
  "a job whose log passes a gigabyte fails and is stopped",
  async () => {
    submit(A);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    log(A, "INFO: [A 1-1] start\n");
    truncateSync(join(directory(A), "log"), 1024 ** 3 + 1);
    await until("a ends", () => store.get(A)?.status === "failed", 100_000);
    const record = await ended(store, A);
    expect(record.status).toBe("failed");
    expect(record.error).toContain("The log passed 1 GB");
    expect(containers.running).toEqual([]);
  },
  120_000,
);

describe("pausing", () => {
  test("lets the running job finish and starts nothing until resumed", async () => {
    submit(A, B);
    const { store, queue } = await service();
    await queue.start();
    await hasStarted(A);
    await queue.setPaused(true);
    containers.exit(A, 0);
    expect((await ended(store, A)).status).toBe("succeeded");
    await settle();
    expect(containers.started).toEqual([A]);
    await queue.setPaused(false);
    await hasStarted(B);
  }, 30_000);

  test("outlives a restart", async () => {
    submit(A);
    const first = await service();
    await first.queue.start();
    await hasStarted(A);
    await first.queue.setPaused(true);
    await first.queue.stop();
    submit(B);
    const second = await service();
    await second.queue.start();
    expect(second.queue.paused).toBe(true);
    containers.exit(A, 0);
    await ended(second.store, A);
    await settle();
    expect(containers.started).toEqual([A]);
  }, 30_000);
});

test("waits while it is not ready", async () => {
  submit(A);
  let ready = false;
  const { store, queue } = await service(async () => ready);
  await queue.start();
  await settle();
  expect(containers.started).toEqual([]);
  expect(store.get(A)?.status).toBe("queued");
  ready = true;
  await hasStarted(A);
}, 30_000);

describe("moving", () => {
  async function waiting() {
    submit(A, B, C, D);
    const made = await service();
    expect(order(made.store)).toEqual(["a", "b", "c", "d"]);
    return made;
  }

  test.each([
    ["c to the front", C, "front", "cabd"],
    ["b to the back", B, "back", "acdb"],
    ["c up", C, "up", "acbd"],
    ["b down", B, "down", "acbd"],
    ["b up", B, "up", "bacd"],
    ["c down", C, "down", "abdc"],
    ["the first up", A, "up", "abcd"],
    ["the last down", D, "down", "abcd"],
    ["the first to the front", A, "front", "abcd"],
    ["the last to the back", D, "back", "abcd"],
  ] as const)("%s", async (_name, job, to, expected) => {
    const { store, queue } = await waiting();
    await queue.move(job, to);
    expect(order(store).join("")).toBe(expected);
  });

  test("moves add up, and outlive a restart", async () => {
    const { store, queue } = await waiting();
    await queue.move(D, "front");
    await queue.move(C, "front");
    await queue.move(C, "down");
    await queue.move(A, "back");
    await queue.move(A, "up");
    expect(order(store).join("")).toBe("dcab");
    expect(order((await service()).store).join("")).toBe("dcab");
  });

  test("up undoes down between any neighbours, every time", async () => {
    const { store, queue } = await waiting();
    for (let turn = 0; turn < 60; turn++) {
      await queue.move(B, "down");
      expect(order(store).join("")).toBe("acbd");
      await queue.move(B, "up");
      expect(order(store).join("")).toBe("abcd");
    }
  });

  test("a job submitted later joins the back of a reordered queue", async () => {
    submit(A, B);
    const { store, queue } = await service();
    await queue.move(A, "back");
    mkdirSync(directory(C), { recursive: true });
    writeFileSync(
      join(directory(C), "state.json"),
      JSON.stringify({
        id: C,
        argv: ["-version"],
        status: "queued",
        created: Math.floor(Date.now() / 1000),
      }),
    );
    await store.refresh();
    expect(order(store).join("")).toBe("bac");
  });

  test("the queue runs in the new order", async () => {
    submit(A, B);
    const { queue } = await service();
    await queue.move(B, "front");
    await queue.start();
    await until("a job starts", () => containers.started.length > 0);
    expect(containers.started).toEqual([B]);
  }, 20_000);

  test("a job that is not queued is a conflict", async () => {
    submit(A);
    const { store, queue } = await service();
    await store.update(A, { status: "succeeded" });
    try {
      await queue.move(A, "front");
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
      expect(error.status).toBe(409);
      return;
    }
    throw new Error("it moved");
  });
});

describe("restarting the service", () => {
  test("stop leaves the container running, and the next service follows it", async () => {
    submit(A, B);
    const first = await service();
    await first.queue.start();
    await hasStarted(A);
    await until("a runs", () => first.store.get(A)?.status === "running");
    await first.queue.stop();
    expect(containers.stopped).toEqual([]);
    expect(containers.running).toEqual([jobContainer(A)]);

    const second = await service();
    expect(second.store.get(A)?.status).toBe("running");
    await second.queue.start();
    await settle();
    expect(containers.started).toEqual([A]);
    containers.exit(A, 0);
    expect((await ended(second.store, A)).status).toBe("succeeded");
    await hasStarted(B);
    expect(first.finished).toEqual([]);
    expect(second.finished.map((job) => job.id)).toEqual([A]);
  }, 40_000);

  test("a job that ended meanwhile gets its own result", async () => {
    submit(A);
    const first = await service();
    await first.queue.start();
    await hasStarted(A);
    await until("a runs", () => first.store.get(A)?.status === "running");
    await first.queue.stop();
    log(A, "ERROR: [Synth 8-439] module 'x' not found\n");
    containers.exit(A, 1);
    const second = await service();
    await second.queue.start();
    const record = await ended(second.store, A);
    expect(record).toMatchObject({ status: "failed", code: 1 });
    expect(record.error).toContain("module 'x' not found");
    expect(record.messages.error).toBe(1);
  }, 20_000);
});

test("reports each finished job once, with its final record", async () => {
  submit(A, B, C);
  const { store, queue, finished } = await service();
  await queue.start();
  await hasStarted(A);
  containers.exit(A, 0);
  await hasStarted(B);
  containers.exit(B, 3);
  await hasStarted(C);
  await until("c runs", () => store.get(C)?.status === "running");
  await queue.cancel(C);
  await ended(store, C);
  await settle();
  expect(finished.map((job) => [job.id, job.status])).toEqual([
    [A, "succeeded"],
    [B, "failed"],
    [C, "cancelled"],
  ]);
}, 40_000);

const encode = (text: string) => new TextEncoder().encode(text);

describe("completeUtf8", () => {
  const text = "aé日😀z";
  const bytes = encode(text);

  test("keeps whole characters and drops an unfinished one", () => {
    // a:1 é:2 日:3 😀:4 z:1, so characters end at these offsets.
    const ends = [0, 1, 3, 6, 10, 11];
    for (let cut = 0; cut <= bytes.length; cut++) {
      const expected = Math.max(...ends.filter((end) => end <= cut));
      expect([cut, completeUtf8(bytes.slice(0, cut)).length]).toEqual([
        cut,
        expected,
      ]);
    }
  });

  test("changes no byte it keeps", () => {
    expect(completeUtf8(bytes)).toEqual(bytes);
  });
});

describe("readLogPage", () => {
  const file = (content: string | Uint8Array) => {
    const path = join(root, "log");
    writeFileSync(path, content);
    return path;
  };
  const page = (
    path: string,
    after: number | undefined,
    options: { waitMs?: number; ended?: boolean; signal?: AbortSignal } = {},
  ) =>
    readLogPage({
      path,
      after,
      waitMs: options.waitMs ?? 0,
      ended: () => options.ended ?? false,
      signal: options.signal ?? new AbortController().signal,
    });
  async function follow(path: string, start: number) {
    let cursor = start;
    let data = "";
    for (let turn = 0; turn < 1_000; turn++) {
      const next = await page(path, cursor, { ended: true });
      data += next.data;
      cursor = next.cursor;
      if (next.done) return { data, cursor };
    }
    throw new Error("the log never ends");
  }
  const elapsed = async <T>(promise: Promise<T>) => {
    const start = performance.now();
    const value = await promise;
    return { value, ms: performance.now() - start };
  };
  const lines = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `${index} INFO: [Synth 8-1] módulo 日本 😀\n`,
    ).join("");

  test("a missing file is empty", async () => {
    expect(await page(join(root, "none"), undefined)).toEqual({
      cursor: 0,
      data: "",
      truncated: false,
      done: false,
    });
  });

  test("a small file is read whole, with a byte cursor", async () => {
    const path = file("módulo\n");
    const whole = { cursor: 8, data: "módulo\n", truncated: false };
    expect(await page(path, undefined)).toEqual({ ...whole, done: false });
    expect(await page(path, 0, { ended: true })).toEqual({
      ...whole,
      done: true,
    });
  });

  test("following the cursors reproduces a large file", async () => {
    const text = lines(120_000);
    const { data, cursor } = await follow(file(text), 0);
    expect(data === text).toBe(true);
    expect(cursor).toBe(encode(text).length);
  });

  test("a large file starts with its last whole lines", async () => {
    const text = lines(120_000);
    const bytes = encode(text);
    const first = await page(file(text), undefined);
    expect(first.truncated).toBe(true);
    expect(first.cursor).toBe(bytes.length);
    expect(first.data.length).toBeGreaterThan(0);
    expect(first.data.length).toBeLessThan(text.length);
    expect(text.endsWith(`\n${first.data}`)).toBe(true);
  });

  test("half a character waits for its other half", async () => {
    const path = file("a");
    const bytes = encode("é😀\n");
    let cursor = 0;
    let data = "";
    for (const byte of bytes) {
      const next = await page(path, cursor);
      data += next.data;
      cursor = next.cursor;
      appendFileSync(path, new Uint8Array([byte]));
    }
    const rest = await follow(path, cursor);
    expect(data + rest.data).toBe("aé😀\n");
    expect(rest.cursor).toBe(1 + bytes.length);
  });

  test("a log cut inside a character still ends", async () => {
    const path = file(encode("done é").slice(0, -1));
    expect((await follow(path, 0)).data.startsWith("done ")).toBe(true);
  });

  test("a byte that is not UTF-8 does not hide what follows it", async () => {
    const path = file(new Uint8Array([0x61, 0xe9, 0x62, 0x0a]));
    const { data, cursor } = await follow(path, 0);
    expect(data).toBe("a\uFFFDb\n");
    expect(cursor).toBe(4);
  });

  test("done needs both the end of the job and of the file", async () => {
    const path = file("abc\n");
    expect((await page(path, 4)).done).toBe(false);
    expect((await page(path, 4, { ended: true })).done).toBe(true);
    const large = file(lines(120_000));
    expect((await page(large, 0, { ended: true })).done).toBe(false);
  });

  test("waits for new bytes and returns them early", async () => {
    const path = file("abc\n");
    const waiting = elapsed(page(path, 4, { waitMs: 8_000 }));
    await Bun.sleep(100);
    appendFileSync(path, "def\n");
    const { value, ms } = await waiting;
    expect(value).toMatchObject({ cursor: 8, data: "def\n", done: false });
    expect(ms).toBeLessThan(5_000);
  }, 15_000);

  test("waits no longer than asked", async () => {
    const { value, ms } = await elapsed(
      page(file("abc\n"), 4, { waitMs: 300 }),
    );
    expect(value).toMatchObject({ cursor: 4, data: "", done: false });
    expect(ms).toBeGreaterThanOrEqual(250);
    expect(ms).toBeLessThan(3_000);
  });

  test("does not wait when there is something to read or nothing to come", async () => {
    const path = file("abc\n");
    const some = await elapsed(page(path, 0, { waitMs: 8_000 }));
    expect(some.ms).toBeLessThan(2_000);
    const none = await elapsed(page(path, 4, { waitMs: 8_000, ended: true }));
    expect(none.ms).toBeLessThan(2_000);
    expect(none.value.done).toBe(true);
  }, 20_000);

  test("an abort ends the wait", async () => {
    const controller = new AbortController();
    const waiting = elapsed(
      page(file("abc\n"), 4, { waitMs: 8_000, signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 50);
    expect((await waiting).ms).toBeLessThan(4_000);
  }, 15_000);
});
