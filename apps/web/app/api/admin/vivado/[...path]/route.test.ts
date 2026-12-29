import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { vivadoErrorSchema } from "@repo/schemas/cloud";
import { NextRequest } from "next/server";

let isAdmin = true;

// The real `requireAdmin` never returns a refusal: it throws Next's
// `forbidden()`, which Next answers with 403.
mock.module("@/lib/require-admin", () => ({
  getAdminSession: async () =>
    isAdmin
      ? {
          user: { email: "admin@example.com", role: "admin" },
          via: "session",
        }
      : null,
  requireAdmin: async () => {
    if (!isAdmin) throw new Error("FORBIDDEN");
    return null;
  },
}));

const TOKEN = "vivado-agent-token-0123456789abcdef";

interface Seen {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

const seen: Seen[] = [];
const agent = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    seen.push({
      method: request.method,
      path: pathname + search,
      headers: request.headers,
      body: await request.text(),
    });
    if (pathname === "/jobs/refused")
      return new Response(null, { status: 401 });
    if (pathname === "/jobs/gone") return new Response(null, { status: 204 });
    return Response.json({ from: "agent" });
  },
});

const original = {
  url: process.env.VIVADO_URL,
  token: process.env.VIVADO_TOKEN,
};

function configure(url: string | undefined, token: string | undefined) {
  if (url === undefined) delete process.env.VIVADO_URL;
  else process.env.VIVADO_URL = url;
  if (token === undefined) delete process.env.VIVADO_TOKEN;
  else process.env.VIVADO_TOKEN = token;
}

const agentUrl = `http://127.0.0.1:${agent.port}`;
configure(agentUrl, TOKEN);

const route = await import("./route");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function send(
  method: (typeof METHODS)[number],
  path: string,
  init: { body?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return route[method](
    new NextRequest(`http://localhost/api/admin/vivado${path}`, {
      method,
      ...init,
    }),
  );
}

beforeEach(() => {
  seen.length = 0;
  isAdmin = true;
  configure(agentUrl, TOKEN);
});

afterAll(() => {
  configure(original.url, original.token);
  agent.stop(true);
});

describe("/api/admin/vivado/*", () => {
  test.each(METHODS)(
    "%s refuses a caller who is not the admin",
    async (method) => {
      isAdmin = false;
      await expect(send(method, "/jobs")).rejects.toThrow("FORBIDDEN");
      expect(seen).toEqual([]);
    },
  );

  test("a refusal comes before the missing configuration", async () => {
    configure(undefined, undefined);
    isAdmin = false;
    await expect(send("GET", "/overview")).rejects.toThrow("FORBIDDEN");
  });

  test.each(METHODS)("%s reaches the agent with the query", async (method) => {
    const response = await send(method, "/jobs/abc/log?after=10&q=a%20b");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: "agent" });
    expect(seen.map((call) => [call.method, call.path])).toEqual([
      [method, "/jobs/abc/log?after=10&q=a%20b"],
    ]);
  });

  test("an encoded segment stays one segment", async () => {
    await send("GET", "/projects/a%2Fb/files");
    expect(seen[0]?.path).toBe("/projects/a%2Fb/files");
  });

  test("the body goes along", async () => {
    await send("PATCH", "/projects/blinky", {
      headers: { "content-type": "application/json" },
      body: '{"design":{"top":"blinky"}}',
    });
    expect(seen[0]?.body).toBe('{"design":{"top":"blinky"}}');
    expect(seen[0]?.headers.get("content-type")).toContain("application/json");
  });

  test("the agent gets VIVADO_TOKEN, not the admin's credentials", async () => {
    await send("GET", "/overview", {
      headers: { authorization: "Bearer admin-key", cookie: "session=admin" },
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get("cookie")).toBeNull();
  });

  test("204 passes through", async () => {
    expect((await send("DELETE", "/jobs/gone")).status).toBe(204);
  });

  test("a stale VIVADO_TOKEN does not look like being signed out", async () => {
    expect((await send("GET", "/jobs/refused")).status).toBe(502);
  });

  test.each([
    ["both", undefined, undefined],
    ["the url", undefined, TOKEN],
    ["the token", agentUrl, undefined],
  ])("without %s it is 503", async (_name, url, token) => {
    configure(url, token);
    const response = await send("GET", "/overview");
    expect(response.status).toBe(503);
    expect(vivadoErrorSchema.parse(await response.json()).error.code).toBe(
      "NOT_CONFIGURED",
    );
    expect(seen).toEqual([]);
  });
});
