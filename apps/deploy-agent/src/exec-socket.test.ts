import { afterEach, describe, expect, test } from "bun:test";
import {
  EXEC_CLOSE,
  type ExecServerFrame,
  execServerFrameSchema,
} from "@repo/schemas/cloud";
import type { Server, Socket } from "bun";

import {
  DEFAULT_SHELL_COMMAND,
  type ExecOpenOptions,
  type ExecSession,
} from "./container-exec";
import {
  ForgeContainerNotFoundError,
  type ForgeDockerContainer,
} from "./docker";
import {
  createExecSocket,
  DEFAULT_EXEC_LIMITS,
  type ExecSocketData,
  type ExecSocketLimits,
} from "./exec-socket";

const TOKEN = "x".repeat(48);
const DEPLOYMENT = "5f0c7a52-0000-4000-8000-000000000001";
const OTHER_DEPLOYMENT = "5f0c7a52-0000-4000-8000-000000000002";
const KIB = 1024;
const MIB = 1024 * KIB;

function hexId(n: number): string {
  return n.toString(16).padStart(2, "0").repeat(32);
}

const RUNNING = hexId(1);
const EXITED = hexId(2);
const UNKNOWN = hexId(3);

function container(
  id: string,
  overrides: Partial<ForgeDockerContainer> = {},
): ForgeDockerContainer {
  return {
    id,
    name: `forge-app-${id.slice(0, 8)}`,
    image: "forge/app:abc1234",
    imageId: `sha256:${"0".repeat(64)}`,
    state: "running",
    status: "Up 2 hours",
    health: "healthy",
    createdAt: "2026-12-01T00:00:00.000Z",
    deploymentId: DEPLOYMENT,
    targetId: "5f0c7a52-0000-4000-8000-0000000000aa",
    projectSlug: "app",
    kind: "production",
    ...overrides,
  };
}

interface FakeSession {
  options: ExecOpenOptions;
  writes: Uint8Array[];
  resizes: Array<[number, number]>;
  closes: number;
}

class FakeExec {
  readonly sessions: FakeSession[] = [];

  async open(options: ExecOpenOptions): Promise<ExecSession> {
    const record: FakeSession = {
      options,
      writes: [],
      resizes: [],
      closes: 0,
    };
    this.sessions.push(record);
    return {
      write(data: Uint8Array) {
        record.writes.push(new Uint8Array(data));
      },
      async resize(cols: number, rows: number) {
        record.resizes.push([cols, rows]);
      },
      close() {
        record.closes += 1;
      },
    };
  }

