import { constants } from "node:fs";
import { open, readFile, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import type {
  CreateHostJobInput,
  HostJob,
  MoveHostJobInput,
  SignalHostJobInput,
  UpdateHostJobInput,
} from "@repo/schemas/cloud";
import { createHostJobInputSchema, isHostJobActive } from "@repo/schemas/cloud";
import { z } from "zod";
import { AgentError } from "./errors";
import { isMissing, writeAtomic } from "./files";
import { readFrom } from "./log";
import { ProgressTracker } from "./progress";
import type { JobRecord, JobStore } from "./store";
import type { UnitEnd, Units } from "./units";

const TICK_MS = 1_000;
const PERSIST_MS = 15_000;
const USAGE_MS = 5_000;
/** Read per look, so one that never stops printing can still be stopped. */
const LOG_PASS = 8 * 1024 * 1024;
const MAX_LOG_BYTES = 1024 ** 3;
/** Jobs are paused below this, before their own writes fail. */
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const GB = 1024 ** 3;
const DISK_FULL = "Paused: the disk is nearly full";

const queueStateSchema = z.object({ paused: z.boolean() });
const nowIso = () => new Date().toISOString();
const sizeOf = (path: string) =>
  stat(path).then(
    (found) => found.size,
    () => 0,
  );

interface Watch {
  tracker: ProgressTracker;
  offset: number;
  /** Output before this was there when this process first looked. */
  replayUntil: number;
  persistedAt: number;
  usage: { at: number; cpuSeconds: number } | null;
  stopReason: string | null;
}

export interface QueueOptions {
  store: JobStore;
  units: Units;
  workspacePath: (id: string) => string;
  workspaceExists: (id: string) => boolean;
  statePath: string;
  capacity: { cpus: number; memoryGb: number };
  reserve: { memoryBytes: number; diskBytes: number };
  /** Of the host, in bytes; null where it cannot be read. */
  memoryAvailable: () => Promise<number | null>;
  /** Changes with every boot of the host. */
  bootId: string;
  onFinished: (record: JobRecord) => void;
  log: (message: string, error: unknown) => void;
}

export class Queue {
  paused = false;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private waitingFor: HostJob["waitingFor"] = null;
  private readonly watches = new Map<string, Watch>();
  /** Actions and the loop take turns, so neither works on a stale state. */
  private turn: Promise<unknown> = Promise.resolve();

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

  /** Leaves running jobs running; the next start picks them up again. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
  }

  view(record: JobRecord): HostJob {
    return this.options.store.view(record, this.waitingFor);
  }

  require(id: string): JobRecord {
    const record = this.options.store.get(id);
    if (!record) throw new AgentError(404, "NOT_FOUND", "No such job");
    return record;
  }

  reserved(): { cpus: number; memoryGb: number } {
    return this.options.store.running().reduce(
      (sum, job) => ({
        cpus: sum.cpus + job.cpus,
        memoryGb: sum.memoryGb + job.memoryGb,
      }),
      { cpus: 0, memoryGb: 0 },
    );
  }

  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    await writeAtomic(this.options.statePath, JSON.stringify({ paused }));
  }

  submit(
    input: CreateHostJobInput,
    {
      retryOf = null,
      clone = false,
    }: { retryOf?: string | null; clone?: boolean } = {},
  ): Promise<JobRecord> {
    const { front, label, progressRule, ...job } =
      createHostJobInputSchema.parse(input);
    return this.exclusive(async () => {
      const { store, workspaceExists } = this.options;
      if (!workspaceExists(job.workspaceId)) {
        throw new AgentError(404, "NO_WORKSPACE", "No such workspace");
      }
      this.assertFits(job);
      const queued = store.queued();
      const order = front
        ? (queued[0]?.order ?? 1) - 1
        : (queued.at(-1)?.order ?? 0) + 1;
      return store.create({
        ...job,
        id: crypto.randomUUID().replaceAll("-", ""),
        label: label ?? null,
        progressRule: progressRule ?? null,
        status: "queued",
        order,
        attempts: 0,
        bootId: null,
        paused: false,
        cancelRequested: false,
        clone,
        progress: null,
        usage: null,
        createdAt: nowIso(),
        startedAt: null,
        finishedAt: null,
        exitCode: null,
        error: null,
        retryOf,
      });
    });
  }

  retry(id: string): Promise<JobRecord> {
    const job = this.require(id);
    if (isHostJobActive(job.status)) {
      throw new AgentError(409, "STILL_ACTIVE", "The job has not ended");
    }
    return this.submit(
      {
        workspaceId: job.workspaceId,
        command: job.command,
        label: job.label ?? undefined,
        cpus: job.cpus,
        memoryGb: job.memoryGb,
        weight: job.weight,
        timeoutMinutes: job.timeoutMinutes,
        interactive: job.interactive,
        resume: job.resume,
        progressRule: job.progressRule ?? undefined,
      },
      { retryOf: id, clone: job.clone },
    );
  }

  update(id: string, patch: UpdateHostJobInput): Promise<JobRecord> {
    return this.exclusive(async () => {
      const { store, units } = this.options;
      const job = this.require(id);
      if (!isHostJobActive(job.status)) {
        throw new AgentError(409, "ENDED", "The job has ended");
      }
      const { progressRule, ...rest } = patch;
      const next = { ...job, ...rest };
      this.assertFits(next);
      if (job.status === "running") {
        await units.setLimits(id, next);
      }
      if (progressRule === undefined) return store.update(id, rest);
      const rule = progressRule && {
        ...progressRule,
        total: progressRule.total ?? null,
      };
      const watch = this.watches.get(id);
      if (watch) {
        // The whole log again, since the lines so far may match the new rule.
        watch.tracker = new ProgressTracker(rule);
        watch.replayUntil = watch.offset;
        watch.offset = 0;
      }
      return store.update(id, { ...rest, progressRule: rule, progress: null });
    });
  }

  cancel(id: string): Promise<JobRecord> {
    return this.exclusive(async () => {
      const job = this.require(id);
      if (job.status === "queued") {
        return this.finish(job, { status: "cancelled" });
      }
      if (job.status !== "running") return job;
      const asked = await this.options.store.update(id, {
        cancelRequested: true,
      });
      await this.options.units.stop(id);
      return asked;
    });
  }

  signal(id: string, signal: SignalHostJobInput["signal"]): Promise<JobRecord> {
    return this.exclusive(async () => {
      const { store, units } = this.options;
      const job = this.require(id);
      if (job.status !== "running") {
        throw new AgentError(409, "NOT_RUNNING", "The job is not running");
      }
      if (signal === "pause") {
        await units.signal(id, "SIGSTOP");
        return store.update(id, { paused: true });
      }
      // A paused process would take the signal only after it goes on.
      if (job.paused) await units.signal(id, "SIGCONT");
      if (signal === "interrupt") await units.signal(id, "SIGINT");
      return job.paused
        ? store.update(id, { paused: false, error: null })
        : job;
    });
  }

  async input(id: string, data: string): Promise<void> {
    const job = this.require(id);
    if (job.status !== "running" || !job.interactive) {
      throw new AgentError(409, "NO_TERMINAL", "The job takes no input");
    }
    const path = join(this.options.store.directory(id), "input");
    // Without O_NONBLOCK a full pipe would hold this process.
    const handle = await open(path, constants.O_RDWR | constants.O_NONBLOCK);
    try {
      await handle.write(data);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EAGAIN")
        throw new AgentError(409, "INPUT_FULL", "The job does not read input");
      throw error;
    } finally {
      await handle.close();
    }
  }

  move(id: string, to: MoveHostJobInput["to"]): Promise<JobRecord> {
    return this.exclusive(async () => {
      const { store } = this.options;
      const queued = store.queued();
      const from = queued.findIndex((record) => record.id === id);
      const job = queued[from];
      if (!job) {
        this.require(id);
        throw new AgentError(409, "NOT_QUEUED", "The job is not queued");
      }
      const target = {
        front: 0,
        up: Math.max(0, from - 1),
        down: Math.min(queued.length - 1, from + 1),
        back: queued.length - 1,
      }[to];
      if (target === from) return job;
      queued.splice(from, 1);
      queued.splice(target, 0, job);
      const before = queued[target - 1]?.order;
      const after = queued[target + 1]?.order;
      const order =
        before !== undefined && after !== undefined
          ? (before + after) / 2
          : after !== undefined
            ? after - 1
            : (before ?? 0) + 1;
      return store.update(id, { order });
    });
  }

  remove(id: string): Promise<void> {
    return this.exclusive(async () => {
      if (isHostJobActive(this.require(id).status)) {
        throw new AgentError(409, "STILL_ACTIVE", "The job has not ended");
      }
      await this.options.store.remove(id);
    });
  }

  exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.turn.then(action);
    this.turn = result.catch(() => undefined);
    return result;
  }

  private assertFits(job: { cpus: number; memoryGb: number }): void {
    const { cpus, memoryGb } = this.options.capacity;
    if (job.cpus > cpus || job.memoryGb > memoryGb) {
      throw new AgentError(
        422,
        "TOO_LARGE",
        `Jobs have ${cpus} CPUs and ${memoryGb} GB between them`,
      );
    }
  }

  private async work(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.exclusive(() => this.pass());
      } catch (error) {
        this.options.log("queue pass failed", error);
        await Bun.sleep(5_000);
      }
      await Bun.sleep(TICK_MS);
    }
  }

  /** One look at every running job, and starts what fits. */
  async pass(): Promise<void> {
    const { store, units } = this.options;
    const running = store.running();
    const active = await units.active(running.map((job) => job.id));
    const { bavail, bsize } = await statfs(store.root);
    const free = bavail * bsize;
    for (const job of running) {
      try {
        await this.follow(job, active.has(job.id), free);
      } catch (error) {
        this.options.log(`job ${job.id} not followed`, error);
      }
    }
    await this.admit(free);
  }

  private async admit(free: number): Promise<void> {
    const { store, capacity, reserve, units } = this.options;
    this.waitingFor = null;
    while (!this.paused && !this.stopping) {
      // Strictly in order: a large job would otherwise wait for ever behind
      // small ones that always fit.
      const next = store.queued()[0];
      if (!next) return;
      const used = this.reserved();
      const cloning = store
        .running()
        .some((job) => job.clone && job.workspaceId === next.workspaceId);
      if (cloning) this.waitingFor = "clone";
      else if (used.cpus + next.cpus > capacity.cpus) this.waitingFor = "cpus";
      else if (used.memoryGb + next.memoryGb > capacity.memoryGb) {
        this.waitingFor = "memory";
      } else if (free < reserve.diskBytes) this.waitingFor = "disk";
      else {
        const available = await this.options.memoryAvailable();
        // Running jobs may still grow into what they asked for.
        const unclaimed = store
          .running()
          .reduce(
            (sum, job) =>
              sum +
              Math.max(0, job.memoryGb * GB - (job.usage?.memoryBytes ?? 0)),
            0,
          );
        if (
          available !== null &&
          available - unclaimed < next.memoryGb * GB + reserve.memoryBytes
        ) {
          this.waitingFor = "memory";
        }
      }
      if (this.waitingFor || (await units.hostStopping())) return;
      await this.launch(next);
    }
  }

  private async launch(job: JobRecord): Promise<void> {
    const { store, units, log } = this.options;
    const path = join(store.directory(job.id), "log");
    const size = await sizeOf(path);
    this.watches.set(job.id, {
      tracker: new ProgressTracker(job.progressRule),
      offset: size,
      replayUntil: size,
      persistedAt: Date.now(),
      usage: null,
      stopReason: null,
    });
    const started = await store.update(job.id, {
      status: "running",
      startedAt: nowIso(),
      finishedAt: null,
      attempts: job.attempts + 1,
      bootId: this.options.bootId,
      paused: false,
      usage: null,
      error: null,
    });
    try {
      await units.start(
        {
          id: job.id,
          cwd: this.options.workspacePath(job.workspaceId),
          command: job.command,
          interactive: job.interactive,
        },
        job,
      );
    } catch (error) {
      log(`job ${job.id} did not start`, error);
      await units.stop(job.id).catch(() => undefined);
      await this.finish(started, {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async follow(
    job: JobRecord,
    active: boolean,
    free: number,
  ): Promise<void> {
    const { store, units } = this.options;
    const logPath = join(store.directory(job.id), "log");
    let watch = this.watches.get(job.id);
    if (!watch) {
      watch = {
        tracker: new ProgressTracker(job.progressRule),
        offset: 0,
        replayUntil: await sizeOf(logPath),
        persistedAt: Date.now(),
        usage: null,
        stopReason: null,
      };
      this.watches.set(job.id, watch);
    }
    // An ended job is read to its end, however much that is.
    for (let read = 0; !active || read < LOG_PASS; ) {
      const chunk = await readFrom(logPath, watch.offset);
      if (chunk.byteLength === 0) break;
      const replayed = watch.offset < watch.replayUntil;
      watch.offset += chunk.byteLength;
      watch.tracker.push(chunk, replayed);
      read += chunk.byteLength;
    }
    const progress = watch.tracker.current ?? job.progress;

    if (!active) {
      const end = await units.end(job.id);
      store.note(job.id, {
        progress,
        ...(end
          ? {
              usage: {
                cpus: 0,
                cpuSeconds: end.cpuSeconds,
                memoryBytes: 0,
                memoryPeakBytes: end.memoryPeakBytes,
              },
            }
          : {}),
      });
      await this.ended(job, watch, end);
      return;
    }

    const now = Date.now();
    if (!watch.usage || now - watch.usage.at >= USAGE_MS) {
      const read = await units.usage(job.id);
      if (read) {
        const before = watch.usage;
        const cpus = before
          ? ((read.cpuSeconds - before.cpuSeconds) * 1_000) / (now - before.at)
          : 0;
        watch.usage = { at: now, cpuSeconds: read.cpuSeconds };
        store.note(job.id, { usage: { ...read, cpus: Math.max(0, cpus) } });
      }
    }
    store.note(job.id, { progress });

    const deadline =
      Date.parse(job.startedAt ?? job.createdAt) + job.timeoutMinutes * 60_000;
    if (watch.stopReason === null && !job.cancelRequested) {
      if (now > deadline) {
        watch.stopReason = `Stopped after ${job.timeoutMinutes} min`;
      } else if ((await sizeOf(logPath)) >= MAX_LOG_BYTES) {
        watch.stopReason = "The log passed 1 GB";
      }
      if (watch.stopReason) {
        await store.update(job.id, { error: watch.stopReason });
        await units.stop(job.id);
        return;
      }
      if (free < MIN_FREE_BYTES && !job.paused) {
        await units.signal(job.id, "SIGSTOP");
        await store.update(job.id, { paused: true, error: DISK_FULL });
        return;
      }
    }
    if (now - watch.persistedAt > PERSIST_MS) {
      watch.persistedAt = now;
      await store.update(job.id, {});
    }
  }

  private async ended(
    job: JobRecord,
    watch: Watch,
    end: UnitEnd | null,
  ): Promise<void> {
    const { store } = this.options;
    const exitCode = end?.exitCode ?? null;
    // Kept in the record too, since the daemon may have restarted meanwhile.
    const stopReason =
      watch.stopReason ?? (job.error && !job.paused ? job.error : null);
    const succeeded = end?.result === "success" && exitCode === 0;
    // Nobody asked a job that ended just before its cancel or timeout to stop.
    if (succeeded && !end.stopped) {
      await this.finish(job, { status: "succeeded", exitCode, error: null });
    } else if (job.cancelRequested) {
      await this.finish(job, { status: "cancelled", exitCode });
    } else if (stopReason) {
      await this.finish(job, { status: "failed", exitCode, error: stopReason });
    } else if (
      !end ||
      // A job that saves its state on SIGTERM may well exit with 0.
      ((end.stopped || (end.signal !== null && !end.outOfMemory)) &&
        (await this.rebooted(job)))
    ) {
      if (job.resume && (await this.rebooted(job))) {
        this.watches.delete(job.id);
        await store.update(job.id, {
          status: "queued",
          order: (store.queued()[0]?.order ?? 1) - 1,
          startedAt: null,
          paused: false,
          error: "Interrupted; queued again",
        });
      } else {
        await this.finish(job, {
          status: "interrupted",
          exitCode,
          error: "Forge stopped under it",
        });
      }
    } else if (succeeded) {
      await this.finish(job, { status: "succeeded", exitCode, error: null });
    } else if (end.outOfMemory) {
      await this.finish(job, {
        status: "failed",
        exitCode,
        error: `Out of memory: it may use ${job.memoryGb} GB`,
      });
    } else {
      await this.finish(job, {
        status: "failed",
        exitCode,
        error:
          exitCode !== null
            ? `Exit code ${exitCode}`
            : end.signal
              ? `Ended by signal ${end.signal}`
              : "It left no record of how it ended",
      });
    }
  }

  private async rebooted(job: JobRecord): Promise<boolean> {
    const { bootId, units } = this.options;
    return job.bootId !== bootId || (await units.hostStopping());
  }

  private async finish(
    job: JobRecord,
    patch: Partial<JobRecord>,
  ): Promise<JobRecord> {
    this.watches.delete(job.id);
    const finished = await this.options.store.update(job.id, {
      ...patch,
      paused: false,
      finishedAt: nowIso(),
    });
    this.options.onFinished(finished);
    return finished;
  }
}
