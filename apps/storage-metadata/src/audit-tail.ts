import {
  parseSmbAuditLine,
  parseSmbConnectLine,
  type RecentConnection,
  RecentConnectionIndex,
  type RecentWriter,
  RecentWriterIndex,
} from "@repo/cloud-core";

export interface AuditTailOptions {
  namespaceRoot: string;
  maxEntries?: number;
  ttlMs?: number;
  /** Overridable so the unit is testable without journald. */
  spawn?: () => { stdout: ReadableStream<Uint8Array>; kill(): void };
}

/**
 * The one audit record a line of journal JSON carries, or null when it carries
 * none that can be trusted. A line that is not JSON is taken as the message.
 */
function auditMessage(line: string): string | null {
  if (!line.startsWith("{")) return line;
  try {
    const entry: unknown = JSON.parse(line);
    if (typeof entry !== "object" || entry === null) return null;
    if (!("MESSAGE" in entry) || typeof entry.MESSAGE !== "string") return null;
    return /[\n\r]/.test(entry.MESSAGE) ? null : entry.MESSAGE;
  } catch {
    return null;
  }
}

/**
 * Follows `smbd_audit` so adoption can ask who wrote a path, and so the
 * device list can ask who has signed in.
 *
 * Reads journald rather than a log file because that is where Samba's LOCAL7
 * output actually lands on this host, and `--since now -f` means a restart
 * starts from the present instead of replaying hours of history into a cache
 * whose entries would all be past their TTL anyway. The one cost of that is
 * to connections: a device that signed in before the last restart is not
 * remembered here, which is why the API persists what it learns.
 *
 * Deliberately best-effort. If journalctl is missing, exits, or produces
 * nothing, `writerOf` simply returns null and adoption falls back to the tree —
 * so a broken tailer degrades attribution rather than blocking projection.
 */
export class SmbAuditTail {
  readonly #index: RecentWriterIndex;
  readonly #connections = new RecentConnectionIndex();
  readonly #options: AuditTailOptions;
  #process: { stdout: ReadableStream<Uint8Array>; kill(): void } | null = null;
  #stopped = false;

  constructor(options: AuditTailOptions) {
    this.#options = options;
    this.#index = new RecentWriterIndex({
      maxEntries: options.maxEntries,
      namespaceRoot: options.namespaceRoot,
      ttlMs: options.ttlMs,
    });
  }

  get size(): number {
    return this.#index.size;
  }

  writerOf(relativePath: string): RecentWriter | null {
    return this.#index.writerOf(relativePath);
  }

  connectionOf(principal: string): RecentConnection | null {
    return this.#connections.connectionOf(principal);
  }

  connections(): ReturnType<RecentConnectionIndex["snapshot"]> {
    return this.#connections.snapshot();
  }

  start(): void {
    if (this.#process || this.#stopped) return;
    try {
      this.#process = this.#options.spawn
        ? this.#options.spawn()
        : Bun.spawn(
            [
              "journalctl",
              "-t",
              "smbd_audit",
              "-f",
              "-o",
              // One record per message, so a newline in a file name cannot
              // pose as a line of its own.
              "json",
              "--output-fields=MESSAGE",
              "--since",
              "now",
            ],
            { stderr: "ignore", stdout: "pipe" },
          );
    } catch (error) {
      console.warn(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          event: "audit-tail-unavailable",
        }),
      );
      return;
    }
    void this.#consume();
  }

  stop(): void {
    this.#stopped = true;
    this.#process?.kill();
    this.#process = null;
  }

  async #consume(): Promise<void> {
    const stream = this.#process?.stdout;
    if (!stream) return;
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      const reader = stream.getReader();
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          const message = auditMessage(line);
          if (message === null) continue;
          const event = parseSmbAuditLine(message);
          if (event) this.#index.record(event);
          const connect = parseSmbConnectLine(message);
          if (connect) this.#connections.record(connect);
        }
        // A single unterminated line must not grow without bound if the stream
        // ever stops producing newlines.
        if (buffer.length > 64_000) buffer = "";
      }
    } catch {
      // Treated the same as no stream at all: attribution degrades to the tree.
    }
    if (!this.#stopped) {
      console.warn(JSON.stringify({ event: "audit-tail-ended" }));
      this.#process = null;
    }
  }
}