  last(): FakeSession {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error("no exec was opened");
    return session;
  }
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function waitUntil(
  condition: () => boolean,
  label: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

/**
 * A minimal RFC 6455 client over a raw TCP socket. The DOM `WebSocket` type
 * this package compiles against cannot send an `Authorization` header, which
 * is how the agent authenticates every route.
 */
class RawSocket {
  open = false;
  private queue: Buffer[] = [];
  private socket: Socket<undefined> | null = null;
  private buffer = Buffer.alloc(0);
  private handshakeDone = false;
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  /** Events that arrive with the 101, before anyone has attached. */
  private backlog: Array<
    | { kind: "text"; text: string }
    | { kind: "binary"; bytes: Uint8Array }
    | { kind: "close"; code: number }
  > = [];
  private handlers: {
    text: (text: string) => void;
    binary: (bytes: Uint8Array) => void;
    close: (code: number) => void;
  } | null = null;

  attach(handlers: {
    text: (text: string) => void;
    binary: (bytes: Uint8Array) => void;
    close: (code: number) => void;
  }): void {
    this.handlers = handlers;
    for (const event of this.backlog.splice(0)) {
      if (event.kind === "text") handlers.text(event.text);
      else if (event.kind === "binary") handlers.binary(event.bytes);
      else handlers.close(event.code);
    }
  }

  private onText(text: string): void {
    if (this.handlers === null) this.backlog.push({ kind: "text", text });
    else this.handlers.text(text);
  }

  private onBinary(bytes: Uint8Array): void {
    if (this.handlers === null) this.backlog.push({ kind: "binary", bytes });
    else this.handlers.binary(bytes);
  }

  private onClose(code: number): void {
    if (this.handlers === null) this.backlog.push({ kind: "close", code });
    else this.handlers.close(code);
  }

  static async connect(
    host: string,
    port: number,
    path: string,
    headers: Record<string, string>,
  ): Promise<RawSocket> {
    const raw = new RawSocket();
    const key = Buffer.from(
      crypto.getRandomValues(new Uint8Array(16)),
    ).toString("base64");
    await new Promise<void>((resolve, reject) => {
      raw.handshake = { resolve, reject };
      Bun.connect<undefined>({
        hostname: host,
        port,
        socket: {
          open: (socket) => {
            raw.socket = socket;
            const lines = [
              `GET ${path} HTTP/1.1`,
              `Host: ${host}:${port}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              `Sec-WebSocket-Key: ${key}`,
              "Sec-WebSocket-Version: 13",
              ...Object.entries(headers).map(
                ([name, value]) => `${name}: ${value}`,
              ),
            ];
            raw.write(Buffer.from(`${lines.join("\r\n")}\r\n\r\n`));
          },
          data: (_socket, chunk) => raw.receive(chunk),
          drain: () => raw.flush(),
          close: () => raw.finish(1006),
          error: () => raw.finish(1006),
        },
      }).catch(reject);
    });
    return raw;
  }

  private handshake: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;

  send(data: string | Uint8Array): void {
    const payload =
      typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    this.frame(typeof data === "string" ? 0x1 : 0x2, payload);
  }

  close(code = 1000): void {
    if (!this.open) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    this.frame(0x8, payload);
  }

  private frame(opcode: number, payload: Buffer): void {
    const length = payload.length;
    const header =
      length < 126
        ? Buffer.alloc(2)
        : length < 65_536
          ? Buffer.alloc(4)
          : Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    if (length < 126) header[1] = 0x80 | length;
    else if (length < 65_536) {
      header[1] = 0x80 | 126;
      header.writeUInt16BE(length, 2);
    } else {
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    const mask = Buffer.from(crypto.getRandomValues(new Uint8Array(4)));
    const masked = Buffer.alloc(length);
    for (let i = 0; i < length; i++)
      masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    this.write(Buffer.concat([header, mask, masked]));
  }

  private write(bytes: Buffer): void {
    this.queue.push(bytes);
    this.flush();
  }

  private flush(): void {
    const socket = this.socket;
    if (socket === null) return;
    while (this.queue.length > 0) {
      const next = this.queue[0];
      if (next === undefined) break;
      const written = socket.write(next);
      if (written < next.length) {
        this.queue[0] = next.subarray(Math.max(written, 0));
        return;
      }
      this.queue.shift();
    }
  }

  private finish(code: number): void {
    if (this.handshake !== null) {
      this.handshake.reject(new Error("socket closed before the upgrade"));
      this.handshake = null;
    }
    if (!this.open) return;
    this.open = false;
    this.onClose(code);
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.handshakeDone) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const status = this.buffer
        .subarray(0, end)
        .toString("latin1")
        .split(" ")[1];
      this.buffer = this.buffer.subarray(end + 4);
      this.handshakeDone = true;
      if (status !== "101") {
        this.handshake?.reject(new Error(`upgrade refused with ${status}`));
        this.handshake = null;
        this.socket?.end();
        return;
      }
      this.open = true;
      this.handshake?.resolve();
      this.handshake = null;
    }
    for (;;) {
      if (this.buffer.length < 2) return;
      const first = this.buffer[0] ?? 0;
      const second = this.buffer[1] ?? 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buffer.length < offset + length) return;
      const payload = Buffer.from(
        this.buffer.subarray(offset, offset + length),
      );
      this.buffer = this.buffer.subarray(offset + length);
      const opcode = first & 0x0f;
      const fin = (first & 0x80) !== 0;
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        if (this.open) {
          const echo = Buffer.alloc(2);
          echo.writeUInt16BE(code === 1005 ? 1000 : code, 0);
          this.frame(0x8, echo);
        }
        this.open = false;
        this.onClose(code);
        this.socket?.end();
        return;
      }
      if (opcode === 0x9) {
        this.frame(0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode !== 0) this.fragmentOpcode = opcode;
      this.fragments.push(payload);
      if (!fin) continue;
      const message = Buffer.concat(this.fragments);
      this.fragments = [];
      if (this.fragmentOpcode === 0x1) this.onText(message.toString("utf8"));
      else this.onBinary(new Uint8Array(message));
    }
  }
}

class Client {
  readonly frames: ExecServerFrame[] = [];
  readonly output: Uint8Array[] = [];
  closeCode: number | null = null;

  constructor(readonly ws: RawSocket) {
    ws.attach({
      text: (text) => {
        this.frames.push(execServerFrameSchema.parse(JSON.parse(text)));
      },
      binary: (bytes) => {
        this.output.push(bytes);
      },
      close: (code) => {
        if (this.closeCode === null) this.closeCode = code;
      },
    });
  }

  async ready(): Promise<ExecServerFrame> {
    await waitUntil(
      () => this.frames.some((frame) => frame.t === "ready"),
      "ready frame",
    );
    const ready = this.frames.find((frame) => frame.t === "ready");
    if (ready === undefined) throw new Error("unreachable");
    return ready;
  }

  async closed(timeoutMs = 3_000): Promise<number> {
    await waitUntil(() => this.closeCode !== null, "close", timeoutMs);
    return this.closeCode ?? -1;
  }

  outputBytes(): number {
    return this.output.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  }
}

interface Harness {
  exec: FakeExec;
  server: Server<ExecSocketData>;
  matches: (request: Request) => boolean;
  base: string;
  connect: (path: string) => Promise<Client>;
  attempt: (
    path: string,
    headers?: Record<string, string>,
  ) => Promise<Response>;
}

const servers: Array<Server<ExecSocketData>> = [];
const clients: Client[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.ws.close();
  for (const server of servers.splice(0)) server.stop(true);
});

function harness(
  limits: Partial<ExecSocketLimits> = {},
  containers: ForgeDockerContainer[] = [
    container(RUNNING),
    container(EXITED, { state: "exited", status: "Exited (0)" }),
    container(hexId(10)),
    container(hexId(11)),
    container(hexId(12)),
    container(hexId(13)),
    container(hexId(14)),
  ],
): Harness {
  const exec = new FakeExec();
  const byId = new Map(containers.map((entry) => [entry.id, entry]));
  const socket = createExecSocket({
    token: TOKEN,
    resolveContainer: async (reference) => {
      const found = byId.get(reference);
      if (found === undefined) throw new ForgeContainerNotFoundError();
      return found;
    },
    exec,
    limits,
    logger: { info: () => {}, error: () => {} },
  });
  const server = Bun.serve<ExecSocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => socket.handle(request, srv),
    websocket: socket.websocket,
  });
  servers.push(server);
  const base = `127.0.0.1:${server.port}`;

  return {
    exec,
    server,
    matches: socket.matches,
    base,
    async connect(path) {
      const ws = await RawSocket.connect("127.0.0.1", server.port ?? 0, path, {
        Authorization: `Bearer ${TOKEN}`,
      });
      const client = new Client(ws);
      clients.push(client);
      return client;
    },
    async attempt(path, headers = { authorization: `Bearer ${TOKEN}` }) {
      return await fetch(`http://${base}${path}`, {
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "sec-websocket-version": "13",
          ...headers,
        },
      });
    },
  };
}

function execPath(id: string, query = ""): string {
  return `/containers/${id}/exec${query === "" ? "" : `?${query}`}`;
}

async function expectRefusal(
  response: Response,
  status: number,
  code?: string,
): Promise<void> {
  expect(response.status).toBe(status);
  const body = await response.text();
  if (code !== undefined) expect(body).toContain(code);
}

describe("exec socket limits", () => {
  test("defaults to 8 sessions, 2 per container, 15 min idle, 2 h lifetime, 64 KiB input, 4 MiB buffered output", () => {
    expect(DEFAULT_EXEC_LIMITS).toEqual({
      maxSessions: 8,
      maxSessionsPerContainer: 2,
      idleMs: 15 * 60 * 1_000,
      lifetimeMs: 2 * 60 * 60 * 1_000,
      maxInputBytes: 64 * KIB,
      maxBufferedOutputBytes: 4 * MIB,
    });
  });
});

describe("exec socket refusals", () => {
  test("matches the exec upgrade path and nothing else", () => {
    const { matches } = harness();
    expect(matches(new Request(`http://agent${execPath(RUNNING)}`))).toBe(true);
    expect(matches(new Request("http://agent/containers"))).toBe(false);
    expect(
      matches(new Request(`http://agent/containers/${RUNNING}/logs`)),
    ).toBe(false);
  });

  test("answers 401 without a token", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath(RUNNING), {}), 401);
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 401 for a wrong token of the same length", async () => {
    const h = harness();
    const response = await h.attempt(execPath(RUNNING), {
      authorization: `Bearer ${"y".repeat(48)}`,
    });
    await expectRefusal(response, 401);
  });

  test("answers 401 for a wrong token of another length", async () => {
    const h = harness();
    const response = await h.attempt(execPath(RUNNING), {
      authorization: "Bearer short",
    });
    await expectRefusal(response, 401);
  });

  test("answers 400 for a container id that is not hex", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath("forge-app-web")), 400);
    await expectRefusal(await h.attempt(execPath("0123456789abcdeg")), 400);
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 400 for a container id shorter than 12 characters", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath("abcdef01234")), 400);
  });

