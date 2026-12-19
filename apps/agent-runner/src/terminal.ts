import type { Docker } from "./docker";
import type { StdinAttach } from "./engine";
import type { Logger } from "./log";
import type { RunnerWebApi } from "./web-client";

const BATCH_MS = 100;
const BATCH_CHARS = 256_000;
/** Web keeps no more than its own tail; holding more here is pointless. */
const MAX_PENDING_CHARS = 2_000_000;
const MAX_CHUNKS_PER_POST = 64;
const RETRY_MS = 1_000;
const TAIL_CHARS = 4_000;
/** Escapes bloat a screen; keep enough raw to leave TAIL_CHARS after stripping. */
const TAIL_RAW_CHARS = 32_000;

export const INITIAL_COLS = 120;
export const INITIAL_ROWS = 40;

/** Waits for the session file, then follows it from its first line. */
export function tailScript(glob: string): string {
  return `while :; do f=$(ls ${glob} 2>/dev/null | head -n 1); [ -n "$f" ] && break; sleep 1; done; exec tail -n +1 -F "$f"`;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_END = `(?:${BEL}|${ESC}\\\\)`;
const CSI = new RegExp(`${ESC}\\[[0-9;?<>=! ]*[ -/]*[@-~]`, "g");
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*${OSC_END}`, "g");
const ESC_PAIR = new RegExp(`${ESC}[@-_]`, "g");
const CONTROL = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(0x0b)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`,
  "g",
);

/** Terminal output as plain text, for a failure message. */
export function stripTerminal(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESC_PAIR, "")
    .replace(CONTROL, "");
}

const REPORTS = [
  new RegExp(`${ESC}\\[[IO]`, "g"),
  new RegExp(`${ESC}\\[[?>][0-9;]*c`, "g"),
  new RegExp(`${ESC}\\[[0-9]+;[0-9]+R`, "g"),
  new RegExp(`${ESC}\\[\\?[0-9;]*\\$y`, "g"),
  new RegExp(`${ESC}\\]1[01];[^${BEL}${ESC}]*${OSC_END}`, "g"),
];

/**
 * Input that is only what xterm answers a terminal query with, or its focus
 * events: the owner did not type it, so it must not count as being there.
 */
export function isTerminalReport(data: string): boolean {
  let rest = data;
  for (const pattern of REPORTS) rest = rest.replace(pattern, "");
  return rest.length === 0 && data.length > 0;
}

/**
 * The TTY's output on its way to web. Offsets count UTF-16 code units from the
 * start of the logs stream, so a replay after a restart lines up with what web
 * already holds.
 */
export class TerminalSink {
  #pending = "";
  #pendingStart = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #flushing: Promise<void> | null = null;
  #closed = false;
  #raw = "";

  constructor(
    private readonly runId: string,
    private readonly web: Pick<RunnerWebApi, "terminal">,
    private readonly log: Logger,
  ) {}

  /** The last of the output as plain text; stderr is merged into the TTY. */
  tail(): string {
    return stripTerminal(this.#raw).slice(-TAIL_CHARS);
  }

  add(data: string): void {
    if (!data || this.#closed) return;
    this.#raw = (this.#raw + data).slice(-TAIL_RAW_CHARS);
    this.#pending += data;
    if (this.#pending.length > MAX_PENDING_CHARS) {
      const drop = this.#pending.length - MAX_PENDING_CHARS;
      this.#pending = this.#pending.slice(drop);
      this.#pendingStart += drop;
    }
    if (this.#pending.length >= BATCH_CHARS) void this.flush();
    else this.#schedule(BATCH_MS);
  }

  /** Posts what is pending; a failure keeps it and tries again shortly. */
  flush(): Promise<void> {
    this.#flushing ??= this.#drain().finally(() => {
      this.#flushing = null;
    });
    return this.#flushing;
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.flush();
  }

  #schedule(ms: number): void {
    if (this.#timer || this.#closed) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, ms);
  }

  async #drain(): Promise<void> {
    while (this.#pending.length > 0) {
      const start = this.#pendingStart;
      const taken = this.#pending;
      const chunks: Array<{ offset: number; data: string }> = [];
      let at = 0;
      while (at < taken.length && chunks.length < MAX_CHUNKS_PER_POST) {
        let end = Math.min(at + BATCH_CHARS, taken.length);
        const last = taken.charCodeAt(end - 1);
        if (end < taken.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
        chunks.push({ offset: start + at, data: taken.slice(at, end) });
        at = end;
      }
      try {
        await this.web.terminal(this.runId, { chunks });
      } catch (error) {
        this.log.warn("terminal output not delivered", {
          runId: this.runId,
          error: String(error),
        });
        this.#schedule(RETRY_MS);
        return;
      }
      // add() may have trimmed the front while the post was in flight.
      const sent = Math.max(0, start + at - this.#pendingStart);
      this.#pending = this.#pending.slice(sent);
      this.#pendingStart += sent;
    }
  }
}

export interface InputPumpDeps {
  runId: string;
  name: string;
  web: Pick<RunnerWebApi, "terminalInput">;
  docker: Pick<Docker, "resize">;
  attach: StdinAttach;
  active: () => boolean;
  signal: AbortSignal;
  onOwnerInput: () => void;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
}

/**
 * What the owner types, long-polled from web and replayed into the container.
 * Events are delivered at most once, so one that fails to apply is lost, not
 * retried into a second keystroke.
 */
export async function pumpInput(deps: InputPumpDeps): Promise<void> {
  let failures = 0;
  while (deps.active()) {
    let response: Awaited<ReturnType<typeof deps.web.terminalInput>>;
    try {
      response = await deps.web.terminalInput(deps.runId, deps.signal);
      failures = 0;
    } catch (error) {
      if (!deps.active()) return;
      failures += 1;
      deps.log.warn("terminal input poll failed", {
        runId: deps.runId,
        error: String(error),
      });
      await deps.sleep(Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5)));
      continue;
    }
    for (const event of response.events) {
      try {
        if (event.kind === "input") {
          if (!isTerminalReport(event.data)) deps.onOwnerInput();
          await deps.attach.write(event.data);
        } else {
          await deps.docker.resize(deps.name, event.cols, event.rows);
        }
      } catch (error) {
        deps.log.warn("terminal input not applied", {
          runId: deps.runId,
          kind: event.kind,
          error: String(error),
        });
      }
    }
    if (!response.live && response.events.length === 0) await deps.sleep(5_000);
  }
}
