import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { vivadoErrorSchema } from "@repo/schemas/cloud";
import { relayToService, serviceTarget } from "./service-relay";

const TOKEN = "service-token-0123456789";
const NAME = "Vivado";

interface Seen {
  method: string;
  /** Path and query exactly as they arrived. */
  path: string;
  headers: Headers;
  body: Uint8Array;
}

type Handler = (request: Request) => Response | Promise<Response>;

const servers: { stop: (force: boolean) => unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function serve(handler: Handler): string {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: handler,
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

/** Records each request whole, then answers. */
function recording(answer: Handler = () => Response.json({ ok: true })) {
  const seen: Seen[] = [];
  const url = serve(async (request) => {
    const body = await request.bytes();
    const at = new URL(request.url);
    seen.push({
      method: request.method,
      path: at.pathname + at.search,
      headers: request.headers,
      body,
    });
    return await answer(request);
  });
  const only = (): Seen => {
    const [first] = seen;
    if (!first || seen.length !== 1)
      throw new Error(`expected one upstream request, got ${seen.length}`);
    return first;
  };
  return { url, seen, only };
}

function relay(
  request: Request,
  url: string,
  path = "/jobs",
): Promise<Response> {
  return relayToService(request, {
    target: { url, token: TOKEN },
    path,
    name: NAME,
  });
}

const caller = (query = "", init?: RequestInit) =>
  new Request(`https://admin.example/api/relay/jobs${query}`, init);

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    promise,
    Bun.sleep(3_000).then(() => {
      throw new Error(`timed out waiting for ${what}`);
    }),
  ]);
}

async function errorCode(response: Response): Promise<string> {
  const { error } = vivadoErrorSchema.parse(await response.json());
  expect(error.message).not.toBe("");
  return error.code;
}

const encode = (text: string) => new TextEncoder().encode(text);

describe("serviceTarget", () => {
  test("both halves give a target", () => {
    expect(serviceTarget("http://host:4090", "secret")).toEqual({
      url: "http://host:4090",
      token: "secret",
    });
  });

  test("surrounding white space is not part of either half", () => {
    expect(serviceTarget("  http://host:4090\n", "\tsecret ")).toEqual({
      url: "http://host:4090",
      token: "secret",
    });
  });

  test.each([
    ["no url", undefined, "secret"],
    ["an empty url", "", "secret"],
    ["a blank url", "  ", "secret"],
    ["no token", "http://host", undefined],
    ["an empty token", "http://host", ""],
    ["a blank token", "http://host", " \n"],
    ["neither", undefined, undefined],
  ])("%s gives none", (_name, url, token) => {
    expect(serviceTarget(url, token)).toBeNull();
  });
});

