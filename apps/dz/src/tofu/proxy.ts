import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  OPERATION_LOCATION_HEADER,
  PLATFORM_API_PREFIX,
} from "@repo/schemas/platform";
import type { TokenSource } from "../auth/token-source";
import { CliError, messageOf } from "../errors";

export const PROXY_USERNAME = "dz";
const OPERATION_HEADER = OPERATION_LOCATION_HEADER.toLowerCase();
const ABSOLUTE_URL = /^([a-z][a-z0-9+.-]*:|[\\/]{2})/i;
// The API's state limit (64 MiB) with room to spare, so it does the refusing.
const MAX_BODY_BYTES = 65 * 1024 * 1024;

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const NOT_FORWARDED = new Set([
  ...HOP_BY_HOP,
  "authorization",
  "content-length",
  "expect",
  "host",
]);

export interface Proxy {
  url: string;
  secret: string;
  close(): Promise<void>;
}

interface Rewrite {
  location(value: string): string;
  /** Null drops the header. */
  operation(value: string): string | null;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function secretCheck(secret: string): (header: string | undefined) => boolean {
  const accepted = [
    digest(`Bearer ${secret}`),
    digest(
      `Basic ${Buffer.from(`${PROXY_USERNAME}:${secret}`).toString("base64")}`,
    ),
  ];
  return (header) => {
    const given = digest(header ?? "");
    return accepted
      .map((expected) => timingSafeEqual(given, expected))
      .includes(true);
  };
}

/** The upstream URL for a request target, or a refusal. */
function upstreamUrl(api: URL, base: string, target: string): URL {
  const refuse = () =>
    new Refusal(403, "PROXY_REFUSED", `Only ${PLATFORM_API_PREFIX}/ paths`);
  const path = target.split("?", 1)[0] ?? "";
  if (!path.startsWith(`${PLATFORM_API_PREFIX}/`)) throw refuse();
  if (/[\\#]|%2f|%5c/i.test(path)) throw refuse();
  const dotSegment = path
    .split("/")
    .some((segment) => /^(\.|%2e){1,2}$/i.test(segment));
  if (dotSegment) throw refuse();
  const url = new URL(`${api.origin}${base}${target}`);
  if (url.origin !== api.origin || url.pathname !== `${base}${path}`) {
    throw refuse();
  }
  return url;
}

// Never destroys the request: the client is still writing and has to be able
// to read the refusal, so whatever is left is drained and dropped.
function readBody(request: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () =>
    new Refusal(413, "BODY_TOO_LARGE", "Request body is too large");
  if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
    request.resume();
    return Promise.reject(tooLarge());
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      if (size > MAX_BODY_BYTES) return;
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
        return;
      }
      chunks.length = 0;
      reject(tooLarge());
    });
    request.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    request.on("error", reject);
  });
}

function forwardedHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || NOT_FORWARDED.has(name)) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(name, item);
    }
  }
  return headers;
}

async function send(
  request: IncomingMessage,
  url: URL,
  body: Uint8Array<ArrayBuffer>,
  source: TokenSource,
): Promise<Response> {
  const headers = forwardedHeaders(request);
  const method = request.method ?? "GET";
  const attempt = async (token: string) => {
    headers.set("authorization", `Bearer ${token}`);
    try {
      return await fetch(url, {
        method,
        headers,
        body: body.length > 0 ? body : undefined,
        redirect: "manual",
        decompress: false,
        verbose: false,
      });
    } catch (error) {
      throw new Refusal(502, "NETWORK_ERROR", messageOf(error));
    }
  };
  const token = await source.token({});
  const response = await attempt(token);
  if (response.status !== 401) return response;
  const renewed = await source.token({ rejected: token });
  if (renewed === token) return response;
  await response.body?.cancel();
  return attempt(renewed);
}

async function* chunksOf(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

async function relay(
  upstream: Response,
  response: ServerResponse,
  rewrite: Rewrite,
): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of upstream.headers) {
    if (!HOP_BY_HOP.has(name)) headers[name] = value;
  }
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  const location = upstream.headers.get("location");
  if (location !== null) headers.location = rewrite.location(location);
  const operation = upstream.headers.get(OPERATION_HEADER);
  if (operation !== null) {
    const rewritten = rewrite.operation(operation);
    if (rewritten === null) delete headers[OPERATION_HEADER];
    else headers[OPERATION_HEADER] = rewritten;
  }
  response.writeHead(upstream.status, headers);
  if (!upstream.body) {
    response.end();
    return;
  }
  await pipeline(Readable.from(chunksOf(upstream.body)), response);
}

function fail(response: ServerResponse, error: unknown): void {
  const status =
    error instanceof Refusal
      ? error.status
      : error instanceof CliError && error.code === "NOT_SIGNED_IN"
        ? 401
        : 502;
  const code =
    error instanceof Refusal || error instanceof CliError
      ? error.code
      : "PROXY_ERROR";
  const message = messageOf(error);
  // tofu rarely shows a response body, so say it where the user will see it.
  console.error(`dz: ${code}: ${message}`);
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { code, message } }));
}

/**
 * A loopback-only door to the platform API for one child process: it takes a
 * per-run secret and swaps it for a fresh access token on the way out.
 */
export async function startProxy(options: {
  apiUrl: string;
  source: TokenSource;
}): Promise<Proxy> {
  const api = new URL(options.apiUrl);
  const base = api.pathname.replace(/\/+$/, "");
  const secret = randomBytes(32).toString("base64url");
  const authorized = secretCheck(secret);
  let url = "";

  /** The proxy's address for a URL inside the platform API, else null. */
  const throughProxy = (value: string): string | null => {
    const from = `${api.origin}${base}/`;
    if (!URL.canParse(value, from)) return null;
    const target = new URL(value, from);
    if (
      target.origin !== api.origin ||
      !target.pathname.startsWith(`${base}${PLATFORM_API_PREFIX}/`)
    ) {
      return null;
    }
    return `${url}${target.pathname.slice(base.length)}${target.search}`;
  };
  const rewrite: Rewrite = {
    location(value) {
      const rewritten = throughProxy(value);
      if (rewritten !== null) return rewritten;
      throw new Refusal(
        502,
        "REDIRECT_REFUSED",
        "The API redirected outside itself",
      );
    },
    // A path already resolves against the proxy. An absolute URL would be
    // followed past it, so one that cannot be rewritten is dropped and the
    // provider falls back to the operation id in the body.
    operation: (value) =>
      ABSOLUTE_URL.test(value) ? throughProxy(value) : value,
  };

  const server = createServer((request, response) => {
    const handle = async () => {
      if (!authorized(request.headers.authorization)) {
        response.writeHead(401, { connection: "close" });
        response.end();
        return;
      }
      const target = upstreamUrl(api, base, request.url ?? "");
      const body = await readBody(request);
      const upstream = await send(request, target, body, options.source);
      await relay(upstream, response, rewrite);
    };
    handle()
      .catch((error: unknown) => {
        // A client that hung up has nobody to tell.
        if (request.socket?.destroyed ?? true) return;
        fail(response, error);
      })
      // Anything uncaught here would have Bun print this file's source.
      .catch(() => response.destroy());
  });
  server.on("connect", (_request, socket) => {
    socket.end("HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new CliError("PROXY_FAILED", "Could not bind the loopback proxy");
  }
  url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    secret,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
