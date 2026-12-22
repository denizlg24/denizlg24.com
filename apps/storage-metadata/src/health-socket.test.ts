import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

const TOKEN = "metadata-token-for-health-socket-tests";
const WITNESS_VALUE = "witness-value-abcdef123456";

let directory = "";
let namespaceRoot = "";
let witnessPath = "";
let socketPath = "";
let healthSocketPath = "";
let service: Subprocess | null = null;
let output = "";

/**
 * The service chowns its sockets to a fixed group, which only root may do, so
 * this spawns the real binary only when running as root (e.g. in a container).
 */
const asRoot = process.getuid?.() === 0;
const suite = asRoot ? describe : describe.skip;

async function waitFor(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    if (service?.exitCode !== null && service?.exitCode !== undefined)
      return false;
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}

function health(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://localhost${path}`, { ...init, unix: healthSocketPath });
}

beforeAll(async () => {
  if (!asRoot) return;
  directory = await mkdtemp(join(tmpdir(), "smh-"));
  namespaceRoot = join(directory, "ns");
  await mkdir(namespaceRoot);
  witnessPath = join(namespaceRoot, ".denizcloud-mount-witness");
  await writeFile(witnessPath, WITNESS_VALUE);
  socketPath = join(directory, "metadata.sock");
  healthSocketPath = join(directory, "metadata-health.sock");
  service = Bun.spawn(["bun", "run", join(import.meta.dir, "index.ts")], {
    env: {
      ...process.env,
      STORAGE_NAMESPACE_ROOT: namespaceRoot,
      STORAGE_METADATA_SOCKET: socketPath,
      STORAGE_METADATA_TOKEN: TOKEN,
      STORAGE_NAMESPACE_WITNESS_PATH_HOST: witnessPath,
      STORAGE_NAMESPACE_WITNESS_VALUE: WITNESS_VALUE,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const started = await waitFor(healthSocketPath, 10_000);
  if (!started) {
    service.kill();
    const stderr =
      service.stderr instanceof ReadableStream
        ? await new Response(service.stderr).text()
        : "";
    output = stderr;
    throw new Error(
      `health socket never appeared at ${healthSocketPath}\n${output}`,
    );
  }
}, 20_000);

afterAll(async () => {
  service?.kill();
  await service?.exited;
  if (directory) await rm(directory, { recursive: true, force: true });
});

suite("storage-metadata health socket", () => {
  it("listens beside the main socket with .sock replaced by -health.sock", () => {
    expect(existsSync(healthSocketPath)).toBe(true);
  });

  it("answers GET /healthz with 200 while the namespace is mounted", async () => {
    expect((await health("/healthz")).status).toBe(200);
  });

  it("answers 404 to another method on /healthz", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await health("/healthz", { method })).status).toBe(404);
    }
  });

  it("answers 404 to any other path", async () => {
    for (const path of [
      "/",
      "/v1/entries",
      "/watch",
      "/healthz/extra",
      "/metrics",
    ]) {
      expect((await health(path)).status).toBe(404);
    }
  });

  it("answers 404 to another path even with the service token", async () => {
    const response = await health("/v1/entries", {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(404);
  });

  it("returns no data on a refused request", async () => {
    const body = await (await health("/v1/entries")).text();
    expect(body).not.toContain(namespaceRoot);
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain(WITNESS_VALUE);
    expect(body).not.toContain(".denizcloud-mount-witness");
  });

  it("answers 503 when the namespace is unmounted", async () => {
    await rm(witnessPath);
    try {
      expect((await health("/healthz")).status).toBe(503);
    } finally {
      await writeFile(witnessPath, WITNESS_VALUE);
    }
  });

  it("answers 200 again once the namespace is back", async () => {
    expect((await health("/healthz")).status).toBe(200);
  });
});
