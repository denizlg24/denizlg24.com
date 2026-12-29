import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vivadoJobSchema } from "@repo/schemas/cloud";
import { type JobRecord, JobStore, jobRecordSchema } from "./store";

const base = mkdtempSync(join(tmpdir(), "vivado-store-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const id = (digit: string) => digit.repeat(32);
const CREATED = 1_798_000_000;

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(base, "jobs-"));
});
const open = () => new JobStore(root, () => {});
const statePath = (job: string) => join(root, job, "state.json");
const ids = (records: readonly JobRecord[]) => records.map((job) => job.id);

/** What the `vivado` command leaves behind: a directory and four fields. */
function submit(job: string, created = CREATED, state?: string) {
  mkdirSync(join(root, job, "work"), { recursive: true });
  writeFileSync(
    statePath(job),
    state ??
      JSON.stringify({
        id: job,
        argv: ["-mode", "batch", "-source", "build.tcl"],
        status: "queued",
        created,
      }),
  );
}

async function get(store: JobStore, job: string): Promise<JobRecord> {
  await store.refresh();
  const record = store.get(job);
  if (record === null) throw new Error(`no job ${job}`);
  return record;
}

describe("JobStore.refresh", () => {
  test("an empty root has no jobs", async () => {
    const store = open();
    await store.refresh();
    expect(store.list()).toEqual([]);
    expect(store.queued()).toEqual([]);
    expect(store.get(id("a"))).toBeNull();
  });

  test("finds a job the command wrote", async () => {
    submit(id("a"));
    expect(await get(open(), id("a"))).toMatchObject({
      id: id("a"),
      argv: ["-mode", "batch", "-source", "build.tcl"],
      status: "queued",
      created: CREATED,
    });
  });

  test("finds a job written after the first look", async () => {
    const store = open();
    await store.refresh();
    submit(id("a"));
    await store.refresh();
    expect(ids(store.list())).toEqual([id("a")]);
  });

  test("ignores directories that are not jobs", async () => {
    submit(id("a"));
    for (const name of ["lost+found", "F".repeat(32), "e".repeat(31)]) {
      submit(name);
    }
    mkdirSync(join(root, id("b")));
    writeFileSync(join(root, id("c")), "a file");
    const store = open();
    await store.refresh();
    expect(ids(store.list())).toEqual([id("a")]);
  });

  test("survives a half-written state and reads it once it is whole", async () => {
    submit(id("a"));
    submit(id("b"), CREATED, `{"id":"${id("b")}","argv":["-mo`);
    submit(id("c"), CREATED, "");
    submit(id("d"), CREATED, '{"hello":1}');
    const store = open();
    await store.refresh();
    expect(ids(store.list())).toEqual([id("a")]);
    submit(id("b"), CREATED + 1);
    await store.refresh();
    expect(ids(store.list())).toEqual([id("b"), id("a")]);
  });
});

describe("JobStore order", () => {
  test("list is newest first and queued oldest first", async () => {
    submit(id("b"), 200);
    submit(id("a"), 300);
    submit(id("c"), 100);
    const store = open();
    await store.refresh();
    expect(ids(store.list())).toEqual([id("a"), id("b"), id("c")]);
    expect(ids(store.queued())).toEqual([id("c"), id("b"), id("a")]);
  });

  test("an order moves a job in the queue and not in the list", async () => {
    submit(id("a"), 100);
    submit(id("b"), 200);
    submit(id("c"), 300);
    const store = open();
    await store.refresh();
    await store.update(id("c"), { order: 50 });
    expect(ids(store.queued())).toEqual([id("c"), id("a"), id("b")]);
    await store.update(id("c"), { order: 150 });
    expect(ids(store.queued())).toEqual([id("a"), id("c"), id("b")]);
    expect(ids(store.list())).toEqual([id("c"), id("b"), id("a")]);
  });

  test("only queued jobs are in the queue", async () => {
    submit(id("a"), 100);
    submit(id("b"), 200);
    const store = open();
    await store.refresh();
    await store.update(id("a"), { status: "running", started: 150 });
    expect(ids(store.queued())).toEqual([id("b")]);
    expect(store.running()?.id).toBe(id("a"));
    expect(ids(store.list())).toEqual([id("b"), id("a")]);
  });
});

describe("JobStore.update", () => {
  test("keeps the other fields, in memory and on disk", async () => {
    submit(id("a"));
    const store = open();
    const before = await get(store, id("a"));
    const after = await store.update(id("a"), { label: "timing fix" });
    expect(after).toEqual({ ...before, label: "timing fix" });
    expect(store.get(id("a"))).toEqual(after);
    expect(await get(open(), id("a"))).toEqual(after);
  });

  test("keeps every one of several concurrent updates", async () => {
    submit(id("a"));
    const store = open();
    await store.refresh();
    await Promise.all([
      store.update(id("a"), { label: "x" }),
      store.update(id("a"), { status: "running" }),
      store.update(id("a"), { started: CREATED + 1 }),
      store.update(id("a"), { order: 7 }),
    ]);
    expect(await get(open(), id("a"))).toMatchObject({
      label: "x",
      status: "running",
      started: CREATED + 1,
      order: 7,
    });
  });

  test("a reader never sees a partial file", async () => {
    submit(id("a"));
    const store = open();
    await store.refresh();
    let writing = true;
    const updates = (async () => {
      for (let turn = 0; turn < 60; turn++) {
        await store.update(id("a"), { label: `${turn}`.repeat(20_000) });
      }
      writing = false;
    })();
    let reads = 0;
    while (writing) {
      jobRecordSchema.parse(
        JSON.parse(readFileSync(statePath(id("a")), "utf8")),
      );
      reads++;
      await Bun.sleep(0);
    }
    await updates;
    expect(reads).toBeGreaterThan(0);
  });
});

