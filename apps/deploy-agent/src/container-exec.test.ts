import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Socket, TCPSocketListener, UnixSocketListener } from "bun";

import { DockerExecClient, type ExecSession } from "./container-exec";
import type { FetchLike } from "./docker";

/**
 * A fake Docker Engine on a unix socket. JSON endpoints answer both through
 * `fetchImplementation` and over the socket; `POST /exec/:id/start` without
 * `Detach` is hijacked into a raw stream the test drives, as Docker does with
 * `Tty`.
 */

const CONTAINER = "c0ffee".repeat(10).slice(0, 64);
const HOST_PID = 424_242;
const MARKER_PID = 37;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

function marker(pid: number): string {
  return `\u001b]777;forge-pid=${pid}\u0007`;
}

interface FakeExecRecord {
  id: string;
  containerId: string;
  cmd: string[];
  running: boolean;
  exitCode: number | null;
  pid: number;
  started: boolean;
}

interface RawConnection {
  buffer: Buffer;
  hijackedExec: string | null;
}

interface ParsedRequest {
  method: string;
  path: string;
  headers: Map<string, string>;
  body: string;
  consumed: number;
}

function parseRequest(buffer: Buffer): ParsedRequest | null {
  const end = buffer.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const head = buffer.subarray(0, end).toString("latin1").split("\r\n");
  const [method = "", path = ""] = (head[0] ?? "").split(" ");
  const headers = new Map<string, string>();
  for (const line of head.slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers.set(
        line.slice(0, colon).trim().toLowerCase(),
        line.slice(colon + 1).trim(),
      );
  }
  let offset = end + 4;
  if (headers.get("transfer-encoding")?.toLowerCase() === "chunked") {
    const parts: Buffer[] = [];
    for (;;) {
      const lineEnd = buffer.indexOf("\r\n", offset);
      if (lineEnd < 0) return null;
      const size = Number.parseInt(
        buffer.subarray(offset, lineEnd).toString("latin1"),
        16,
      );
      if (buffer.length < lineEnd + 2 + size + 2) return null;
      parts.push(buffer.subarray(lineEnd + 2, lineEnd + 2 + size));
      offset = lineEnd + 2 + size + 2;
      if (size === 0) break;
    }
    return {
      method,
      path,
      headers,
      body: Buffer.concat(parts).toString("utf8"),
      consumed: offset,
    };
  }
  const length = Number(headers.get("content-length") ?? "0");
  if (buffer.length < offset + length) return null;
  return {
    method,
    path,
    headers,
    body: buffer.subarray(offset, offset + length).toString("utf8"),
    consumed: offset + length,
  };
}

function bodyRecord(body: string): Record<string, unknown> {
  if (body.trim() === "") return {};
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return {};
  return Object.fromEntries(Object.entries(parsed));
}

function signalsIn(command: readonly string[]): string[] {
  const text = command.join(" ");
  const found: Array<{ at: number; signal: string }> = [];
  for (const match of text.matchAll(/HUP|-1\b/g))
    found.push({ at: match.index ?? 0, signal: "HUP" });
  for (const match of text.matchAll(/KILL|-9\b/g))
    found.push({ at: match.index ?? 0, signal: "KILL" });
  return found.sort((a, b) => a.at - b.at).map((entry) => entry.signal);
}

class FakeDocker {
  readonly execs: FakeExecRecord[] = [];
  readonly resizes: Array<{ execId: string; query: URLSearchParams }> = [];
  readonly stdin: Buffer[] = [];
  /** The main process ignores SIGHUP when true, so only a KILL ends it. */
  ignoreHup = true;
  private mainStream: Socket<RawConnection> | null = null;
  private pendingOutput: Uint8Array[] = [];
  private nextId = 1;
  private readonly dir = mkdtempSync(join(tmpdir(), "dexec-"));
  readonly socketPath = join(this.dir, "d.sock");
  private readonly listener:
    | UnixSocketListener<RawConnection>
    | TCPSocketListener<RawConnection>;