describe("the request that reaches the service", () => {
  test("without a target the answer is 503 NOT_CONFIGURED", async () => {
    const response = await relayToService(caller(), {
      target: null,
      path: "/jobs",
      name: NAME,
    });
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("NOT_CONFIGURED");
  });

  test.each(["GET", "POST", "PUT", "PATCH", "DELETE"])(
    "%s keeps its method",
    async (method) => {
      const upstream = recording();
      await relay(caller("", { method }), upstream.url);
      expect(upstream.only().method).toBe(method);
    },
  );

  test.each([
    ["", "/jobs", "/jobs"],
    ["/", "/jobs", "/jobs"],
    ["/v1", "/jobs", "/v1/jobs"],
    ["/v1/", "/jobs", "/v1/jobs"],
    ["/v1/inner/", "/jobs/7/log", "/v1/inner/jobs/7/log"],
    ["", "jobs", "/jobs"],
    ["/v1", "jobs", "/v1/jobs"],
    ["/v1/", "jobs", "/v1/jobs"],
  ])(
    "a target ending in %p with path %p asks for %p",
    async (base, path, expected) => {
      const upstream = recording();
      await relay(caller(), upstream.url + base, path);
      expect(upstream.only().path).toBe(expected);
    },
  );

  test("the query string goes along as it was written", async () => {
    const upstream = recording();
    const query = "?limit=5&q=a%20b%26c&tag=x&tag=y&empty=";
    await relay(caller(query), upstream.url);
    expect(upstream.only().path).toBe(`/jobs${query}`);
  });

  test("percent-encoded segments stay encoded", async () => {
    const upstream = recording();
    const path = "/files/a%2Fb/c%20d/%E2%82%AC/100%25/e%3Ff%23g";
    await relay(caller(), upstream.url, path);
    expect(upstream.only().path).toBe(path);
  });

  test("the service gets its own token, not the caller's credentials", async () => {
    const upstream = recording();
    await relay(
      caller("", {
        headers: {
          authorization: "Bearer callers-token",
          cookie: "session=callers-session",
        },
      }),
      upstream.url,
    );
    const { headers } = upstream.only();
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("cookie")).toBeNull();
    const all = JSON.stringify([...headers]);
    expect(all).not.toContain("callers-token");
    expect(all).not.toContain("callers-session");
  });

  test("accept, content-type and range go along", async () => {
    const upstream = recording();
    await relay(
      caller("", {
        method: "POST",
        headers: {
          accept: "text/csv",
          "content-type": "application/x-verilog",
          range: "bytes=10-19",
        },
        body: "module top; endmodule",
      }),
      upstream.url,
    );
    const { headers } = upstream.only();
    expect(headers.get("accept")).toBe("text/csv");
    expect(headers.get("content-type")).toBe("application/x-verilog");
    expect(headers.get("range")).toBe("bytes=10-19");
  });

  test("a binary body arrives byte for byte", async () => {
    const upstream = recording();
    const bytes = new Uint8Array(200_000).map((_, i) => (i * 31) % 256);
    await relay(caller("", { method: "PUT", body: bytes }), upstream.url);
    expect(Buffer.from(upstream.only().body).equals(Buffer.from(bytes))).toBe(
      true,
    );
  });

  test("a body is streamed: its start arrives before its end is written", async () => {
    const started = Promise.withResolvers<string>();
    const url = serve(async (request) => {
      let text = "";
      const decoder = new TextDecoder();
      const reader = request.body?.getReader();
      for (;;) {
        const chunk = await reader?.read();
        if (!chunk || chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
        started.resolve(text);
      }
      return new Response(text);
    });
    let finish = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode("first,"));
        finish = () => {
          controller.enqueue(encode("last"));
          controller.close();
        };
      },
    });
    const answer = relay(caller("", { method: "POST", body }), url);
    expect(await within(started.promise, "the start of the body")).toBe(
      "first,",
    );
    finish();
    expect(await (await within(answer, "the answer")).text()).toBe(
      "first,last",
    );
  });
});

