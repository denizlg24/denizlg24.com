import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostJobSchema } from "@repo/schemas/cloud";
import { type JobRecord, JobStore, jobRecordSchema } from "./store";

const base = mkdtempSync(join(tmpdir(), "host-jobs-store-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let root: string;
let logged: string[];
const open = () => new JobStore(root, (message) => void logged.push(message));
async function reopened(): Promise<JobStore> {
  const store = open();
  await store.load();
  return store;
}

beforeEach(() => {
  root = mkdtempSync(join(base, "case-"));
  logged = [];
});

const id = (digit: string) => digit.repeat(32);

function record(patch: Partial<JobRecord> & { id: string }): JobRecord {
  return jobRecordSchema.parse({
    workspaceId: "proofs",
    command: "./run.sh",
    label: null,
    status: "queued",
    order: 1,
    cpus: 4,
    memoryGb: 8,
    weight: 100,
    timeoutMinutes: 60,
    interactive: false,
    resume: false,
    clone: false,
    attempts: 0,
    bootId: null,
    paused: false,
    cancelRequested: false,
    progressRule: null,
    progress: null,
    usage: null,
    createdAt: "2027-01-01T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    error: null,
    retryOf: null,
    ...patch,
  } satisfies JobRecord);
}

const ended = (digit: string, finishedAt: string) =>
  record({
    id: id(digit),
    status: "succeeded",
    attempts: 1,
    startedAt: "2027-01-01T10:00:00.000Z",
    finishedAt,
    exitCode: 0,
  });

const progress = {
  done: 3,
  total: 10,
  label: "layer",
  at: "2027-01-01T11:00:00.000Z",
  etaAt: null,
};
const usage = {
  cpus: 2.5,
  cpuSeconds: 100,
  memoryBytes: 1_000,
  memoryPeakBytes: 2_000,
};

describe("records", () => {
  test("survive a restart with everything in them", async () => {
    const store = open();
    const full = record({
      id: id("a"),
      command: "echo 'olá' \\\n && true",
      label: "first",
      status: "running",
      clone: true,
      bootId: "boot-1",
      paused: true,
      progressRule: { template: "layer {done}", total: 32 },
      progress,
      usage,
      startedAt: "2027-01-01T10:30:00.000Z",
    });
    await store.create(full);
    await store.create(record({ id: id("b"), order: -4.5 }));
    const again = await reopened();
    expect(again.get(id("a"))).toEqual(full);
    expect(again.get(id("b"))?.order).toBe(-4.5);
  });

  test("an update changes only what it names, and survives", async () => {
    const store = open();
    const before = record({ id: id("a"), label: "old" });
    await store.create(before);
    const updated = await store.update(id("a"), { label: "new" });
    expect(updated).toEqual({ ...before, label: "new" });
    expect(store.get(id("a"))).toEqual(updated);
    expect((await reopened()).get(id("a"))).toEqual(updated);
  });

  test("updates at once all count, the last one most", async () => {
    const store = open();
    await store.create(record({ id: id("a") }));
    await Promise.all([
      store.update(id("a"), { weight: 7 }),
      ...Array.from({ length: 50 }, (_, index) =>
        store.update(id("a"), { attempts: index }),
      ),
    ]);
    expect(store.get(id("a"))).toMatchObject({ weight: 7, attempts: 49 });
    expect((await reopened()).get(id("a"))).toMatchObject({
      weight: 7,
      attempts: 49,
    });
  });

  test("an unknown id is null", () => {
    expect(open().get(id("a"))).toBeNull();
  });

  test("a removed job is gone with its folder, for good", async () => {
    const store = open();
    await store.create(record({ id: id("a") }));
    writeFileSync(join(store.directory(id("a")), "log"), "output\n");
    await store.remove(id("a"));
    expect(store.get(id("a"))).toBeNull();
    expect(store.list()).toEqual([]);
    expect(existsSync(store.directory(id("a")))).toBe(false);
    expect((await reopened()).list()).toEqual([]);
  });
});

describe("note", () => {
  test("is seen at once but stored only with the next update", async () => {
    const store = open();
    await store.create(record({ id: id("a"), status: "running" }));
    store.note(id("a"), { progress, usage });
    expect(store.get(id("a"))).toMatchObject({ progress, usage });
    expect((await reopened()).get(id("a"))).toMatchObject({
      progress: null,
      usage: null,
    });
    await store.update(id("a"), { label: "x" });
    expect((await reopened()).get(id("a"))).toMatchObject({
      label: "x",
      progress,
      usage,
    });
  });
});

describe("list", () => {
  test("is running, queued by order, then the latest finished first", async () => {
    const store = open();
    const records = [
      ended("1", "2027-01-01T12:00:00.000Z"),
      record({ id: id("2"), order: 10 }),
      ended("3", "2027-01-01T14:00:00.000Z"),
      record({ id: id("4"), order: -2 }),
      record({
        id: id("5"),
        status: "running",
        startedAt: "2027-01-01T10:30:00.000Z",
      }),
      ended("6", "2027-01-01T13:00:00.000Z"),
      record({ id: id("7"), order: 9 }),
    ];
    for (const each of records) await store.create(each);
    const expected = ["5", "4", "7", "2", "3", "6", "1"].map(id);
    expect(store.list().map((job) => job.id)).toEqual(expected);
    expect(store.queued().map((job) => job.id)).toEqual(
      ["4", "7", "2"].map(id),
    );
    expect(store.running().map((job) => job.id)).toEqual([id("5")]);
    expect((await reopened()).list().map((job) => job.id)).toEqual(expected);
  });
});

describe("view", () => {
  test("numbers queued jobs and says only for the first why it waits", async () => {
    const store = open();
    const second = await store.create(record({ id: id("2"), order: 2 }));
    const first = await store.create(record({ id: id("1"), order: 1 }));
    expect(store.view(first, "cpus")).toMatchObject({
      position: 1,
      waitingFor: "cpus",
    });
    expect(store.view(second, "cpus")).toMatchObject({
      position: 2,
      waitingFor: null,
    });
    expect(store.view(first)).toMatchObject({ position: 1, waitingFor: null });
  });

  test("has no position for running and ended jobs", async () => {
    const store = open();
    const running = await store.create(
      record({ id: id("1"), status: "running" }),
    );
    const done = await store.create(ended("2", "2027-01-01T12:00:00.000Z"));
    for (const job of [running, done]) {
      expect(store.view(job, "memory")).toMatchObject({
        position: null,
        waitingFor: null,
      });
    }
  });

  test("is the contract's job and nothing internal", async () => {
    const store = open();
    const job = await store.create(
      record({
        id: id("1"),
        bootId: "boot-1",
        cancelRequested: true,
        clone: true,
      }),
    );
    const view = store.view(job);
    expect(hostJobSchema.strict().parse(view)).toEqual(view);
    for (const key of ["order", "cancelRequested", "bootId", "clone"]) {
      expect(view).not.toHaveProperty(key);
    }
  });
});

describe("load", () => {
  test.each([
    ["cut off", '{"id":"'],
    ["empty", ""],
    ["of another shape", '{"id":1}'],
  ])("keeps a state.json that is %s, and loads the others", async (_, text) => {
    const store = open();
    await store.create(record({ id: id("a") }));
    await store.create(record({ id: id("b") }));
    const state = join(store.directory(id("a")), "state.json");
    expect(existsSync(state)).toBe(true);
    writeFileSync(state, text);
    const again = await reopened();
    expect(logged).toHaveLength(1);
    expect(again.get(id("a"))).toBeNull();
    expect(again.list().map((job) => job.id)).toEqual([id("b")]);
    expect(readFileSync(state, "utf8")).toBe(text);
  });

  test("removes a job's folder without a state.json", async () => {
    const store = open();
    await store.create(record({ id: id("a") }));
    mkdirSync(store.directory(id("b")));
    writeFileSync(join(store.directory(id("b")), "log"), "x");
    const again = await reopened();
    expect(existsSync(store.directory(id("b")))).toBe(false);
    expect(again.list().map((job) => job.id)).toEqual([id("a")]);
  });
});
