import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import {
  CODING_RUN_TERMINAL_MAX_CHARS,
  CODING_RUN_TERMINAL_PAGE_CHARS,
  CODING_RUN_TERMINAL_WAIT_MS,
  codingRunTerminalPageSchema,
  createSprintSchema,
  createSprintSlotSchema,
  RUNNER_LEASE_MS,
  type RunnerTerminalChunk,
  runnerCompleteRequestSchema,
  runnerStartRequestSchema,
  runnerTerminalInputResponseSchema,
  type TerminalInputEvent,
} from "@repo/schemas";
import type { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";
import type { AdminSession } from "@/lib/require-admin";
import {
  clearMongo,
  sprintMongoTestsEnabled,
  startMongo,
  stopMongo,
} from "./mongo.test-util";

/*
 * The terminal relay against a real mongod. Off by default like the other
 * sprint suites; `bun run test:mongo` in apps/web runs it.
 */
mock.module("server-only", () => ({}));
mock.module("./push", () => ({ pushSprint: () => {} }));

const RUNNER_CLIENT_ID = "terminal-test-runner";
process.env.AGENT_RUNNER_CLIENT_ID = RUNNER_CLIENT_ID;
const ownerSession: AdminSession = {
  user: { email: "owner", role: "admin" },
  via: "session",
};
const runnerSession: AdminSession = {
  user: { email: `client:${RUNNER_CLIENT_ID}`, role: "admin" },
  via: "oauth",
};
let session: AdminSession | null = ownerSession;
mock.module("@/lib/require-admin", () => ({
  getAdminSession: mock(async () => session),
  requireAdmin: mock(async () =>
    session
      ? null
      : NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  ),
}));

const SHA = "b".repeat(40);
const MISSING_RUN = "0123456789abcdef01234567";

async function modules() {
  const [service, runner, terminal] = await Promise.all([
    import("./service"),
    import("./runner"),
    import("./terminal"),
  ]);
  return { ...service, ...runner, ...terminal };
}

async function claimedRun() {
  const { activateSprint, claimRuns, createSlot, createSprint } =
    await modules();
  const sprint = await createSprint(
    createSprintSchema.parse({
      title: "Terminal relay",
      repo: "denizlg24/sprint-e2e",
    }),
  );
  await activateSprint(sprint.id);
  const at = new Date(Date.now() - 5 * 60_000);
  await createSlot(
    sprint.id,
    createSprintSlotSchema.parse({
      at: at.toISOString(),
      kind: "implement",
      title: "Interactive",
      task: "Do the thing",
    }),
  );
  const claim = await claimRuns({
    runnerId: "r",
    capacity: 1,
    admissible: true,
  });
  const runId = claim.runs[0]?.runId;
  if (!runId) throw new Error("no run was claimed");
  return { sprintId: sprint.id, runId };
}

async function runningRun() {
  const { startRun } = await modules();
  const run = await claimedRun();
  await startRun(
    run.runId,
    runnerStartRequestSchema.parse({
      baseSha: SHA,
      workspacePath: "/runs/x",
      runnerVersion: "1",
    }),
  );
  return run;
}

async function finish(runId: string) {
  const { completeRun } = await modules();
  await completeRun(
    runId,
    runnerCompleteRequestSchema.parse({
      status: "failed",
      failure: { code: "harness-error", message: "ended" },
    }),
  );
}

/** Output whose every character depends on its absolute offset. */
const PATTERN = Array.from({ length: 9_973 }, (_, index) =>
  String.fromCharCode(97 + ((index * 7_919 + (index >> 3)) % 26)),
).join("");

function textAt(start: number, length: number): string {
  const from = start % PATTERN.length;
  const copies = Math.ceil((from + length) / PATTERN.length) + 1;
  return PATTERN.repeat(copies).slice(from, from + length);
}

function chunk(offset: number, data: string): RunnerTerminalChunk {
  return { offset, data };
}

async function readAll(runId: string, after = 0) {
  const { readTerminal } = await modules();
  return readTerminal(runId, after, false, new AbortController().signal);
}

function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

/** Resolves to "pending" if `promise` has not settled within `ms`. */
async function stillPending(promise: Promise<unknown>, ms: number) {
  const timer = new Promise<"pending">((resolve) =>
    setTimeout(() => resolve("pending"), ms),
  );
  return Promise.race([promise.then(() => "settled" as const), timer]);
}

const PROMPT_MS = 3_000;

describe.skipIf(!sprintMongoTestsEnabled)("sprint terminal relay", () => {
  let server: MongoMemoryServer;

  beforeAll(async () => {
    server = await startMongo("sprints-terminal-test");
  }, 600_000);

  afterAll(async () => {
    await stopMongo(server);
  });

  beforeEach(async () => {
    await clearMongo();
    session = ownerSession;
  });

  describe("runner append", () => {
    test("contiguous chunks grow end by their length and read back concatenated", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      expect(
        await appendTerminalOutput(runId, {
          chunks: [chunk(0, "hello "), chunk(6, "world")],
        }),
      ).toEqual({ end: 11 });
      expect(
        await appendTerminalOutput(runId, { chunks: [chunk(11, "!\r\n")] }),
      ).toEqual({ end: 14 });
      const page = await readAll(runId);
      expect(page.data).toBe("hello world!\r\n");
      expect(page.cursor).toBe(14);
      expect(page.truncated).toBe(false);
    });

    test("a resent range already held changes nothing and returns the same end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, {
        chunks: [chunk(0, "hello "), chunk(6, "world")],
      });
      expect(
        await appendTerminalOutput(runId, {
          chunks: [chunk(0, "hello "), chunk(6, "world")],
        }),
      ).toEqual({ end: 11 });
      expect(
        await appendTerminalOutput(runId, { chunks: [chunk(3, "lo")] }),
      ).toEqual({ end: 11 });
      expect((await readAll(runId)).data).toBe("hello world");
    });

    test("a chunk straddling end stores only its part beyond end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, {
        chunks: [chunk(0, "hello world!")],
      });
      expect(
        await appendTerminalOutput(runId, {
          chunks: [chunk(6, "world!XYZ")],
        }),
      ).toEqual({ end: 15 });
      expect((await readAll(runId)).data).toBe("hello world!XYZ");
    });

    test("a replay from offset 0 after a restart only adds what lies past end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "abc")] });
      expect(
        await appendTerminalOutput(runId, {
          chunks: [chunk(0, "ab"), chunk(2, "cdef")],
        }),
      ).toEqual({ end: 6 });
      expect((await readAll(runId)).data).toBe("abcdef");
    });

    test("a chunk starting beyond end is stored at its own offset", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      expect(
        await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] }),
      ).toEqual({ end: 23 });
    });

    test("a read from before a gap stops at the gap", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] });
      expect(await readAll(runId, 0)).toEqual({
        cursor: 5,
        truncated: false,
        data: "hello",
        live: true,
      });
      expect(await readAll(runId, 2)).toEqual({
        cursor: 5,
        truncated: false,
        data: "llo",
        live: true,
      });
    });

    test("a read at or inside a gap is truncated and restarts at the next chunk", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] });
      const atGap = {
        cursor: 23,
        truncated: true,
        data: "abc",
        live: true,
      };
      expect(await readAll(runId, 5)).toEqual(atGap);
      expect(await readAll(runId, 12)).toEqual(atGap);
      expect(await readAll(runId, 19)).toEqual(atGap);
    });

    test("a read inside the chunk after a gap is not truncated", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] });
      expect(await readAll(runId, 21)).toEqual({
        cursor: 23,
        truncated: false,
        data: "bc",
        live: true,
      });
    });

    test("a replay from 0 after a gap ignores every chunk wholly below end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] });
      expect(
        await appendTerminalOutput(runId, {
          chunks: [
            chunk(0, "HELLO"),
            chunk(5, "x".repeat(15)),
            chunk(20, "ABC"),
            chunk(23, "!"),
          ],
        }),
      ).toEqual({ end: 24 });
      expect((await readAll(runId, 0)).data).toBe("hello");
      expect(await readAll(runId, 5)).toEqual({
        cursor: 24,
        truncated: true,
        data: "abc!",
        live: true,
      });
    });

    test("a chunk straddling end after a gap is cut at end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      await appendTerminalOutput(runId, { chunks: [chunk(20, "abc")] });
      expect(
        await appendTerminalOutput(runId, { chunks: [chunk(21, "BCXY")] }),
      ).toEqual({ end: 25 });
      expect(await readAll(runId, 20)).toEqual({
        cursor: 25,
        truncated: false,
        data: "abcXY",
        live: true,
      });
    });

    test("concurrent appends of the same range store it once", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      const results = await Promise.all([
        appendTerminalOutput(runId, { chunks: [chunk(0, "abc")] }),
        appendTerminalOutput(runId, { chunks: [chunk(0, "abc")] }),
      ]);
      expect(results).toEqual([{ end: 3 }, { end: 3 }]);
      expect(await readAll(runId, 0)).toEqual({
        cursor: 3,
        truncated: false,
        data: "abc",
        live: true,
      });
    });

    test("reads racing appends never return data past the end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      const step = 10;
      const steps = 30;
      const finalText = textAt(0, step * steps);
      const appends = (async () => {
        for (let index = 0; index < steps; index += 1) {
          await appendTerminalOutput(runId, {
            chunks: [chunk(index * step, textAt(index * step, step))],
          });
        }
      })();
      const pages: { cursor: number; data: string; truncated: boolean }[] = [];
      let appending = true;
      const finished = appends.then(() => {
        appending = false;
      });
      while (appending) pages.push(await readAll(runId, 0));
      await finished;
      expect(pages.length).toBeGreaterThan(0);
      for (const page of pages) {
        expect(page.truncated).toBe(false);
        expect(page.cursor).toBe(page.data.length);
        expect(page.cursor).toBeLessThanOrEqual(finalText.length);
        expect(finalText.startsWith(page.data)).toBe(true);
      }
      expect((await readAll(runId, 0)).data).toBe(finalText);
    });

    test("a queued run refuses output with 409 NOT_LIVE", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await claimedRun();
      expect(
        await failure(appendTerminalOutput(runId, { chunks: [chunk(0, "x")] })),
      ).toMatchObject({ status: 409, code: "NOT_LIVE" });
    });

    test("a finished run refuses output with 409 NOT_LIVE", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await finish(runId);
      expect(
        await failure(appendTerminalOutput(runId, { chunks: [chunk(0, "x")] })),
      ).toMatchObject({ status: 409, code: "NOT_LIVE" });
    });

    test("an unknown or malformed run id is 404", async () => {
      const { appendTerminalOutput } = await modules();
      expect(
        await failure(
          appendTerminalOutput(MISSING_RUN, { chunks: [chunk(0, "x")] }),
        ),
      ).toMatchObject({ status: 404 });
      expect(
        await failure(
          appendTerminalOutput("not-an-id", { chunks: [chunk(0, "x")] }),
        ),
      ).toMatchObject({ status: 404 });
    });

    test("the serialized run reports terminal only after the first accepted chunk", async () => {
      const { appendTerminalOutput, getRun } = await modules();
      const { runId } = await runningRun();
      expect((await getRun(runId)).terminal ?? false).toBe(false);
      await appendTerminalOutput(runId, { chunks: [chunk(0, "$ ")] });
      expect((await getRun(runId)).terminal).toBe(true);
    });

    test("past the bound the oldest output is dropped and the newest stays readable", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      const size = 500_000;
      const requests = 5;
      let end = 0;
      for (let request = 0; request < requests; request += 1) {
        const first = textAt(end, size);
        const second = textAt(end + size, size);
        const result = await appendTerminalOutput(runId, {
          chunks: [chunk(end, first), chunk(end + size, second)],
        });
        end += 2 * size;
        expect(result).toEqual({ end });
      }
      expect(end).toBeGreaterThan(CODING_RUN_TERMINAL_MAX_CHARS);

      const head = await readAll(runId, 0);
      const start = head.cursor - head.data.length;
      expect(head.truncated).toBe(true);
      expect(start).toBeGreaterThan(0);
      expect(start).toBeLessThanOrEqual(end - CODING_RUN_TERMINAL_MAX_CHARS);
      expect(head.data.length).toBeGreaterThan(0);
      expect(head.data.length).toBeLessThanOrEqual(
        CODING_RUN_TERMINAL_PAGE_CHARS,
      );
      expect(head.data).toBe(textAt(start, head.data.length));

      const tail = await readAll(runId, end - 100);
      expect(tail.truncated).toBe(false);
      expect(tail.data).toBe(textAt(end - 100, 100));
      expect(tail.cursor).toBe(end);
    }, 60_000);
  });

  describe("owner read", () => {
    test("reads from after, with cursor after plus the data read", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, {
        chunks: [chunk(0, "0123456789"), chunk(10, "abcdef")],
      });
      expect(await readAll(runId, 4)).toEqual({
        cursor: 16,
        truncated: false,
        data: "456789abcdef",
        live: true,
      });
      expect(await readAll(runId, 12)).toEqual({
        cursor: 16,
        truncated: false,
        data: "cdef",
        live: true,
      });
    });

    test("reading at or past end is empty with cursor at end", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "abc")] });
      const atEnd = await readAll(runId, 3);
      expect(atEnd.data).toBe("");
      expect(atEnd.cursor).toBe(3);
      const past = await readAll(runId, 50);
      expect(past.data).toBe("");
      expect(past.cursor).toBe(3);
      expect(past.truncated).toBe(false);
    });

    test("a running run with no output yet reads empty at cursor 0", async () => {
      const { runId } = await runningRun();
      expect(await readAll(runId, 0)).toEqual({
        cursor: 0,
        truncated: false,
        data: "",
        live: true,
      });
    });

    test("one page holds at most CODING_RUN_TERMINAL_PAGE_CHARS", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      const half = 300_000;
      await appendTerminalOutput(runId, {
        chunks: [chunk(0, textAt(0, half)), chunk(half, textAt(half, half))],
      });
      const first = await readAll(runId, 0);
      expect(first.data.length).toBe(CODING_RUN_TERMINAL_PAGE_CHARS);
      expect(first.data).toBe(textAt(0, CODING_RUN_TERMINAL_PAGE_CHARS));
      expect(first.cursor).toBe(CODING_RUN_TERMINAL_PAGE_CHARS);
      const second = await readAll(runId, first.cursor);
      expect(second.data).toBe(textAt(first.cursor, 2 * half - first.cursor));
      expect(second.cursor).toBe(2 * half);
    }, 30_000);

    test("a finished run is still readable with live false", async () => {
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "bye\r\n")] });
      await finish(runId);
      expect(await readAll(runId, 0)).toEqual({
        cursor: 5,
        truncated: false,
        data: "bye\r\n",
        live: false,
      });
    });

    test("a queued run reads with live false", async () => {
      const { runId } = await claimedRun();
      expect((await readAll(runId, 0)).live).toBe(false);
    });

    test("an unknown run is 404", async () => {
      expect(await failure(readAll(MISSING_RUN, 0))).toMatchObject({
        status: 404,
      });
    });

    test("waiting with nothing new returns as soon as the runner appends", async () => {
      const { appendTerminalOutput, readTerminal } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "$ ")] });
      const controller = new AbortController();
      const started = Date.now();
      const read = readTerminal(runId, 2, true, controller.signal);
      try {
        expect(await stillPending(read, 400)).toBe("pending");
        await appendTerminalOutput(runId, { chunks: [chunk(2, "ls\r\n")] });
        const page = await read;
        expect(Date.now() - started).toBeLessThan(400 + PROMPT_MS);
        expect(page).toEqual({
          cursor: 6,
          truncated: false,
          data: "ls\r\n",
          live: true,
        });
      } finally {
        controller.abort();
      }
    });

    test("waiting when output is already past after returns at once", async () => {
      const { appendTerminalOutput, readTerminal } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "ready")] });
      const controller = new AbortController();
      const started = Date.now();
      const page = await readTerminal(runId, 0, true, controller.signal);
      controller.abort();
      expect(Date.now() - started).toBeLessThan(PROMPT_MS);
      expect(page.data).toBe("ready");
    });
  });

  describe("owner input and runner pull", () => {
    test("the runner receives input and resize events in posting order", async () => {
      const { enqueueTerminalInput, pullTerminalInput } = await modules();
      const { runId } = await runningRun();
      const events: TerminalInputEvent[] = [
        { kind: "input", data: "ls" },
        { kind: "resize", cols: 120, rows: 40 },
        { kind: "input", data: "\r" },
      ];
      for (const event of events) await enqueueTerminalInput(runId, event);
      expect(
        await pullTerminalInput(runId, new AbortController().signal),
      ).toEqual({ events, live: true });
    });

    test("each event is delivered exactly once", async () => {
      const { enqueueTerminalInput, pullTerminalInput } = await modules();
      const { runId } = await runningRun();
      await enqueueTerminalInput(runId, { kind: "input", data: "y" });
      const first = await pullTerminalInput(
        runId,
        new AbortController().signal,
      );
      expect(first.events).toEqual([{ kind: "input", data: "y" }]);

      const controller = new AbortController();
      const second = pullTerminalInput(runId, controller.signal);
      setTimeout(() => controller.abort(), 300);
      expect(await second).toEqual({ events: [], live: true });
    });

    test("a pull returns at most 100 events and the rest on the next pull", async () => {
      const { enqueueTerminalInput, pullTerminalInput } = await modules();
      const { runId } = await runningRun();
      const events: TerminalInputEvent[] = Array.from(
        { length: 150 },
        (_, index) => ({ kind: "input", data: `e${index}` }),
      );
      for (const event of events) await enqueueTerminalInput(runId, event);
      const first = await pullTerminalInput(
        runId,
        new AbortController().signal,
      );
      expect(first.events).toEqual(events.slice(0, 100));
      const second = await pullTerminalInput(
        runId,
        new AbortController().signal,
      );
      expect(second.events).toEqual(events.slice(100));
    });

    test("a pending pull returns an event posted while it waits", async () => {
      const { enqueueTerminalInput, pullTerminalInput } = await modules();
      const { runId } = await runningRun();
      const controller = new AbortController();
      const started = Date.now();
      const pull = pullTerminalInput(runId, controller.signal);
      try {
        expect(await stillPending(pull, 400)).toBe("pending");
        await enqueueTerminalInput(runId, { kind: "input", data: "q" });
        const result = await pull;
        expect(Date.now() - started).toBeLessThan(400 + PROMPT_MS);
        expect(result).toEqual({
          events: [{ kind: "input", data: "q" }],
          live: true,
        });
      } finally {
        controller.abort();
      }
    });

    test("an aborted pull returns empty and live", async () => {
      const { pullTerminalInput } = await modules();
      const { runId } = await runningRun();
      const controller = new AbortController();
      const started = Date.now();
      const pull = pullTerminalInput(runId, controller.signal);
      setTimeout(() => controller.abort(), 200);
      expect(await pull).toEqual({ events: [], live: true });
      expect(Date.now() - started).toBeLessThan(
        Math.min(PROMPT_MS, CODING_RUN_TERMINAL_WAIT_MS),
      );
    });

    test("a pull on a run that is not running is empty and not live at once", async () => {
      const { pullTerminalInput } = await modules();
      const queued = await claimedRun();
      const started = Date.now();
      expect(
        await pullTerminalInput(queued.runId, new AbortController().signal),
      ).toEqual({ events: [], live: false });

      await clearMongo();
      const done = await runningRun();
      await finish(done.runId);
      expect(
        await pullTerminalInput(done.runId, new AbortController().signal),
      ).toEqual({ events: [], live: false });
      expect(Date.now() - started).toBeLessThan(PROMPT_MS + 2_000);
    });

    test("input to a run that is not running is 409", async () => {
      const { enqueueTerminalInput } = await modules();
      const queued = await claimedRun();
      expect(
        await failure(
          enqueueTerminalInput(queued.runId, { kind: "input", data: "x" }),
        ),
      ).toMatchObject({ status: 409 });

      await clearMongo();
      const done = await runningRun();
      await finish(done.runId);
      expect(
        await failure(
          enqueueTerminalInput(done.runId, {
            kind: "resize",
            cols: 80,
            rows: 24,
          }),
        ),
      ).toMatchObject({ status: 409 });
    });

    test("input to an unknown run is 404", async () => {
      const { enqueueTerminalInput } = await modules();
      expect(
        await failure(
          enqueueTerminalInput(MISSING_RUN, { kind: "input", data: "x" }),
        ),
      ).toMatchObject({ status: 404 });
    });
  });

  describe("pending input when a run ends", () => {
    async function pendingInputCount() {
      const db = mongoose.connection.db;
      if (!db) throw new Error("no db");
      let total = 0;
      for (const collection of await db.collections()) {
        const name = collection.collectionName.toLowerCase();
        if (name.includes("terminal") && name.includes("input")) {
          total += await collection.countDocuments();
        }
      }
      return total;
    }

    async function runWithPendingInput() {
      const { enqueueTerminalInput } = await modules();
      const run = await runningRun();
      await enqueueTerminalInput(run.runId, { kind: "input", data: "late" });
      await enqueueTerminalInput(run.runId, {
        kind: "resize",
        cols: 80,
        rows: 24,
      });
      expect(await pendingInputCount()).toBe(2);
      return run;
    }

    const completions = [
      runnerCompleteRequestSchema.parse({
        status: "succeeded",
        result: {
          kind: "implement",
          summary: "done",
          changedAreas: [],
          testsRun: [],
        },
        headSha: SHA,
      }),
      runnerCompleteRequestSchema.parse({
        status: "failed",
        failure: { code: "harness-error", message: "ended" },
      }),
      runnerCompleteRequestSchema.parse({ status: "cancelled" }),
    ];

    for (const completion of completions) {
      test(`completing a run as ${completion.status} deletes its pending input`, async () => {
        const { completeRun, pullTerminalInput } = await modules();
        const { runId } = await runWithPendingInput();
        await completeRun(runId, completion);
        expect(await pendingInputCount()).toBe(0);
        expect(
          await pullTerminalInput(runId, new AbortController().signal),
        ).toEqual({ events: [], live: false });
      });
    }

    test("sweeping a lapsed run deletes its pending input", async () => {
      const { pullTerminalInput, sweepLapsedRuns } = await modules();
      const { runId } = await runWithPendingInput();
      const later = new Date(Date.now() + RUNNER_LEASE_MS + 60_000);
      expect(await sweepLapsedRuns(later)).toBe(1);
      expect(await pendingInputCount()).toBe(0);
      expect(
        await pullTerminalInput(runId, new AbortController().signal),
      ).toEqual({ events: [], live: false });
    });

    test("ending one run leaves another run's pending input alone", async () => {
      const { completeRun, enqueueTerminalInput, pullTerminalInput } =
        await modules();
      const ending = await runWithPendingInput();
      const other = await runningRun();
      await enqueueTerminalInput(other.runId, { kind: "input", data: "keep" });
      await completeRun(
        ending.runId,
        runnerCompleteRequestSchema.parse({ status: "cancelled" }),
      );
      expect(
        await pullTerminalInput(other.runId, new AbortController().signal),
      ).toEqual({ events: [{ kind: "input", data: "keep" }], live: true });
    });
  });

  describe("sprint deletion", () => {
    test("deleting the sprint removes its runs' terminal output", async () => {
      const { appendTerminalOutput, deleteSprint, readTerminal } =
        await modules();
      const { sprintId, runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "secret")] });
      await finish(runId);

      const db = mongoose.connection.db;
      if (!db) throw new Error("no db");
      const terminalCount = async () => {
        let total = 0;
        for (const collection of await db.collections()) {
          if (collection.collectionName.toLowerCase().includes("terminal")) {
            total += await collection.countDocuments();
          }
        }
        return total;
      };
      expect(await terminalCount()).toBeGreaterThanOrEqual(1);

      expect(await deleteSprint(sprintId)).toEqual({ deleted: true });
      expect(await terminalCount()).toBe(0);
      expect(
        await failure(
          readTerminal(runId, 0, false, new AbortController().signal),
        ),
      ).toMatchObject({ status: 404 });
    });
  });

  describe("routes", () => {
    async function routes() {
      const [runnerOutput, runnerInput, ownerRead, ownerInput] =
        await Promise.all([
          import("@/app/api/admin/sprints/runner/runs/[id]/terminal/route"),
          import(
            "@/app/api/admin/sprints/runner/runs/[id]/terminal/input/route"
          ),
          import("@/app/api/admin/sprints/runs/[runId]/terminal/route"),
          import("@/app/api/admin/sprints/runs/[runId]/terminal/input/route"),
        ]);
      return { runnerOutput, runnerInput, ownerRead, ownerInput };
    }

    const base = "http://localhost/api/admin/sprints";
    const runnerParams = (id: string) => ({ params: Promise.resolve({ id }) });
    const ownerParams = (runId: string) => ({
      params: Promise.resolve({ runId }),
    });
    const post = (url: string, body: unknown) =>
      new NextRequest(url, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });

    test("runner POST appends and answers ok with the end", async () => {
      const { runnerOutput } = await routes();
      const { runId } = await runningRun();
      session = runnerSession;
      const response = await runnerOutput.POST(
        post(`${base}/runner/runs/${runId}/terminal`, {
          chunks: [chunk(0, "abc"), chunk(3, "de")],
        }),
        runnerParams(runId),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, end: 5 });
    });

    test("runner POST on a queued run is 409 NOT_LIVE", async () => {
      const { runnerOutput } = await routes();
      const { runId } = await claimedRun();
      session = runnerSession;
      const response = await runnerOutput.POST(
        post(`${base}/runner/runs/${runId}/terminal`, {
          chunks: [chunk(0, "abc")],
        }),
        runnerParams(runId),
      );
      expect(response.status).toBe(409);
      expect(JSON.stringify(await response.json())).toContain("NOT_LIVE");
    });

    test("runner POST on an unknown run is 404", async () => {
      const { runnerOutput } = await routes();
      session = runnerSession;
      const response = await runnerOutput.POST(
        post(`${base}/runner/runs/${MISSING_RUN}/terminal`, {
          chunks: [chunk(0, "abc")],
        }),
        runnerParams(MISSING_RUN),
      );
      expect(response.status).toBe(404);
    });

    test("owner GET reads a page", async () => {
      const { ownerRead } = await routes();
      const { appendTerminalOutput } = await modules();
      const { runId } = await runningRun();
      await appendTerminalOutput(runId, { chunks: [chunk(0, "hello")] });
      const response = await ownerRead.GET(
        new NextRequest(`${base}/runs/${runId}/terminal?after=1&wait=0`),
        ownerParams(runId),
      );
      expect(response.status).toBe(200);
      const page = codingRunTerminalPageSchema.parse(await response.json());
      expect(page).toEqual({
        cursor: 5,
        truncated: false,
        data: "ello",
        live: true,
      });
    });

    test("owner GET with an invalid wait is 400", async () => {
      const { ownerRead } = await routes();
      const { runId } = await runningRun();
      const response = await ownerRead.GET(
        new NextRequest(`${base}/runs/${runId}/terminal?after=0&wait=2`),
        ownerParams(runId),
      );
      expect(response.status).toBe(400);
    });

    test("owner GET with a negative after is 400", async () => {
      const { ownerRead } = await routes();
      const { runId } = await runningRun();
      const response = await ownerRead.GET(
        new NextRequest(`${base}/runs/${runId}/terminal?after=-1&wait=0`),
        ownerParams(runId),
      );
      expect(response.status).toBe(400);
    });

    test("owner GET on an unknown run is 404", async () => {
      const { ownerRead } = await routes();
      const response = await ownerRead.GET(
        new NextRequest(`${base}/runs/${MISSING_RUN}/terminal?after=0&wait=0`),
        ownerParams(MISSING_RUN),
      );
      expect(response.status).toBe(404);
    });

    test("owner POST input reaches the runner's pull", async () => {
      const { ownerInput, runnerInput } = await routes();
      const { runId } = await runningRun();
      const sent = await ownerInput.POST(
        post(`${base}/runs/${runId}/terminal/input`, {
          kind: "resize",
          cols: 100,
          rows: 30,
        }),
        ownerParams(runId),
      );
      expect(sent.status).toBe(200);

      session = runnerSession;
      const pulled = await runnerInput.GET(
        new NextRequest(`${base}/runner/runs/${runId}/terminal/input`),
        runnerParams(runId),
      );
      expect(pulled.status).toBe(200);
      expect(
        runnerTerminalInputResponseSchema.parse(await pulled.json()),
      ).toEqual({
        events: [{ kind: "resize", cols: 100, rows: 30 }],
        live: true,
      });
    });

    test("owner POST input with an invalid body is 400", async () => {
      const { ownerInput } = await routes();
      const { runId } = await runningRun();
      for (const body of [
        { kind: "input", data: "" },
        { kind: "resize", cols: 1, rows: 24 },
        { kind: "paste", data: "x" },
      ]) {
        const response = await ownerInput.POST(
          post(`${base}/runs/${runId}/terminal/input`, body),
          ownerParams(runId),
        );
        expect(response.status).toBe(400);
      }
    });

    test("owner POST input on a run not running is 409", async () => {
      const { ownerInput } = await routes();
      const { runId } = await claimedRun();
      const response = await ownerInput.POST(
        post(`${base}/runs/${runId}/terminal/input`, {
          kind: "input",
          data: "x",
        }),
        ownerParams(runId),
      );
      expect(response.status).toBe(409);
    });

    test("owner POST input on an unknown run is 404", async () => {
      const { ownerInput } = await routes();
      const response = await ownerInput.POST(
        post(`${base}/runs/${MISSING_RUN}/terminal/input`, {
          kind: "input",
          data: "x",
        }),
        ownerParams(MISSING_RUN),
      );
      expect(response.status).toBe(404);
    });

    test("runner GET input on a finished run is empty and not live", async () => {
      const { runnerInput } = await routes();
      const { runId } = await runningRun();
      await finish(runId);
      session = runnerSession;
      const response = await runnerInput.GET(
        new NextRequest(`${base}/runner/runs/${runId}/terminal/input`),
        runnerParams(runId),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ events: [], live: false });
    });
  });
});