  test("answers 400 for out-of-range terminal dimensions", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath(RUNNING, "cols=19")), 400);
    await expectRefusal(await h.attempt(execPath(RUNNING, "rows=201")), 400);
    await expectRefusal(await h.attempt(execPath(RUNNING, "cols=abc")), 400);
  });

  test("answers 400 for a deployment that is not a uuid", async () => {
    const h = harness();
    await expectRefusal(
      await h.attempt(execPath(RUNNING, "deployment=nope")),
      400,
    );
  });

  test("answers 426 to a request that is not an upgrade", async () => {
    const h = harness();
    const response = await fetch(`http://${h.base}${execPath(RUNNING)}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    await expectRefusal(response, 426);
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 404 for a container outside the Forge label filter", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath(UNKNOWN)), 404);
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 403 DEPLOYMENT_MISMATCH when the deployment is not the container's", async () => {
    const h = harness();
    const response = await h.attempt(
      execPath(RUNNING, `deployment=${OTHER_DEPLOYMENT}`),
    );
    await expectRefusal(response, 403, "DEPLOYMENT_MISMATCH");
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 403 DEPLOYMENT_MISMATCH for a container with no deployment label", async () => {
    const h = harness({}, [container(RUNNING, { deploymentId: null })]);
    const response = await h.attempt(
      execPath(RUNNING, `deployment=${DEPLOYMENT}`),
    );
    await expectRefusal(response, 403, "DEPLOYMENT_MISMATCH");
  });

  test("answers 409 NOT_RUNNING for a stopped container", async () => {
    const h = harness();
    await expectRefusal(await h.attempt(execPath(EXITED)), 409, "NOT_RUNNING");
    expect(h.exec.sessions).toHaveLength(0);
  });

  test("answers 429 to a third session on one container", async () => {
    const h = harness();
    await (await h.connect(execPath(RUNNING))).ready();
    await (await h.connect(execPath(RUNNING))).ready();
    await expectRefusal(await h.attempt(execPath(RUNNING)), 429);
    expect(h.exec.sessions).toHaveLength(2);
  });

  test("a container at its limit does not block another container", async () => {
    const h = harness();
    await (await h.connect(execPath(RUNNING))).ready();
    await (await h.connect(execPath(RUNNING))).ready();
    await (await h.connect(execPath(hexId(10)))).ready();
    expect(h.exec.sessions).toHaveLength(3);
  });

  test("answers 429 to a ninth session across containers", async () => {
    const h = harness();
    for (const id of [RUNNING, hexId(10), hexId(11), hexId(12)]) {
      await (await h.connect(execPath(id))).ready();
      await (await h.connect(execPath(id))).ready();
    }
    await expectRefusal(await h.attempt(execPath(hexId(13))), 429);
    expect(h.exec.sessions).toHaveLength(8);
  });

  test("a closed session frees its slot", async () => {
    const h = harness();
    const first = await h.connect(execPath(RUNNING));
    await first.ready();
    await (await h.connect(execPath(RUNNING))).ready();
    first.ws.close();
    await first.closed();
    await waitUntil(() => h.exec.sessions[0]?.closes === 1, "exec close");
    await (await h.connect(execPath(RUNNING))).ready();
    expect(h.exec.sessions).toHaveLength(3);
  });
});

describe("exec socket session", () => {
  test("opens the exec with the query's command and size, then sends ready with that command", async () => {
    const h = harness();
    const client = await h.connect(
      execPath(
        RUNNING,
        `deployment=${DEPLOYMENT}&command=ls&command=-la&command=/app&cols=132&rows=43`,
      ),
    );
    const ready = await client.ready();
    expect(ready).toEqual({ t: "ready", command: ["ls", "-la", "/app"] });
    const { options } = h.exec.last();
    expect(options.containerId).toBe(RUNNING);
    expect([...options.command]).toEqual(["ls", "-la", "/app"]);
    expect(options.cols).toBe(132);
    expect(options.rows).toBe(43);
  });

  test("defaults to the shell command when the query names none", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    const ready = await client.ready();
    expect(ready).toEqual({ t: "ready", command: [...DEFAULT_SHELL_COMMAND] });
    expect([...h.exec.last().options.command]).toEqual([
      ...DEFAULT_SHELL_COMMAND,
    ]);
  });

  test("forwards binary frames to the process's stdin byte for byte", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    const input = new Uint8Array([0x6c, 0x73, 0x0d, 0x00, 0xff, 0x1b]);
    client.ws.send(input);
    await waitUntil(
      () => concat(h.exec.last().writes).byteLength === input.byteLength,
      "stdin",
    );
    expect(concat(h.exec.last().writes)).toEqual(input);
  });

  test("forwards the process's output as binary frames", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    const chunk = new Uint8Array([0x24, 0x20, 0xe2, 0x9c, 0x93, 0x0a]);
    h.exec.last().options.onData(chunk);
    await waitUntil(() => client.outputBytes() === chunk.byteLength, "stdout");
    expect(concat(client.output)).toEqual(chunk);
  });

  test("applies a resize frame to the exec", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(JSON.stringify({ t: "resize", cols: 100, rows: 30 }));
    await waitUntil(() => h.exec.last().resizes.length === 1, "resize");
    expect(h.exec.last().resizes).toEqual([[100, 30]]);
  });

  test("answers ping with pong", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(JSON.stringify({ t: "ping" }));
    await waitUntil(
      () => client.frames.some((frame) => frame.t === "pong"),
      "pong",
    );
  });

  test("closes 1008 on a control frame that is not JSON", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send("ls -la");
    expect(await client.closed()).toBe(1008);
    await waitUntil(() => h.exec.last().closes > 0, "exec close");
  });

  test("closes 1008 on a resize frame outside the allowed size", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(JSON.stringify({ t: "resize", cols: 5, rows: 30 }));
    expect(await client.closed()).toBe(1008);
    expect(h.exec.last().resizes).toEqual([]);
  });

  test("closes 1008 on a control frame of an unknown type", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(JSON.stringify({ t: "exec", command: ["rm"] }));
    expect(await client.closed()).toBe(1008);
  });

  test("accepts an input frame of exactly 64 KiB", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(new Uint8Array(64 * KIB).fill(0x61));
    await waitUntil(
      () => concat(h.exec.last().writes).byteLength === 64 * KIB,
      "64 KiB of stdin",
    );
    expect(client.closeCode).toBeNull();
  });

  test("closes 1009 on an input frame over 64 KiB and does not forward it", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.send(new Uint8Array(64 * KIB + 1).fill(0x61));
    expect(await client.closed()).toBe(1009);
    expect(concat(h.exec.last().writes).byteLength).toBe(0);
  });

  test("sends exit with the process's code when it ends", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    h.exec.last().options.onClose(7);
    await waitUntil(
      () => client.frames.some((frame) => frame.t === "exit"),
      "exit frame",
    );
    expect(client.frames.find((frame) => frame.t === "exit")).toEqual({
      t: "exit",
      code: 7,
    });
  });

  test("sends exit with a null code when the code is unknown", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    h.exec.last().options.onClose(null);
    await waitUntil(
      () => client.frames.some((frame) => frame.t === "exit"),
      "exit frame",
    );
    expect(client.frames.find((frame) => frame.t === "exit")).toEqual({
      t: "exit",
      code: null,
    });
  });

  test("closes the exec when the client closes the socket", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    client.ws.close();
    await waitUntil(() => h.exec.last().closes > 0, "exec close");
  });

  test("closes an idle session with the idle code and closes its exec", async () => {
    const h = harness({ idleMs: 150 });
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    expect(await client.closed()).toBe(EXEC_CLOSE.idle);
    await waitUntil(() => h.exec.last().closes > 0, "exec close");
  });

  test("closes a session at its lifetime even while it is active", async () => {
    const h = harness({ lifetimeMs: 400, idleMs: 60_000 });
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    const typing = setInterval(() => {
      if (client.ws.open) client.ws.send(new Uint8Array([0x61]));
    }, 40);
    try {
      expect(await client.closed()).toBe(EXEC_CLOSE.lifetime);
    } finally {
      clearInterval(typing);
    }
    await waitUntil(() => h.exec.last().closes > 0, "exec close");
  });

  test("closes 4413 when unsent output passes 4 MiB", async () => {
    const h = harness();
    const client = await h.connect(execPath(RUNNING));
    await client.ready();
    const { onData } = h.exec.last().options;
    const chunk = new Uint8Array(4 * MIB).fill(0x62);
    for (let i = 0; i < 6; i++) onData(chunk);
    expect(await client.closed(10_000)).toBe(EXEC_CLOSE.backpressure);
    await waitUntil(() => h.exec.last().closes > 0, "exec close");
  });
});
