import { EXEC_DEFAULT_COLS, EXEC_DEFAULT_ROWS } from "@repo/schemas/cloud";

import type { FetchLike } from "./docker";

/**
 * Bash when the image has one, sh otherwise. Resolved inside the container
 * because only its filesystem knows; a probe from outside would be a second
 * exec just to learn which one to start.
 */
export const DEFAULT_SHELL_COMMAND: readonly string[] = [
  "/bin/sh",
  "-c",
  'for s in /bin/bash /bin/sh; do [ -x "$s" ] && exec "$s"; done; echo "no shell in this container" >&2; exit 127',
];

export interface ExecOpenOptions {
  containerId: string;
  command: readonly string[];
  cols?: number;
  rows?: number;
  onData: (chunk: Uint8Array) => void;
  /** Called once, when the process is gone or the stream was closed. */
  onClose: (exitCode: number | null) => void;
}

export interface ExecSession {
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): Promise<void>;
  close(): void;
}

export interface DockerExecOptions {
  socketPath: string;
  fetchImplementation?: FetchLike;
  logger?: (message: string, fields: Record<string, unknown>) => void;
}

const REQUEST_TIMEOUT_MS = 10_000;
const HEADER_LIMIT = 16 * 1_024;
const EXIT_POLL_MS = 100;
const EXIT_POLL_ATTEMPTS = 20;
const HEADER_END = "\r\n\r\n";
const PID_MARKER = Buffer.from("\x1b]777;forge-pid=");
const PID_MARKER_MAX_BYTES = 64;
const REAP_GRACE_SECONDS = 2;
const REAP_VERIFY_MS = 5_000;

/**
 * Prints the pid the process has inside the container, then becomes the real
 * command (same pid). Docker leaves an exec running when its stream drops, and
 * its own report of the pid is the host's, which an unprivileged agent cannot
 * signal; this is the only pid something inside the container can kill.
 */
const PID_WRAPPER = `printf '\\033]777;forge-pid=%s\\007' "$$"; exec "$@"`;

export class ExecStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecStartError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ExecInspect {
  running: boolean;
  exitCode: number | null;
  pid: number;
}

/**
 * An interactive exec over the Docker Engine API rather than the CLI: the CLI
 * needs a pty of its own to attach a terminal, and this way the container's pty
 * is the only one in the chain. With `Tty` the hijacked stream is raw bytes in
 * both directions, no multiplexing, and closing it hangs the pty up, which is
 * what ends the shell when a browser goes away.
 */
export class DockerExecClient {
  readonly #socketPath: string;
  readonly #fetch: FetchLike;
  readonly #log: NonNullable<DockerExecOptions["logger"]>;

  constructor(options: DockerExecOptions) {
    this.#socketPath = options.socketPath;
    this.#fetch = options.fetchImplementation ?? fetch;
    this.#log = options.logger ?? (() => {});
  }

  async #request(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: unknown }> {
    const response = await this.#fetch(`http://docker${path}`, {
      ...init,
      unix: this.#socketPath,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  }

