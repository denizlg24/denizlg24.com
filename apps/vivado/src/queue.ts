import {
  mkdir,
  open,
  readFile,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  isVivadoJobActive,
  type MoveVivadoJobInput,
  type VivadoMessage,
  vivadoMessageSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { readMetrics } from "./artifacts";
import { type Containers, jobContainer } from "./containers";
import { AgentError } from "./errors";
import { isMissing, writeAtomic } from "./files";
import { LogReader } from "./log";
import { type JobRecord, type JobStore, queueKey } from "./store";

const TICK_MS = 1_000;
const STATE_WRITE_MS = 3_000;
const LOG_CHUNK = 4 * 1024 * 1024;
/** Read per look at the job, so one that never stops printing can be stopped. */
const LOG_PASS = 8 * LOG_CHUNK;
const MAX_LOG_BYTES = 1024 ** 3;
/** Below this the state of the job itself could not be written. */
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const queueStateSchema = z.object({ paused: z.boolean() });

const unixNow = () => Date.now() / 1_000;

export interface QueueOptions {
  store: JobStore;
  containers: Pick<Containers, "startJob" | "state" | "stop" | "remove">;
  statePath: string;
  /** Installed, licensed; a job waits while this is false. */
  ready: () => Promise<boolean>;
  onFinished: (record: JobRecord) => void;
  log: (message: string, error: unknown) => void;
}

/** Reads on from `offset`; returns the bytes and where they end. */
async function readFrom(path: string, offset: number): Promise<Uint8Array> {
  const handle = await open(path, "r").catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!handle) return new Uint8Array();
  try {
    const { size } = await handle.stat();
    const length = Math.min(LOG_CHUNK, Math.max(0, size - offset));
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export class Queue {
  paused = false;
  private stopping = false;
  private reader: { id: string; log: LogReader } | null = null;
  private loop: Promise<void> | null = null;

  constructor(private readonly options: QueueOptions) {}

  async start(): Promise<void> {
    try {
      const text = await readFile(this.options.statePath, "utf8");
      this.paused = queueStateSchema.parse(JSON.parse(text)).paused;
    } catch (error) {
      if (!isMissing(error)) this.options.log("unreadable queue state", error);
    }
    this.loop = this.work();
  }

  /** Leaves a running job running; the next start picks it up again. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
  }

  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    await writeAtomic(this.options.statePath, JSON.stringify({ paused }));
  }

  async cancel(id: string): Promise<JobRecord> {
    const { store } = this.options;
    const record = this.require(id);
    if (!isVivadoJobActive(record.status)) return record;
    await writeFile(join(store.directory(id), "cancel"), "");
    // It may have started during the write; the marker stops it then.
    const current = this.require(id);
    return current.status === "queued"
      ? this.finish(current, { status: "cancelled" })
      : current;
  }

  async move(id: string, to: MoveVivadoJobInput["to"]): Promise<JobRecord> {
    const { store } = this.options;
    const queued = store.queued();
    const from = queued.findIndex((record) => record.id === id);
    const record = queued[from];
    if (!record) {
      this.require(id);
      throw new AgentError(409, "NOT_QUEUED", "The job is not queued");
    }
    const target = {
      front: 0,
      up: Math.max(0, from - 1),
      down: Math.min(queued.length - 1, from + 1),
      back: queued.length - 1,
    }[to];
    if (target === from) return record;
    queued.splice(from, 1);
    queued.splice(target, 0, record);
    const before = queued[target - 1];
    const after = queued[target + 1];
    const order =
      before && after
        ? (queueKey(before) + queueKey(after)) / 2
        : after
          ? queueKey(after) - 1
          : before
            ? queueKey(before) + 1
            : queueKey(record);
    return store.update(id, { order });
  }

  /** Ahead of everything queued. */
  frontOrder(): number | null {
    const first = this.options.store.queued()[0];
    return first ? queueKey(first) - 1 : null;
  }

  async messages(record: JobRecord): Promise<VivadoMessage[]> {
    if (this.reader?.id === record.id) return this.reader.log.messages;
    const directory = this.options.store.directory(record.id);
    try {
      const text = await readFile(join(directory, "messages.json"), "utf8");
      return z.array(vivadoMessageSchema).parse(JSON.parse(text));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const log = new LogReader();
    for (let offset = 0; ; ) {
      const chunk = await readFrom(join(directory, "log"), offset);
      if (chunk.byteLength === 0) break;
      log.push(chunk);
      offset += chunk.byteLength;
    }
    log.end(record.status === "succeeded");
    return log.messages;
  }

  private require(id: string): JobRecord {
    const record = this.options.store.get(id);
    if (!record) throw new AgentError(404, "NOT_FOUND", "No such job");
    return record;
  }

  private async work(): Promise<void> {
    const { store, log } = this.options;
    while (!this.stopping) {
      try {
        await store.refresh();
        for (const record of store.queued()) {
          // `vivado --cancel` on the Mac leaves only the marker.
          if (store.cancelRequested(record.id)) {
            await this.finish(record, { status: "cancelled" });
          }
        }
        const running = store.running();
        if (running) {
          await this.follow(running);
          continue;
        }
        const next = this.paused ? undefined : store.queued()[0];
        if (next && (await this.options.ready())) {
          // It may have been cancelled or the queue paused meanwhile.
          const waiting = store.get(next.id)?.status === "queued";
          if (waiting && !this.paused) await this.launch(next);
          continue;
        }
      } catch (error) {
        log("queue pass failed", error);
        await Bun.sleep(5_000);
      }
      await Bun.sleep(TICK_MS);
    }
  }

  private async launch(record: JobRecord): Promise<void> {
    const { store, containers, log } = this.options;
    const directory = store.directory(record.id);
    try {
      for (const name of ["work", "home", "script"]) {
        await mkdir(join(directory, name), { recursive: true });
      }
      await writeFile(join(directory, "log"), "");
      if (store.get(record.id)?.status !== "queued") return;
      await store.update(record.id, { status: "running", started: unixNow() });
      await containers.startJob({
        id: record.id,
        directory,
        cwd: record.cwd,
        command: [record.tool, ...record.argv],
      });
    } catch (error) {
      log(`job ${record.id} did not start`, error);
      await containers.remove(jobContainer(record.id)).catch(() => undefined);
      await this.finish(record, {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Watches the running job to its end, or until this process is stopped. */
  private async follow(started: JobRecord): Promise<void> {
    const { store, containers } = this.options;
    const { id } = started;
    const name = jobContainer(id);
    const directory = store.directory(id);
    const startedMs = (started.started ?? started.created) * 1_000;
    const deadline = startedMs + started.timeoutMinutes * 60_000;
    const log = new LogReader();
    this.reader = { id, log };
    let offset = 0;
    let written = 0;
    let stopReason: string | null = null;

    const drain = async (): Promise<boolean> => {
      let stageEnded = false;
      const limit = Math.min(offset + LOG_PASS, MAX_LOG_BYTES);
      while (offset < limit) {
        const chunk = await readFrom(join(directory, "log"), offset);
        if (chunk.byteLength === 0) break;
        offset += chunk.byteLength;
        stageEnded = log.push(chunk) || stageEnded;
      }
      return stageEnded;
    };
    // After a restart the log is read again from its start, so the times of
    // stages already recorded are kept over the ones just observed.
    const stages = () =>
      log.stages.map((stage, index) => {
        const known = started.stages[index];
        if (known?.id !== stage.id) return stage;
        return {
          ...stage,
          startedAt: known.startedAt,
          finishedAt:
            known.status === "running" ? stage.finishedAt : known.finishedAt,
        };
      });

    try {
      while (!this.stopping) {
        const state = await containers.state(name);
        const stageEnded = await drain();
        if (!state?.running) {
          for (let before = -1; before !== offset; ) {
            before = offset;
            await drain();
          }
          const code = state?.exitCode ?? null;
          const succeeded = code === 0 && stopReason === null;
          log.end(succeeded);
          await writeAtomic(
            join(directory, "messages.json"),
            JSON.stringify(log.messages),
          );
          const metrics = await readMetrics(
            join(directory, "work"),
            startedMs - 1_000,
          );
          await containers.remove(name);
          const cancelled =
            stopReason === "Cancelled" || store.cancelRequested(id);
          await this.finish(started, {
            stages: stages(),
            messages: { ...log.counts },
            metrics,
            code,
            ...(cancelled
              ? { status: "cancelled" }
              : stopReason
                ? { status: "failed", error: stopReason }
                : !state
                  ? { status: "interrupted", error: "The container is gone" }
                  : succeeded
                    ? { status: "succeeded" }
                    : {
                        status: "failed",
                        error: failure(state.outOfMemory, code, log.messages),
                      }),
          });
          return;
        }
        if (stopReason === null) {
          if (store.cancelRequested(id)) stopReason = "Cancelled";
          else if (Date.now() > deadline) {
            stopReason = `Stopped after ${started.timeoutMinutes} minutes`;
          } else if (offset >= MAX_LOG_BYTES) {
            stopReason = "The log passed 1 GB";
          } else {
            const { bavail, bsize } = await statfs(directory);
            if (bavail * bsize < MIN_FREE_BYTES) stopReason = "Disk full";
          }
          if (stopReason) {
            await containers.stop(name);
            continue;
          }
        }
        if (stageEnded || Date.now() - written > STATE_WRITE_MS) {
          written = Date.now();
          await store.update(id, {
            stages: stages(),
            messages: { ...log.counts },
            ...(stageEnded
              ? {
                  metrics: await readMetrics(
                    join(directory, "work"),
                    startedMs - 1_000,
                  ),
                }
              : {}),
          });
        }
        await store.refresh();
        await Bun.sleep(TICK_MS);
      }
    } finally {
      this.reader = null;
    }
  }

  private async finish(
    record: JobRecord,
    patch: Partial<JobRecord>,
  ): Promise<JobRecord> {
    const { store } = this.options;
    const finished = await store.update(record.id, {
      ...patch,
      finished: unixNow(),
    });
    const directory = store.directory(record.id);
    await Promise.all(
      ["home", "work/.Xil"].map((name) =>
        rm(join(directory, name), { recursive: true, force: true }),
      ),
    ).catch((error: unknown) => this.options.log("job cleanup failed", error));
    this.options.onFinished(finished);
    return finished;
  }
}

function failure(
  outOfMemory: boolean,
  code: number | null,
  messages: readonly VivadoMessage[],
): string {
  if (outOfMemory || code === 137) return "Out of memory";
  const first = messages.find((message) => message.severity === "error");
  return first?.text.slice(0, 500) || `Exit code ${code}`;
}

/** Drops a character cut off at the end of `bytes`. */
export function completeUtf8(bytes: Uint8Array): Uint8Array {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back] ?? 0;
    if ((byte & 0xc0) === 0x80) continue;
    const width = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return width > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

const LOG_PAGE = 512 * 1024;
const LOG_POLL_MS = 250;

export async function readLogPage(options: {
  path: string;
  /** Undefined starts with the tail. */
  after: number | undefined;
  waitMs: number;
  ended: () => boolean;
  signal: AbortSignal;
}) {
  const { path, ended, signal } = options;
  const deadline = Date.now() + options.waitMs;
  const sizeNow = async () =>
    (
      await stat(path).catch((error: unknown) => {
        if (isMissing(error)) return null;
        throw error;
      })
    )?.size ?? 0;
  let start = options.after;
  let truncated = false;
  if (start === undefined) {
    start = Math.max(0, (await sizeNow()) - LOG_PAGE);
    truncated = start > 0;
  }
  while (true) {
    // Asked before the read: bytes written up to the end must not be missed.
    const done = ended();
    let bytes = (await readFrom(path, start)).subarray(0, LOG_PAGE);
    let from = start;
    if (truncated) {
      const newline = bytes.indexOf(10);
      if (newline >= 0) {
        bytes = bytes.subarray(newline + 1);
        from += newline + 1;
      }
    }
    if (!done) bytes = completeUtf8(bytes);
    else if (bytes.byteLength === LOG_PAGE) bytes = completeUtf8(bytes);
    if (
      bytes.byteLength > 0 ||
      done ||
      signal.aborted ||
      Date.now() >= deadline
    ) {
      const cursor = from + bytes.byteLength;
      return {
        cursor,
        data: new TextDecoder().decode(bytes),
        truncated,
        done: done && cursor >= (await sizeNow()),
      };
    }
    await Bun.sleep(LOG_POLL_MS);
  }
}