  constructor() {
    this.listener = Bun.listen<RawConnection>({
      unix: this.socketPath,
      socket: {
        open: (socket) => {
          socket.data = { buffer: Buffer.alloc(0), hijackedExec: null };
        },
        data: (socket, chunk) => this.onData(socket, chunk),
        close: (socket) => {
          if (socket === this.mainStream) this.mainStream = null;
        },
      },
    });
  }

  stop(): void {
    this.listener.stop(true);
    rmSync(this.dir, { recursive: true, force: true });
  }

  main(): FakeExecRecord {
    const first = this.execs[0];
    if (first === undefined) throw new Error("no exec was created");
    return first;
  }

  others(): FakeExecRecord[] {
    return this.execs.slice(1);
  }

  /** Sends bytes down the hijacked stream of the main exec. */
  emit(text: string | Uint8Array): void {
    const bytes = typeof text === "string" ? ENCODER.encode(text) : text;
    if (this.mainStream === null) this.pendingOutput.push(bytes);
    else this.mainStream.write(bytes);
  }

  /** Ends the main process with a code and drops its stream, as Docker does. */
  exitMain(code: number): void {
    const main = this.main();
    main.running = false;
    main.exitCode = code;
    this.mainStream?.end();
  }

  hasStream(): boolean {
    return this.mainStream !== null;
  }

  readonly fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const body =
      init?.body === undefined || init.body === null
        ? ""
        : await new Response(init.body).text();
    const { status, json } = this.route(
      init?.method ?? "GET",
      `${url.pathname}${url.search}`,
      body,
    );
    return new Response(json === null ? null : JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  };

  private route(
    method: string,
    rawPath: string,
    body: string,
  ): { status: number; json: unknown } {
    const url = new URL(rawPath, "http://docker");
    const path = url.pathname.replace(/^\/v[\d.]+/, "");
    const create = /^\/containers\/([^/]+)\/exec$/.exec(path);
    if (method === "POST" && create) {
      const payload = bodyRecord(body);
      const cmd = Array.isArray(payload.Cmd)
        ? payload.Cmd.filter((part): part is string => typeof part === "string")
        : [];
      const record: FakeExecRecord = {
        id: `exec${this.nextId++}`,
        containerId: create[1] ?? "",
        cmd,
        running: true,
        exitCode: null,
        pid: this.execs.length === 0 ? HOST_PID : HOST_PID + this.nextId,
        started: false,
      };
      this.execs.push(record);
      return { status: 201, json: { Id: record.id } };
    }
    const inspect = /^\/exec\/([^/]+)\/json$/.exec(path);
    if (method === "GET" && inspect) {
      const record = this.execs.find((entry) => entry.id === inspect[1]);
      if (record === undefined)
        return { status: 404, json: { message: "no such exec" } };
      return {
        status: 200,
        json: {
          ID: record.id,
          Running: record.running,
          ExitCode: record.exitCode,
          Pid: record.pid,
          ContainerID: record.containerId,
          ProcessConfig: {
            entrypoint: record.cmd[0] ?? "",
            arguments: record.cmd.slice(1),
            tty: true,
          },
        },
      };
    }
    const resize = /^\/exec\/([^/]+)\/resize$/.exec(path);
    if (method === "POST" && resize) {
      this.resizes.push({ execId: resize[1] ?? "", query: url.searchParams });
      return { status: 201, json: null };
    }
    const start = /^\/exec\/([^/]+)\/start$/.exec(path);
    if (method === "POST" && start) {
      const record = this.execs.find((entry) => entry.id === start[1]);
      if (record === undefined)
        return { status: 404, json: { message: "no such exec" } };
      this.runHelper(record);
      return { status: 200, json: null };
    }
    return { status: 404, json: { message: `unhandled ${method} ${path}` } };
  }

  /** Any exec after the first is the client's own helper: apply its signals and finish. */
  private runHelper(record: FakeExecRecord): void {
    record.started = true;
    if (record === this.execs[0]) return;
    const main = this.main();
    const targetsMarker = record.cmd.join(" ").includes(String(MARKER_PID));
    if (targetsMarker && main.running) {
      const signals = signalsIn(record.cmd);
      if (
        signals.includes("KILL") ||
        (signals.includes("HUP") && !this.ignoreHup)
      ) {
        main.running = false;
        main.exitCode = signals.includes("KILL") ? 137 : 129;
        this.mainStream?.end();
      }
    }
    record.running = false;
    record.exitCode = 0;
  }

