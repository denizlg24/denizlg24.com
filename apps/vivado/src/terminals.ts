import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type CreateVivadoTerminalInput,
  type VivadoTerminal,
  type VivadoTerminalInput,
  vivadoTerminalSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { type Containers, SHELL_CONTAINER, TCL_CONTAINER } from "./containers";
import { AgentError } from "./errors";
import { type Exec, execOk } from "./exec";
import { isMissing, writeAtomic } from "./files";

const BUFFER_CHARS = 2 * 1024 * 1024;
const PAGE_CHARS = 256 * 1024;
const MAX_TERMINALS = 24;
const SWEEP_MS = 30_000;

/** Output kept for readers, addressed by an ever-growing cursor. */
export class OutputBuffer {
  private chunks: string[] = [];
  private length = 0;
  private waiters = new Set<() => void>();

  /**
   * Cursors start from the clock, so one a browser saved before this process
   * restarted lies outside the buffer and reads as truncated.
   */
  constructor(private start = Date.now() * 1_000) {}

  get end(): number {
    return this.start + this.length;
  }

  push(data: string): void {
    if (!data) return;
    this.chunks.push(data);
    this.length += data.length;
    while (this.length > BUFFER_CHARS && this.chunks.length > 1) {
      const dropped = this.chunks.shift()?.length ?? 0;
      this.start += dropped;
      this.length -= dropped;
    }
    this.wake();
  }

  wake(): void {
    for (const waiter of this.waiters) waiter();
    this.waiters.clear();
  }

  read(after: number): { cursor: number; truncated: boolean; data: string } {
    const known = after >= this.start && after <= this.end;
    const text = this.chunks.join("");
    let data = text.slice(known ? after - this.start : 0);
    const from = known ? after : this.start;
    if (data.length > PAGE_CHARS) {
      // Never between the halves of a surrogate pair.
      const code = data.charCodeAt(PAGE_CHARS - 1);
      data = data.slice(
        0,
        code >= 0xd800 && code <= 0xdbff ? PAGE_CHARS - 1 : PAGE_CHARS,
      );
    }
    // A first visit asks for 0; there is nothing it missed.
    return {
      cursor: from + data.length,
      truncated: !known && after !== 0,
      data,
    };
  }

  /** Resolves when there may be something after `cursor`. */
  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      this.waiters.add(done);
    });
  }
}

interface Attachment {
  output: OutputBuffer;
  process: Bun.Subprocess;
  terminal: Bun.Terminal;
}

export interface TerminalOptions {
  containers: Containers;
  run: Exec;
  statePath: string;
  tclWork: string;
  snapshot: (projectId: string, destination: string) => Promise<void>;
  idleMs: number;
  log: (message: string, error: unknown) => void;
}

function containerFor(kind: VivadoTerminal["kind"]): string {
  return kind === "shell" ? SHELL_CONTAINER : TCL_CONTAINER;
}

/**
 * tmux in the container holds each session, so it outlives this process; the
 * one attachment per session here only feeds the buffer browsers read.
 */
