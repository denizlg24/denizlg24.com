import { EventEmitter } from "node:events";
import {
  CODING_RUN_TERMINAL_MAX_CHARS,
  CODING_RUN_TERMINAL_PAGE_CHARS,
  CODING_RUN_TERMINAL_WAIT_MS,
  type CodingRunTerminalPage,
  type RunnerTerminalInputResponse,
  type RunnerTerminalRequest,
  type TerminalInputEvent,
} from "@repo/schemas";
import { Types } from "mongoose";
import { connectDB } from "@/lib/mongodb";
import { CodingRunModel } from "@/models/CodingRun";
import { CodingRunTerminalChunkModel } from "@/models/CodingRunTerminalChunk";
import { CodingRunTerminalInputModel } from "@/models/CodingRunTerminalInput";
import { SprintError } from "./service";

const POLL_INTERVAL_MS = 150;
const WAIT_MARGIN_MS = 2_000;
const APPEND_CAS_ATTEMPTS = 8;
const INPUT_BATCH = 100;
const DUPLICATE_KEY = 11000;

declare global {
  var sprintTerminalWake: EventEmitter | undefined;
}

/** One emitter per process, however many route bundles import this module. */
function wakeEmitter(): EventEmitter {
  if (!globalThis.sprintTerminalWake) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(0);
    globalThis.sprintTerminalWake = emitter;
  }
  return globalThis.sprintTerminalWake;
}

function wake(runId: string) {
  wakeEmitter().emit(runId);
}

function runObjectId(runId: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(runId)) {
    throw new SprintError(404, "NOT_FOUND", "Run not found");
  }
  return new Types.ObjectId(runId);
}

async function loadTerminalRun(runId: string) {
  await connectDB();
  const run = await CodingRunModel.findById(runObjectId(runId))
    .select("status terminalEnd")
    .lean();
  if (!run) throw new SprintError(404, "NOT_FOUND", "Run not found");
  return run;
}