describe("the answer that reaches the caller", () => {
  test.each([200, 201, 202, 400, 403, 404, 409, 422, 500, 503])(
    "%d passes through with its body",
    async (status) => {
      const body = { error: { code: "ANY", message: `status ${status}` } };
      const upstream = recording(() => Response.json(body, { status }));
      const response = await relay(caller(), upstream.url);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(body);
    },
  );

  test("204 passes through without a body", async () => {
    const upstream = recording(() => new Response(null, { status: 204 }));
    const response = await relay(
      caller("", { method: "DELETE" }),
      upstream.url,
    );
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  test("206 keeps the headers of a partial download", async () => {
    const upstream = recording(
      () =>
        new Response("56789", {
          status: 206,
          headers: {
            "accept-ranges": "bytes",
            "content-disposition": 'attachment; filename="top.bit"',
            "content-range": "bytes 5-9/10",
            "content-type": "application/octet-stream",
          },
        }),
    );
    const response = await relay(
      caller("", { headers: { range: "bytes=5-9" } }),
      upstream.url,
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="top.bit"',
    );
    expect(response.headers.get("content-range")).toBe("bytes 5-9/10");
    expect(response.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(await response.text()).toBe("56789");
  });

  test("the service cannot set cookies on the caller", async () => {
    const upstream = recording(
      () => new Response("ok", { headers: { "set-cookie": "a=b; Path=/" } }),
    );
    const response = await relay(caller(), upstream.url);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("a refused service token is 502, not the caller signed out", async () => {
    const upstream = recording(() =>
      Response.json(
        { error: { code: "UNAUTHORIZED", message: "no" } },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      ),
    );
    const response = await relay(caller(), upstream.url);
    expect(response.status).toBe(502);
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  test("a service that is not there is 502 UNREACHABLE", async () => {
    const gone = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(),
    });
    const url = `http://127.0.0.1:${gone.port}`;
    await gone.stop(true);
    const response = await relay(caller(), url);
    expect(response.status).toBe(502);
    expect(await errorCode(response)).toBe("UNREACHABLE");
  });

  test("a body is streamed: its start arrives before the service ends it", async () => {
    let finish = () => {};
    const url = serve(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encode("first,"));
              finish = () => {
                controller.enqueue(encode("last"));
                controller.close();
              };
            },
          }),
        ),
    );
    const response = await within(relay(caller(), url), "the headers");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("no body");
    const first = await within(reader.read(), "the start of the body");
    expect(new TextDecoder().decode(first.value)).toBe("first,");
    finish();
    const second = await within(reader.read(), "the end of the body");
    expect(new TextDecoder().decode(second.value)).toBe("last");
  });
});

describe("a caller that goes away", () => {
  test("takes a pending request with it", async () => {
    const arrived = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const url = serve((request) => {
      request.signal.addEventListener("abort", () => aborted.resolve());
      arrived.resolve();
      return new Promise<Response>(() => {});
    });
    const controller = new AbortController();
    const settled = relay(caller("", { signal: controller.signal }), url).then(
      () => "settled",
      () => "settled",
    );
    await within(arrived.promise, "the request to arrive");
    controller.abort();
    await within(aborted.promise, "the upstream request to be aborted");
    expect(await within(settled, "the relay to settle")).toBe("settled");
  });

  test("takes an answer half read with it", async () => {
    const aborted = Promise.withResolvers<void>();
    const url = serve((request) => {
      request.signal.addEventListener("abort", () => aborted.resolve());
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encode("first"));
          },
        }),
      );
    });
    const controller = new AbortController();
    const response = await relay(
      caller("", { signal: controller.signal }),
      url,
    );
    const reader = response.body?.getReader();
    if (!reader) throw new Error("no body");
    await within(reader.read(), "the start of the body");
    controller.abort();
    reader.read().catch(() => {});
    await within(aborted.promise, "the upstream request to be aborted");
  });
});

describe("behind a real server", () => {
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/agent/gzip")
        return new Response(Bun.gzipSync(encode('{"parts":["xc7a100t"]}')), {
          headers: {
            "content-encoding": "gzip",
            "content-type": "application/json",
          },
        });
      if (pathname === "/agent/none")
        return new Response(null, { status: 204 });
      return new Response("0123456789".slice(2, 5), {
        status: 206,
        headers: { "content-range": "bytes 2-4/10" },
      });
    },
  });
  const front = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      relayToService(request, {
        target: {
          url: `http://127.0.0.1:${upstream.port}/agent/`,
          token: TOKEN,
        },
        path: new URL(request.url).pathname,
        name: NAME,
      }),
  });
  afterAll(() => {
    front.stop(true);
    upstream.stop(true);
  });
  const get = (path: string) => fetch(`http://127.0.0.1:${front.port}${path}`);

  test("a compressed answer is still readable", async () => {
    const response = await get("/gzip");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ parts: ["xc7a100t"] });
  });

  test("204 and 206 survive the second hop", async () => {
    expect((await get("/none")).status).toBe(204);
    const partial = await get("/part");
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(await partial.text()).toBe("234");
  });
});
