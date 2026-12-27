import { spawn } from "node:child_process";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, connect, createServer as createTcp } from "node:net";
import { dirname, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import { pool } from "@/db";
import { publicUrl } from "@/lib/config";
import { SYNC_PATH } from "@/lib/sync/protocol";
import { SyncServer } from "./sync/server";

/**
 * The process on the public port. It answers the sync socket itself and passes
 * everything else to Next on loopback: a standalone Next build cannot be
 * embedded in a custom server, and a route handler cannot hold a socket.
 */
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const port = Number(process.env.PORT ?? 3017);
const HOST = "127.0.0.1";

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createTcp();
    probe.once("error", fail);
    probe.listen(0, HOST, () => {
      const { port: found } = probe.address() as AddressInfo;
      probe.close(() => done(found));
    });
  });
}

const inner = await freePort();
const next = spawn(
  process.execPath,
  dev
    ? ["node_modules/next/dist/bin/next", "dev", "-H", HOST, "-p", `${inner}`]
    : [
        process.env.LATEX_NEXT_SERVER ??
          resolve(app, ".next/standalone/apps/latex/server.js"),
      ],
  {
    cwd: app,
    stdio: "inherit",
    env: { ...process.env, PORT: `${inner}`, HOSTNAME: HOST },
  },
);

function pass(request: IncomingMessage, response: ServerResponse): void {
  const upstream = httpRequest(
    {
      host: HOST,
      port: inner,
      method: request.method,
      path: request.url,
      headers: request.headers,
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
      answer.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (response.headersSent) response.destroy();
    else response.writeHead(502, { "retry-after": "2" }).end("Starting up");
  });
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
}

/** Next's own socket in development, for hot reloading. */
function tunnel(request: IncomingMessage, socket: Duplex, head: Buffer): void {
  const upstream = connect(inner, HOST, () => {
    const headers: string[] = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2)
      headers.push(
        `${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`,
      );
    upstream.write(
      `${request.method} ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`,
    );
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

const origins = new Set([new URL(publicUrl()).origin]);
const sync = new SyncServer(origins);
const server = createServer(pass);
server.on("upgrade", (request, socket, head) => {
  if (request.url?.split("?")[0] === SYNC_PATH)
    sync.upgrade(request, socket, head);
  else if (dev) tunnel(request, socket, head);
  else socket.destroy();
});

let stopping = false;
async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  const late = setTimeout(() => process.exit(code || 1), 9_000);
  await sync.stop();
  server.close();
  next.kill("SIGTERM");
  await pool.end();
  clearTimeout(late);
  process.exit(code);
}

next.on("exit", (code) => void stop(stopping ? 0 : (code ?? 1)));
process.on("SIGTERM", () => void stop(0));
process.on("SIGINT", () => void stop(0));

await sync.start();
server.listen(port, process.env.LATEX_BIND ?? "0.0.0.0", () => {
  if (dev) console.log(`\n  LaTeX  ${publicUrl()}\n`);
});