function pause(ms: number, runId: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const emitter = wakeEmitter();
    const done = () => {
      clearTimeout(timer);
      emitter.off(runId, done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    emitter.on(runId, done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Re-checks until `check` returns a value, the wait runs out or the caller leaves. */
async function longPoll<T>(
  runId: string,
  signal: AbortSignal,
  check: () => Promise<T | null>,
  fallback: () => Promise<T>,
): Promise<T> {
  const deadline =
    Date.now() + Math.max(0, CODING_RUN_TERMINAL_WAIT_MS - WAIT_MARGIN_MS);
  for (;;) {
    const found = await check();
    if (found !== null) return found;
    const left = deadline - Date.now();
    if (left <= 0 || signal.aborted) return fallback();
    await pause(Math.min(POLL_INTERVAL_MS, left), runId, signal);
  }
}

// ── Output ─────────────────────────────────────────────────────────────────

interface PlannedChunk {
  offset: number;
  data: string;
}

/**
 * The next piece of the request that lies past `end`: a straddling chunk is
 * cut at `end`; one starting past it keeps its own offset, so web's offsets
 * stay the runner's and the hole is a deliberate gap.
 */
function nextPiece(
  chunks: RunnerTerminalRequest["chunks"],
  end: number,
): PlannedChunk | null {
  for (const chunk of chunks) {
    if (chunk.offset + chunk.data.length <= end) continue;
    if (chunk.offset >= end) return chunk;
    return { offset: end, data: chunk.data.slice(end - chunk.offset) };
  }
  return null;
}

async function pruneTail(runId: Types.ObjectId, end: number) {
  await CodingRunTerminalChunkModel.deleteMany({
    runId,
    end: { $lte: end - CODING_RUN_TERMINAL_MAX_CHARS },
  });
}

function isDuplicateKey(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && error.code === DUPLICATE_KEY
  );
}

async function advanceEnd(
  id: Types.ObjectId,
  from: number,
  to: number,
): Promise<boolean> {
  const result = await CodingRunModel.updateOne(
    {
      _id: id,
      status: "running",
      terminalEnd: from === 0 ? { $in: [0, null] } : from,
    },
    { $set: { terminalEnd: to, terminal: true } },
  );
  return result.matchedCount === 1;
}

/**
 * Write-then-claim. The chunk document is the claim on its offset (unique
 * index), and `terminalEnd` moves forward only after it exists, so readers,
 * who never look past `terminalEnd`, never see a hole a crash left behind.
 * A document stranded past `terminalEnd` is adopted by the next append that
 * meets it: its content is the same stream, so the end simply moves on to it.
 * Stored chunks below `terminalEnd` are contiguous except for gaps made by a
 * chunk that started past the end held.
 */
export async function appendTerminalOutput(
  runId: string,
  input: RunnerTerminalRequest,
): Promise<{ end: number }> {
  await connectDB();
  const id = runObjectId(runId);
  let advanced = false;
  let conflicts = 0;
  while (conflicts < APPEND_CAS_ATTEMPTS) {
    const run = await CodingRunModel.findById(id)
      .select("status terminalEnd")
      .lean();
    if (!run) throw new SprintError(404, "NOT_FOUND", "Run not found");
    if (run.status !== "running") {
      throw new SprintError(409, "NOT_LIVE", "The run is no longer running");
    }
    const end = run.terminalEnd ?? 0;
    const piece = nextPiece(input.chunks, end);
    if (!piece) {
      if (advanced) wake(runId);
      return { end };
    }
    const next = piece.offset + piece.data.length;
    try {
      await CodingRunTerminalChunkModel.create({
        runId: id,
        offset: piece.offset,
        data: piece.data,
        end: next,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const stranded = await CodingRunTerminalChunkModel.findOne({
        runId: id,
        offset: piece.offset,
      }).lean();
      if (stranded && stranded.end > end) {
        await advanceEnd(id, end, stranded.end);
      }
      conflicts += 1;
      continue;
    }
    if (await advanceEnd(id, end, next)) {
      advanced = true;
      await pruneTail(id, next);
    } else {
      conflicts += 1;
    }
  }
  throw new SprintError(409, "CONFLICT", "Concurrent terminal appends");
}

export async function clearTerminalInput(runId: Types.ObjectId) {
  await CodingRunTerminalInputModel.deleteMany({ runId });
}

async function readPage(
  id: Types.ObjectId,
  after: number,
): Promise<{ page: Omit<CodingRunTerminalPage, "live">; empty: boolean }> {
  const run = await CodingRunModel.findById(id).select("terminalEnd").lean();
  const end = run?.terminalEnd ?? 0;
  const from = Math.min(after, end);
  const chunks = await CodingRunTerminalChunkModel.find({
    runId: id,
    end: { $gt: from },
    offset: { $lt: end },
  })
    .sort({ offset: 1 })
    .limit(Math.ceil(CODING_RUN_TERMINAL_PAGE_CHARS / 1_000) + 2)
    .lean();
  let position = from;
  let truncated = false;
  let data = "";
  for (const chunk of chunks) {
    if (chunk.offset > position) {
      if (data.length > 0) break;
      truncated = true;
      position = chunk.offset;
    }
    const room = CODING_RUN_TERMINAL_PAGE_CHARS - data.length;
    if (room <= 0) break;
    const stop = Math.min(chunk.end, end, position + room);
    if (stop <= position) continue;
    data += chunk.data.slice(position - chunk.offset, stop - chunk.offset);
    position = stop;
  }
  return {
    page: { cursor: position, truncated, data },
    empty: data.length === 0 && !truncated,
  };
}

export async function readTerminal(
  runId: string,
  after: number,
  wait: boolean,
  signal: AbortSignal,
): Promise<CodingRunTerminalPage> {
  const initial = await loadTerminalRun(runId);
  const id = runObjectId(runId);
  const liveNow = async () => {
    const run = await CodingRunModel.findById(id).select("status").lean();
    return run?.status === "running";
  };
  const first = await readPage(id, after);
  if (!wait || !first.empty || initial.status !== "running") {
    return { ...first.page, live: initial.status === "running" };
  }
  return longPoll(
    runId,
    signal,
    async () => {
      const { page, empty } = await readPage(id, after);
      if (!empty) return { ...page, live: await liveNow() };
      const live = await liveNow();
      return live ? null : { ...page, live };
    },
    async () => ({ ...first.page, live: await liveNow() }),
  );
}

// ── Input ──────────────────────────────────────────────────────────────────

export async function enqueueTerminalInput(
  runId: string,
  event: TerminalInputEvent,
): Promise<void> {
  await connectDB();
  const id = runObjectId(runId);
  const run = await CodingRunModel.findOneAndUpdate(
    { _id: id, status: "running" },
    { $inc: { terminalInputSeq: 1 } },
    { returnDocument: "after", projection: { terminalInputSeq: 1 } },
  );
  if (!run) {
    const exists = await CodingRunModel.exists({ _id: id });
    if (!exists) throw new SprintError(404, "NOT_FOUND", "Run not found");
    throw new SprintError(409, "NOT_LIVE", "The run is not running");
  }
  await CodingRunTerminalInputModel.create({
    runId: id,
    seq: run.terminalInputSeq,
    event,
  });
  wake(runId);
}

/** Deleting is the claim: an event goes to whichever pull removed it. */
async function takeInputs(id: Types.ObjectId): Promise<TerminalInputEvent[]> {
  const pending = await CodingRunTerminalInputModel.find({ runId: id })
    .sort({ seq: 1 })
    .limit(INPUT_BATCH)
    .lean();
  const taken: TerminalInputEvent[] = [];
  for (const input of pending) {
    const removed = await CodingRunTerminalInputModel.deleteOne({
      _id: input._id,
    });
    if (removed.deletedCount === 1) taken.push(input.event);
  }
  return taken;
}

export async function pullTerminalInput(
  runId: string,
  signal: AbortSignal,
): Promise<RunnerTerminalInputResponse> {
  const initial = await loadTerminalRun(runId);
  if (initial.status !== "running") return { events: [], live: false };
  const id = runObjectId(runId);
  return longPoll<RunnerTerminalInputResponse>(
    runId,
    signal,
    async () => {
      const run = await CodingRunModel.findById(id).select("status").lean();
      if (run?.status !== "running") return { events: [], live: false };
      const events = await takeInputs(id);
      return events.length > 0 ? { events, live: true } : null;
    },
    async () => ({ events: [], live: true }),
  );
}