export class Terminals {
  private readonly records = new Map<string, VivadoTerminal>();
  private readonly attachments = new Map<string, Attachment>();
  private readonly attaching = new Map<string, Promise<Attachment>>();
  private saving: Promise<void> = Promise.resolve();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: TerminalOptions) {}

  async start(): Promise<void> {
    let readable = true;
    try {
      const saved = z
        .array(vivadoTerminalSchema)
        .parse(JSON.parse(await readFile(this.options.statePath, "utf8")));
      for (const record of saved) this.records.set(record.id, record);
    } catch (error) {
      if (!isMissing(error)) {
        readable = false;
        this.options.log("unreadable terminals", error);
      }
    }
    await this.sweep().catch((error: unknown) =>
      this.options.log("terminal sweep failed", error),
    );
    // With no session left inside, a container is remade from the current
    // image the next time it is needed.
    const used = new Set(this.list().map(({ kind }) => containerFor(kind)));
    for (const name of readable ? [SHELL_CONTAINER, TCL_CONTAINER] : []) {
      if (used.has(name)) continue;
      await this.options.containers
        .remove(name)
        .catch((error: unknown) => this.options.log(`remove ${name}`, error));
    }
    for (const id of readable ? await readdir(this.options.tclWork) : []) {
      if (!this.records.has(id)) await this.discardWork(id);
    }
    this.sweeper = setInterval(() => {
      void this.sweep().catch((error: unknown) =>
        this.options.log("terminal sweep failed", error),
      );
    }, SWEEP_MS);
  }

  /** Detaches; the sessions stay. */
  stop(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    for (const { process, output } of this.attachments.values()) {
      process.kill();
      output.wake();
    }
  }

  list(): VivadoTerminal[] {
    return [...this.records.values()].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
  }

  async create(
    input: CreateVivadoTerminalInput,
    checkpoint: string | null,
  ): Promise<VivadoTerminal> {
    if (this.records.size >= MAX_TERMINALS) {
      throw new AgentError(409, "TOO_MANY_TERMINALS", "Close a terminal first");
    }
    const { containers, run } = this.options;
    if (input.kind === "shell") await containers.ensureShell();
    else await containers.ensureTcl();
    const id = randomBytes(6).toString("hex");
    const now = new Date().toISOString();
    const record: VivadoTerminal = {
      id,
      kind: input.kind,
      projectId: input.projectId ?? null,
      jobId: input.jobId ?? null,
      createdAt: now,
      lastActivityAt: now,
    };
    const work = join(this.options.tclWork, id);
    if (input.kind === "tcl") {
      await mkdir(work);
      if (input.projectId) {
        await this.options
          .snapshot(input.projectId, work)
          .catch(async (error: unknown) => {
            await this.discardWork(id);
            throw error;
          });
      }
    }
    const directory = input.kind === "tcl" ? id : input.projectId;
    const command =
      input.kind === "shell"
        ? ["bash", "-l"]
        : [
            "vivado",
            "-mode",
            "tcl",
            "-nojournal",
            "-nolog",
            ...(checkpoint ? [checkpoint] : []),
          ];
    await execOk(run, [
      "docker",
      "exec",
      containerFor(input.kind),
      "tmux",
      "-u",
      "new-session",
      "-d",
      "-s",
      id,
      "-x",
      "120",
      "-y",
      "36",
      "-c",
      directory ? `/work/${directory}` : "/work",
      ...command,
    ]).catch(async (error: unknown) => {
      if (input.kind === "tcl") await this.discardWork(id);
      throw error;
    });
    this.records.set(id, record);
    await this.persist();
    return record;
  }

  /** Refuses anything but an open Tcl console. */
  requireTcl(id: string): VivadoTerminal {
    const record = this.require(id);
    if (record.kind !== "tcl") {
      throw new AgentError(404, "NOT_FOUND", "No such console");
    }
    return record;
  }

  async close(id: string): Promise<void> {
    const record = this.require(id);
    await this.options.run([
      "docker",
      "exec",
      containerFor(record.kind),
      "tmux",
      "kill-session",
      "-t",
      `=${id}`,
    ]);
    await this.forget(id);
  }

  async read(
    id: string,
    after: number,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<{
    cursor: number;
    truncated: boolean;
    data: string;
    live: boolean;
  }> {
    this.require(id);
    const { output } = await this.attach(id);
    const deadline = Date.now() + waitMs;
    while (true) {
      const page = output.read(after);
      const live = this.records.has(id);
      const remaining = deadline - Date.now();
      if (page.data || page.truncated || !live || remaining <= 0) {
        return { ...page, live };
      }
      if (signal.aborted) return { ...page, live };
      await output.wait(remaining, signal);
    }
  }

  async input(id: string, event: VivadoTerminalInput): Promise<void> {
    const record = this.require(id);
    const { terminal } = await this.attach(id);
    if (event.kind === "resize") terminal.resize(event.cols, event.rows);
    else terminal.write(event.data);
    record.lastActivityAt = new Date().toISOString();
  }

  private require(id: string): VivadoTerminal {
    const record = this.records.get(id);
    if (!record) throw new AgentError(404, "NOT_FOUND", "No such terminal");
    return record;
  }

  private attach(id: string): Promise<Attachment> {
    const current = this.attachments.get(id);
    if (current) return Promise.resolve(current);
    const pending = this.attaching.get(id);
    if (pending) return pending;
    const attaching = this.open(id).finally(() => this.attaching.delete(id));
    this.attaching.set(id, attaching);
    return attaching;
  }

  private async open(id: string): Promise<Attachment> {
    const record = this.require(id);
    const output = new OutputBuffer();
    const decoder = new TextDecoder();
    const terminal = new Bun.Terminal({
      cols: 120,
      rows: 36,
      name: "xterm-256color",
      data: (_terminal, data) => {
        output.push(decoder.decode(data, { stream: true }));
      },
    });
    const process = Bun.spawn(
      [
        "docker",
        "exec",
        "-it",
        "-e",
        "TERM=xterm-256color",
        containerFor(record.kind),
        "tmux",
        "-u",
        "attach-session",
        "-t",
        `=${id}`,
      ],
      { terminal },
    );
    const attachment = { output, process, terminal };
    this.attachments.set(id, attachment);
    void process.exited.then(async () => {
      this.attachments.delete(id);
      terminal.close();
      // The shell exited, or only this attachment broke: tmux knows which.
      await this.sweep().catch((error: unknown) =>
        this.options.log("terminal sweep failed", error),
      );
      output.wake();
    });
    return attachment;
  }

  /** Forgets sessions that ended and closes the long idle ones. */
  private async sweep(): Promise<void> {
    if (this.records.size === 0) return;
    const alive = new Set<string>();
    for (const container of [SHELL_CONTAINER, TCL_CONTAINER]) {
      const kinds = [...this.records.values()].filter(
        (record) => containerFor(record.kind) === container,
      );
      if (kinds.length === 0) continue;
      const result = await this.options.run([
        "docker",
        "exec",
        container,
        "tmux",
        "list-sessions",
        "-F",
        "#{session_name} #{session_activity}",
      ]);
      if (
        result.code !== 0 &&
        !/no server running|error connecting|no such container|is not running/i.test(
          result.stderr,
        )
      ) {
        throw new Error(result.stderr.trim().slice(-500));
      }
      for (const line of result.stdout.split("\n")) {
        const [id = "", activity] = line.split(" ");
        const record = this.records.get(id);
        if (!record) continue;
        alive.add(id);
        const active = Math.max(
          Number(activity) * 1_000 || 0,
          Date.parse(record.lastActivityAt),
        );
        record.lastActivityAt = new Date(active).toISOString();
        if (Date.now() - active > this.options.idleMs) await this.close(id);
      }
    }
    // A session created while the lists were read is not in them.
    const settled = Date.now() - 10_000;
    for (const record of [...this.records.values()]) {
      if (!alive.has(record.id) && Date.parse(record.createdAt) < settled) {
        await this.forget(record.id);
      }
    }
  }

  private async forget(id: string): Promise<void> {
    if (!this.records.delete(id)) return;
    const attachment = this.attachments.get(id);
    attachment?.process.kill();
    attachment?.output.wake();
    await this.discardWork(id);
    await this.persist();
  }

  private discardWork(id: string): Promise<void> {
    return rm(join(this.options.tclWork, id), {
      recursive: true,
      force: true,
    });
  }

  private persist(): Promise<void> {
    this.saving = this.saving
      .catch(() => undefined)
      .then(() =>
        writeAtomic(this.options.statePath, JSON.stringify(this.list())),
      );
    return this.saving;
  }
}