  private onData(socket: Socket<RawConnection>, chunk: Buffer): void {
    const state = socket.data;
    if (state.hijackedExec !== null) {
      this.stdin.push(Buffer.from(chunk));
      return;
    }
    state.buffer = Buffer.concat([state.buffer, chunk]);
    for (;;) {
      const request = parseRequest(state.buffer);
      if (request === null) return;
      state.buffer = state.buffer.subarray(request.consumed);
      const path = request.path.replace(/^\/v[\d.]+/, "");
      const start = /^\/exec\/([^/?]+)\/start/.exec(path);
      const detach = bodyRecord(request.body).Detach === true;
      if (request.method === "POST" && start && !detach) {
        const record = this.execs.find((entry) => entry.id === start[1]);
        if (record === undefined) {
          socket.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
          continue;
        }
        socket.write(
          "HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n",
        );
        state.hijackedExec = record.id;
        if (record === this.execs[0]) {
          record.started = true;
          this.mainStream = socket;
          for (const pending of this.pendingOutput.splice(0))
            socket.write(pending);
        } else {
          this.runHelper(record);
          socket.end();
        }
        if (state.buffer.length > 0) this.stdin.push(state.buffer);
        return;
      }
      const { status, json } = this.route(
        request.method,
        request.path,
        request.body,
      );
      const payload = json === null ? "" : JSON.stringify(json);
      socket.write(
        `HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
      );
    }
  }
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

interface Opened {
  docker: FakeDocker;
  session: ExecSession;
  output: () => string;
  closes: Array<number | null>;
}

const dockers: FakeDocker[] = [];

afterEach(() => {
  for (const docker of dockers.splice(0)) docker.stop();
});

async function open(
  command: readonly string[] = ["ls", "-la"],
  prepare: (docker: FakeDocker) => void = () => {},
): Promise<Opened> {
  const docker = new FakeDocker();
  dockers.push(docker);
  prepare(docker);
  const client = new DockerExecClient({
    socketPath: docker.socketPath,
    fetchImplementation: docker.fetch,
  });
  const chunks: Uint8Array[] = [];
  const closes: Array<number | null> = [];
  const session = await client.open({
    containerId: CONTAINER,
    command,
    cols: 100,
    rows: 30,
    onData: (chunk) => chunks.push(new Uint8Array(chunk)),
    onClose: (code) => closes.push(code),
  });
  return {
    docker,
    session,
    closes,
    output: () => DECODER.decode(Buffer.concat(chunks)),
  };
}

describe("DockerExecClient command wrapping", () => {
  test("creates the exec in the requested container with the command wrapped, not bare", async () => {
    const { docker } = await open(["ls", "-la", "/app"]);
    const main = docker.main();
    expect(main.containerId).toBe(CONTAINER);
    expect(main.cmd).not.toEqual(["ls", "-la", "/app"]);
    expect(main.cmd.length).toBeGreaterThan(3);
    expect(main.cmd.slice(-3)).toEqual(["ls", "-la", "/app"]);
  });
});

describe("DockerExecClient output", () => {
  test("strips the pid marker from the start of the output", async () => {
    const { docker, output } = await open(["sh"], (fake) => {
      fake.emit(`${marker(MARKER_PID)}/app $ `);
    });
    await waitUntil(() => output() === "/app $ ", "output");
    docker.emit("ls\r\n");
    await waitUntil(() => output() === "/app $ ls\r\n", "more output");
  });

  test("strips the pid marker when it is split across chunks", async () => {
    const { docker, output } = await open(["sh"]);
    await waitUntil(() => docker.hasStream(), "stream");
    const whole = `${marker(MARKER_PID)}hello\r\n`;
    docker.emit(whole.slice(0, 3));
    await Bun.sleep(30);
    docker.emit(whole.slice(3, 14));
    await Bun.sleep(30);
    docker.emit(whole.slice(14));
    await waitUntil(() => output() === "hello\r\n", "output", 2_000);
  });

  test("strips a marker split one byte at a time", async () => {
    const { docker, output } = await open(["sh"]);
    await waitUntil(() => docker.hasStream(), "stream");
    for (const char of `${marker(MARKER_PID)}ok`) {
      docker.emit(char);
      await Bun.sleep(5);
    }
    await waitUntil(() => output() === "ok", "output", 2_000);
  });

  test("passes output with no marker through unchanged, as when the exec fails to start", async () => {
    const failure =
      'OCI runtime exec failed: exec failed: unable to start container process: exec: "bash": executable file not found in $PATH: unknown\r\n';
    const { docker, output, closes } = await open(["bash"], (fake) => {
      fake.emit(failure);
    });
    await waitUntil(() => docker.hasStream() || output().length > 0, "stream");
    docker.exitMain(126);
    await waitUntil(() => closes.length > 0, "close");
    expect(output()).toBe(failure);
    expect(closes).toEqual([126]);
  });

  test("does not swallow a later occurrence of marker-like bytes", async () => {
    const { docker, output } = await open(["sh"], (fake) => {
      fake.emit(`${marker(MARKER_PID)}a`);
    });
    await waitUntil(() => output() === "a", "first output");
    docker.emit(`${marker(99)}b`);
    await waitUntil(() => output() === `a${marker(99)}b`, "second output");
  });
});

describe("DockerExecClient session", () => {
  test("writes stdin to the hijacked stream", async () => {
    const { docker, session } = await open(["sh"], (fake) => {
      fake.emit(marker(MARKER_PID));
    });
    await waitUntil(() => docker.hasStream(), "stream");
    session.write(ENCODER.encode("echo hi\r"));
    await waitUntil(
      () => Buffer.concat(docker.stdin).toString("utf8").includes("echo hi\r"),
      "stdin",
    );
  });

  test("resizes the exec through the engine API", async () => {
    const { docker, session } = await open(["sh"]);
    await session.resize(132, 43);
    const last = docker.resizes.at(-1);
    expect(last?.execId).toBe(docker.main().id);
    expect(last?.query.get("w")).toBe("132");
    expect(last?.query.get("h")).toBe("43");
  });

  test("reports the process's exit code once when it ends", async () => {
    const { docker, closes } = await open(["sh"], (fake) => {
      fake.emit(marker(MARKER_PID));
    });
    await waitUntil(() => docker.hasStream(), "stream");
    docker.exitMain(3);
    await waitUntil(() => closes.length > 0, "close");
    await Bun.sleep(50);
    expect(closes).toEqual([3]);
  });
});

describe("DockerExecClient close", () => {
  test("sends HUP and then KILL to the in-container pid of a process that will not exit", async () => {
    const { docker, session, output } = await open(["sh"], (fake) => {
      fake.emit(`${marker(MARKER_PID)}$ `);
    });
    await waitUntil(() => output() === "$ ", "prompt");
    session.close();
    await waitUntil(
      () =>
        docker
          .others()
          .flatMap((exec) => signalsIn(exec.cmd))
          .includes("KILL"),
      "KILL",
      14_000,
    );
    const helpers = docker.others();
    for (const helper of helpers) expect(helper.containerId).toBe(CONTAINER);
    const signals = helpers.flatMap((exec) => signalsIn(exec.cmd));
    expect(signals.indexOf("HUP")).toBeGreaterThanOrEqual(0);
    expect(signals.indexOf("HUP")).toBeLessThan(signals.indexOf("KILL"));
    const text = helpers.map((exec) => exec.cmd.join(" ")).join("\n");
    expect(text).toContain(String(MARKER_PID));
    expect(text).not.toContain(String(HOST_PID));
    expect(docker.main().running).toBe(false);
  }, 20_000);

  test("sends nothing to a process that has already exited", async () => {
    const { docker, session, closes } = await open(["sh"], (fake) => {
      fake.emit(marker(MARKER_PID));
    });
    await waitUntil(() => docker.hasStream(), "stream");
    docker.exitMain(0);
    await waitUntil(() => closes.length > 0, "close");
    session.close();
    await Bun.sleep(1_500);
    expect(docker.others()).toEqual([]);
  }, 10_000);
});