  async #inspect(execId: string): Promise<ExecInspect | null> {
    const { status, body } = await this.#request(
      `/exec/${encodeURIComponent(execId)}/json`,
    ).catch(() => ({ status: 0, body: null }));
    if (status !== 200 || !isRecord(body)) return null;
    return {
      running: body.Running === true,
      exitCode: typeof body.ExitCode === "number" ? body.ExitCode : null,
      pid: typeof body.Pid === "number" ? body.Pid : 0,
    };
  }

  async open(options: ExecOpenOptions): Promise<ExecSession> {
    const cols = options.cols ?? EXEC_DEFAULT_COLS;
    const rows = options.rows ?? EXEC_DEFAULT_ROWS;
    const created = await this.#request(
      `/containers/${encodeURIComponent(options.containerId)}/exec`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          AttachStdin: true,
          AttachStdout: true,
          AttachStderr: true,
          Tty: true,
          Cmd: ["/bin/sh", "-c", PID_WRAPPER, "sh", ...options.command],
          Env: ["TERM=xterm-256color"],
          ConsoleSize: [rows, cols],
        }),
      },
    );
    const execId =
      created.status === 201 &&
      isRecord(created.body) &&
      typeof created.body.Id === "string"
        ? created.body.Id
        : null;
    if (execId === null) {
      throw new ExecStartError(`Docker refused the exec (${created.status})`);
    }

    const session = await this.#attach(execId, options, cols, rows);
    return session;
  }

  #attach(
    execId: string,
    options: ExecOpenOptions,
    cols: number,
    rows: number,
  ): Promise<ExecSession> {
    const payload = JSON.stringify({
      Detach: false,
      Tty: true,
      ConsoleSize: [rows, cols],
    });
    const request =
      `POST /exec/${encodeURIComponent(execId)}/start HTTP/1.1\r\n` +
      "Host: docker\r\n" +
      "Content-Type: application/json\r\n" +
      "Connection: Upgrade\r\n" +
      "Upgrade: tcp\r\n" +
      `Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`;

    return new Promise<ExecSession>((resolve, reject) => {
      let head = Buffer.alloc(0);
      let attached = false;
      let closed = false;
      let exited = false;
      let pid: number | null = null;
      let probe: Buffer | null = Buffer.alloc(0);
      let handle: {
        write(data: Uint8Array): number;
        end(): void;
        terminate(): void;
      } | null = null;

      const settle = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        let exitCode: number | null = null;
        for (let attempt = 0; attempt < EXIT_POLL_ATTEMPTS; attempt++) {
          const state = await this.#inspect(execId);
          if (state && !state.running) {
            exitCode = state.exitCode;
            break;
          }
          if (!state) break;
          await Bun.sleep(EXIT_POLL_MS);
        }
        options.onClose(exitCode);
      };

      const deliver = (chunk: Buffer): void => {
        if (probe === null) {
          options.onData(chunk);
          return;
        }
        probe = Buffer.concat([probe, chunk]);
        const seen = probe.subarray(
          0,
          Math.min(probe.length, PID_MARKER.length),
        );
        const bell = probe.indexOf(0x07);
        const markerPending =
          seen.equals(PID_MARKER.subarray(0, seen.length)) && bell === -1;
        if (markerPending && probe.length <= PID_MARKER_MAX_BYTES) return;
        const held = probe;
        probe = null;
        if (seen.equals(PID_MARKER) && bell !== -1) {
          const parsed = Number(
            held.subarray(PID_MARKER.length, bell).toString(),
          );
          pid = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
          const rest = held.subarray(bell + 1);
          if (rest.length > 0) options.onData(rest);
          return;
        }
        options.onData(held);
      };

      const session: ExecSession = {
        write: (data) => {
          handle?.write(data);
        },
        resize: async (nextCols, nextRows) => {
          await this.#request(
            `/exec/${encodeURIComponent(execId)}/resize?h=${nextRows}&w=${nextCols}`,
            { method: "POST" },
          );
        },
        close: () => {
          const alreadyGone = exited;
          handle?.terminate();
          if (!alreadyGone) void this.#reap(execId, options.containerId, pid);
        },
      };

      Bun.connect({
        unix: this.#socketPath,
        socket: {
          open(socket) {
            handle = socket;
            socket.write(request);
          },
          data(_socket, chunk) {
            if (attached) {
              deliver(chunk);
              return;
            }
            head = Buffer.concat([head, chunk]);
            const end = head.indexOf(HEADER_END);
            if (end === -1) {
              if (head.length > HEADER_LIMIT) {
                reject(new ExecStartError("Docker answered with no headers"));
                handle?.end();
              }
              return;
            }
            const statusLine = head.subarray(0, end).toString("latin1");
            const status = Number(statusLine.split(" ")[1]);
            if (status !== 101 && status !== 200) {
              reject(
                new ExecStartError(`Docker refused the attach (${status})`),
              );
              handle?.end();
              return;
            }
            attached = true;
            const rest = head.subarray(end + HEADER_END.length);
            resolve(session);
            if (rest.length > 0) deliver(rest);
          },
          close() {
            if (!attached) {
              reject(new ExecStartError("Docker closed before attaching"));
              return;
            }
            exited = true;
            void settle();
          },
          error(_socket, error) {
            if (!attached) reject(new ExecStartError(error.message));
          },
        },
      }).catch((error: unknown) => {
        reject(
          new ExecStartError(
            error instanceof Error ? error.message : "Docker is unreachable",
          ),
        );
      });
    });
  }

  /**
   * A dropped stream does not end an exec, not even a tty one: the shell sits
   * at its prompt in the container for ever. So the container is asked to end
   * it: SIGHUP to the process and its group, SIGKILL after a grace period, then
   * a check that it worked.
   */
  async #reap(
    execId: string,
    containerId: string,
    pid: number | null,
  ): Promise<void> {
    if (pid !== null) {
      const script = `kill -s HUP -${pid} ${pid} 2>/dev/null; sleep ${REAP_GRACE_SECONDS}; kill -s KILL -${pid} ${pid} 2>/dev/null; true`;
      try {
        const created = await this.#request(
          `/containers/${encodeURIComponent(containerId)}/exec`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ Cmd: ["/bin/sh", "-c", script] }),
          },
        );
        if (created.status === 201 && isRecord(created.body)) {
          const killerId = created.body.Id;
          if (typeof killerId === "string") {
            await this.#request(`/exec/${encodeURIComponent(killerId)}/start`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ Detach: true }),
            });
          }
        }
      } catch (error) {
        this.#log("could not signal an exec", {
          execId,
          containerId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await Bun.sleep(REAP_VERIFY_MS + REAP_GRACE_SECONDS * 1_000);
    const state = await this.#inspect(execId);
    if (state?.running) {
      this.#log("exec outlived its stream", { execId, containerId });
    }
  }
}