describe("JobStore.remove and cancelRequested", () => {
  test("remove deletes the job and its directory", async () => {
    submit(id("a"));
    submit(id("b"));
    const store = open();
    await store.refresh();
    await store.remove(id("a"));
    expect(existsSync(join(root, id("a")))).toBe(false);
    expect(store.get(id("a"))).toBeNull();
    await store.refresh();
    expect(ids(store.list())).toEqual([id("b")]);
  });

  test("a cancel file asks for a cancel", async () => {
    submit(id("a"));
    const store = open();
    await store.refresh();
    expect(store.cancelRequested(id("a"))).toBe(false);
    writeFileSync(join(root, id("a"), "cancel"), "");
    expect(store.cancelRequested(id("a"))).toBe(true);
  });
});

describe("JobStore.view", () => {
  test("a job the command wrote is a valid job", async () => {
    submit(id("a"));
    const store = open();
    const view = store.view(await get(store, id("a")));
    expect(vivadoJobSchema.safeParse(view).error).toBeUndefined();
    expect(view).toMatchObject({
      id: id("a"),
      projectId: null,
      status: "queued",
      position: 1,
      startedAt: null,
      finishedAt: null,
    });
    expect(Date.parse(view.createdAt)).toBe(CREATED * 1000);
  });

  test("a fractional time is a valid job too", async () => {
    submit(id("a"), CREATED + 0.123456);
    const store = open();
    const view = store.view(await get(store, id("a")));
    expect(vivadoJobSchema.safeParse(view).error).toBeUndefined();
  });

  test("positions follow the queue, and only queued jobs have one", async () => {
    submit(id("a"), 100);
    submit(id("b"), 200);
    submit(id("c"), 300);
    const store = open();
    await store.refresh();
    await store.update(id("a"), { status: "running", started: 110 });
    await store.update(id("c"), { order: 1 });
    const position = (job: string) => {
      const record = store.get(job);
      return record && store.view(record).position;
    };
    expect(position(id("a"))).toBeNull();
    expect(position(id("c"))).toBe(1);
    expect(position(id("b"))).toBe(2);
  });

  test.each(["succeeded", "failed", "cancelled", "interrupted"] as const)(
    "a %s job is valid and has no position",
    async (status) => {
      submit(id("a"));
      const store = open();
      await store.refresh();
      const record = await store.update(id("a"), {
        status,
        started: CREATED + 5,
        finished: CREATED + 65,
        code: status === "succeeded" ? 0 : 1,
      });
      const view = store.view(record);
      expect(vivadoJobSchema.safeParse(view).error).toBeUndefined();
      expect(view.position).toBeNull();
      expect(Date.parse(view.startedAt ?? "")).toBe((CREATED + 5) * 1000);
      expect(Date.parse(view.finishedAt ?? "")).toBe((CREATED + 65) * 1000);
    },
  );
});

describe("JobStore.removeAbandoned", () => {
  const HOUR = 3_600_000;
  function age(name: string, ms: number) {
    const then = new Date(Date.now() - ms);
    utimesSync(join(root, name), then, then);
  }
  function unfinished(name: string, ms: number) {
    mkdirSync(join(root, name, "work"), { recursive: true });
    writeFileSync(join(root, name, "work/top.v"), "");
    age(name, ms);
  }
  const left = () => readdirSync(root).sort();

  test("removes what was cut short more than a day ago, and nothing else", async () => {
    unfinished(id("a"), 25 * HOUR);
    unfinished(id("b"), 23 * HOUR);
    submit(id("c"));
    age(id("c"), 100 * HOUR);
    submit(id("d"), CREATED, "{half");
    age(id("d"), 100 * HOUR);
    unfinished("lost+found", 100 * HOUR);
    unfinished("e".repeat(31), 100 * HOUR);
    unfinished("F".repeat(32), 100 * HOUR);
    const before = left();
    await open().removeAbandoned();
    expect(left()).toEqual(before.filter((name) => name !== id("a")));
  });

  test("leaves a file with a job's name alone", async () => {
    writeFileSync(join(root, id("a")), "a file");
    age(id("a"), 100 * HOUR);
    await open().removeAbandoned();
    expect(left()).toEqual([id("a")]);
  });

  test("the age can be given", async () => {
    unfinished(id("a"), 2 * HOUR);
    unfinished(id("b"), HOUR / 2);
    await open().removeAbandoned(HOUR);
    expect(left()).toEqual([id("b")]);
  });

  test("an empty root is fine", async () => {
    await open().removeAbandoned();
    expect(left()).toEqual([]);
  });
});
