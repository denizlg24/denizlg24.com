import type { Socket } from "bun";

type UnixFetch = (
  input: string,
  init: BunFetchRequestInit,
) => Promise<Response>;

/**
 * The slice of the Docker Engine API the CLI cannot do: the CLI's `attach`
 * refuses a non-TTY stdin against a TTY container, and has no resize. Both
 * go straight to the daemon's unix socket from `DOCKER_HOST`.
 */

export interface StdinAttach {
  write(data: string): Promise<void>;
  /** Holds the stream for `work`, so what it writes is not interleaved. */
  exclusive<T>(
    work: (write: (data: string) => Promise<void>) => Promise<T>,
  ): Promise<T>;
  close(): void;
}

/**
 * The daemon's default detach sequence is Ctrl-P Ctrl-Q, which would swallow
 * the owner's Ctrl-P (previous history entry). No TUI user sends Ctrl-^ then
 * Ctrl-@.
 */
const DETACH_KEYS = "ctrl-^,ctrl-@";

export class EngineError extends Error {}

const ATTACH_TIMEOUT_MS = 10_000;

interface AttachConnection {
  socket: Socket;
  closed: boolean;
  drained(): Promise<void>;
}

export class EngineClient {
  constructor(
    private readonly dockerHost: () => string | undefined = () =>
      process.env.DOCKER_HOST,
    private readonly fetchImpl: UnixFetch = fetch,
  ) {}

  #socketPath(): string {
    const host = this.dockerHost() ?? "";
    if (!host.startsWith("unix://") || host.length === "unix://".length) {
      throw new EngineError(
        `DOCKER_HOST must be a unix socket to drive a container's terminal, got "${host}"`,
      );
    }
    return host.slice("unix://".length);
  }

  async resize(name: string, cols: number, rows: number): Promise<void> {
    const response = await this.fetchImpl(
      `http://docker/containers/${encodeURIComponent(name)}/resize?h=${rows}&w=${cols}`,
      { method: "POST", unix: this.#socketPath() },
    );
    if (!response.ok) {
      throw new EngineError(
        `resize ${name}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`,
      );
    }
  }

  /** Connects on the first write and again after a failed one. */
  attachStdin(name: string): StdinAttach {
    let connection: AttachConnection | null = null;
    let tail: Promise<unknown> = Promise.resolve();
    const discard = () => {
      connection?.socket.end();
      connection = null;
    };
    const send = async (data: string): Promise<void> => {
      const bytes = Buffer.from(data, "utf8");
      const progress = { offset: 0 };
      for (let attempt = 0; ; attempt += 1) {
        try {
          if (!connection || connection.closed) {
            connection = await this.#openAttach(name);
          }
          await writeAll(connection, bytes, progress);
          return;
        } catch (error) {
          discard();
          if (attempt >= 1) throw error;
        }
      }
    };
    const exclusive: StdinAttach["exclusive"] = (work) => {
      const run = tail.then(() => work(send));
      tail = run.catch(() => {});
      return run;
    };
    return {
      write: (data) => exclusive((write) => write(data)),
      exclusive,
      close: discard,
    };
  }

  async #openAttach(name: string): Promise<AttachConnection> {
    const path = this.#socketPath();
    const request =
      `POST /containers/${encodeURIComponent(name)}/attach?stream=1&stdin=1&stdout=0&stderr=0&detachKeys=${encodeURIComponent(DETACH_KEYS)} HTTP/1.1\r\n` +
      "Host: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n";
    const ready = Promise.withResolvers<void>();
    ready.promise.catch(() => {});
    const waiters: Array<() => void> = [];
    let received = "";
    let settled = false;
    const state = { closed: false };

    const socket = await Bun.connect({
      unix: path,
      socket: {
        open(opened) {
          opened.write(request);
        },
        data(_socket, chunk) {
          if (settled) return;
          received += chunk.toString("latin1");
          const end = received.indexOf("\r\n\r\n");
          if (end === -1) return;
          settled = true;
          const status = /^HTTP\/1\.[01] (\d{3})/.exec(received)?.[1];
          if (status === "101" || status === "200") ready.resolve();
          else {
            ready.reject(
              new EngineError(
                `attach ${name}: ${received.slice(0, end).split("\r\n")[0]}`,
              ),
            );
          }
        },
        drain() {
          for (const wake of waiters.splice(0)) wake();
        },
        close() {
          state.closed = true;
          ready.reject(new EngineError(`attach ${name}: connection closed`));
          for (const wake of waiters.splice(0)) wake();
        },
        error(_socket, error) {
          ready.reject(error);
        },
        connectError(_socket, error) {
          ready.reject(error);
        },
      },
    });
    const timer = setTimeout(
      () =>
        ready.reject(new EngineError(`attach ${name}: no answer from daemon`)),
      ATTACH_TIMEOUT_MS,
    );
    try {
      await ready.promise;
    } catch (error) {
      socket.end();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return {
      socket,
      get closed() {
        return state.closed;
      },
      drained: () => new Promise<void>((resolve) => waiters.push(resolve)),
    };
  }
}

/** `progress` survives a reconnect, so bytes already written are not resent. */
async function writeAll(
  connection: AttachConnection,
  bytes: Buffer,
  progress: { offset: number },
): Promise<void> {
  while (progress.offset < bytes.byteLength) {
    if (connection.closed) throw new EngineError("attach connection closed");
    progress.offset += connection.socket.write(bytes.subarray(progress.offset));
    if (progress.offset < bytes.byteLength) await connection.drained();
  }
}
