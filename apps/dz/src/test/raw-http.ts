import { connect } from "node:net";

export interface RawRequest {
  method?: string;
  /** Written to the request line verbatim: nothing is normalised. */
  target: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Sends the body chunked instead of with a Content-Length. */
  chunked?: boolean;
}

export interface RawResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  text: string;
}

const HEAD_END = Buffer.from("\r\n\r\n");
const CRLF = Buffer.from("\r\n");

function dechunk(input: Buffer): Buffer | null {
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const lineEnd = input.indexOf(CRLF, at);
    if (lineEnd < 0) return null;
    const size = Number.parseInt(input.toString("latin1", at, lineEnd), 16);
    const start = lineEnd + 2;
    if (size === 0) return Buffer.concat(parts);
    if (input.length < start + size + 2) return null;
    parts.push(input.subarray(start, start + size));
    at = start + size + 2;
  }
}

/** The response in `input`, or null while it is still incomplete. */
function parse(input: Buffer, closed: boolean): RawResponse | null {
  const headEnd = input.indexOf(HEAD_END);
  if (headEnd < 0) return null;
  const [statusLine = "", ...lines] = input
    .toString("latin1", 0, headEnd)
    .split("\r\n");
  const status = Number(statusLine.split(" ")[1]);
  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  const rest = input.subarray(headEnd + 4);
  const done = (body: Buffer): RawResponse => ({
    status,
    headers,
    body,
    text: body.toString("utf8"),
  });
  if (status === 204 || status === 304) return done(Buffer.alloc(0));
  if (headers.get("transfer-encoding")?.toLowerCase() === "chunked") {
    const body = dechunk(rest);
    return body === null ? null : done(body);
  }
  const length = headers.get("content-length");
  if (length !== null) {
    return rest.length >= Number(length)
      ? done(rest.subarray(0, Number(length)))
      : null;
  }
  return closed ? done(rest) : null;
}

/**
 * One HTTP/1.1 exchange over a plain socket. `fetch` and `node:http` rewrite
 * dot segments, backslashes and unusual methods before sending, which is
 * exactly what the proxy tests need to get through untouched.
 */
export async function rawRequest(
  port: number,
  request: RawRequest,
): Promise<RawResponse> {
  const body = request.body === undefined ? null : Buffer.from(request.body);
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`,
    Connection: "close",
    ...request.headers,
  };
  if (body !== null) {
    if (request.chunked) headers["Transfer-Encoding"] = "chunked";
    else headers["Content-Length"] = String(body.length);
  }
  const head = [
    `${request.method ?? "GET"} ${request.target} HTTP/1.1`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    "",
  ].join("\r\n");

  return await new Promise<RawResponse>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(port, "127.0.0.1");
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no response to ${request.method} ${request.target}`));
    }, 5_000);
    const settle = (closed: boolean): boolean => {
      const response = parse(Buffer.concat(chunks), closed);
      if (response === null) return false;
      clearTimeout(timer);
      socket.destroy();
      resolve(response);
      return true;
    };
    socket.on("connect", () => {
      socket.write(head);
      if (body === null) return;
      if (!request.chunked) {
        socket.write(body);
        return;
      }
      const size = 1024 * 1024;
      for (let at = 0; at < body.length; at += size) {
        const chunk = body.subarray(at, at + size);
        socket.write(`${chunk.length.toString(16)}\r\n`);
        socket.write(chunk);
        socket.write("\r\n");
      }
      socket.write("0\r\n\r\n");
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      settle(false);
    });
    socket.on("error", (error) => {
      if (settle(true)) return;
      clearTimeout(timer);
      reject(error);
    });
    socket.on("close", () => {
      if (settle(true)) return;
      clearTimeout(timer);
      reject(new Error("the connection closed without a response"));
    });
  });
}

/** Whether anything accepts TCP connections on `host:port`. */
export async function accepts(host: string, port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.on("connect", () => finish(true));
    socket.on("error", () => finish(false));
  });
}
