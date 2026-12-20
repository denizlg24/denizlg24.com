import { parseResourceId } from "@repo/schemas/platform";
import type { Server } from "bun";
import { Hono } from "hono";

import pkg from "../package.json";
import { isCloudAuthTrustedOrigin } from "./auth/better-auth";
import { metricsHandler } from "./ops/prometheus-metrics";
import { createRuntimeApp } from "./runtime";
import {
  type TerminalProxySocketData,
  terminalProxyWebsocket,
} from "./terminal/proxy";
import { TerminalUpgradeRateLimiter } from "./terminal/upgrade-rate-limit";

const app = new Hono();
const honoFetch = app.fetch.bind(app);
let runtimeApp: ReturnType<typeof createRuntimeApp> | undefined;
let shuttingDown = false;
const terminalUpgradeRateLimiter = new TerminalUpgradeRateLimiter();
const consoleUpgradeRateLimiter = new TerminalUpgradeRateLimiter();
const CONSOLE_SOCKET_PATH =
  /^\/platform\/v1(\/resourceGroups\/[^/]+\/providers\/Deniz\.Web\/sites\/[^/]+)\/console$/;

function ensureRuntime(): ReturnType<typeof createRuntimeApp> {
  if (!runtimeApp) {
    const pending = createRuntimeApp();
    runtimeApp = pending;
    pending.catch(() => {
      if (runtimeApp === pending) runtimeApp = undefined;
    });
  }
  return runtimeApp;
}

app.get("/", (c) => {
  return c.text("Deniz Cloud API");
});

// /healthz sits outside /api/* and misses the runtime CORS middleware; the
// cloud admin's environment panel reads it cross-origin.
app.get("/healthz", (c) => {
  const origin = c.req.header("Origin");
  if (origin && isCloudAuthTrustedOrigin(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    // The admin app reads this with `credentials: "include"` like every other
    // call. Without this header the browser discards the response and the
    // fetch rejects exactly as it would for a dead host, which pins the
    // "cloud unreachable" banner on while the API is plainly answering.
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  }
  return c.json({
    status: "ok",
    version: process.env.APP_VERSION ?? pkg.version,
  });
});

// Outside /api/* and the runtime: answers before the lazy runtime exists.
app.get("/metrics", (c) =>
  metricsHandler(process.env.API_METRICS_TOKEN || undefined)(c.req.raw),
);

app.all("*", async (context) => {
  if (!runtimeApp) {
    const pending = createRuntimeApp();
    runtimeApp = pending;
    // Drop a rejected init from the cache so the next request can retry
    // instead of replaying the same cold-start failure forever.
    pending.catch(() => {
      if (runtimeApp === pending) {
        runtimeApp = undefined;
      }
    });
  }
  return (await runtimeApp).fetch(context.req.raw);
});

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    const pending = runtimeApp;
    if (pending) {
      const runtime = await pending.catch(() => null);
      await runtime?.closeRuntime();
    }
    process.exit(0);
  } catch (error) {
    console.error("API shutdown failed", error);
    process.exit(1);
  }
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

// Bun's default 10-second idle timeout aborts slow or paused large downloads;
// 240s keeps stalled sockets bounded (Bun caps the option at 255). Paused
// clients past that resume via HTTP Range. Object.assign preserves Hono's
// request helper for tests while exposing the Bun.serve option on the
// default export.
async function serverFetch(
  request: Request,
  server?: Server<TerminalProxySocketData>,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (url.pathname === "/api/ops/terminal/ws") {
    if (!server || typeof server.upgrade !== "function") {
      return Response.json(
        {
          error: {
            code: "WEBSOCKET_UPGRADE_REQUIRED",
            message: "A WebSocket upgrade is required",
          },
        },
        { status: 426 },
      );
    }
    const rateLimit = terminalUpgradeRateLimiter.consume(request);
    if (!rateLimit.allowed) {
      return Response.json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests, try again later",
          },
        },
        {
          status: 429,
          headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
        },
      );
    }
    if (!runtimeApp) {
      const pending = createRuntimeApp();
      runtimeApp = pending;
      pending.catch(() => {
        if (runtimeApp === pending) runtimeApp = undefined;
      });
    }
    return (await runtimeApp).terminalProxy.upgrade(request, server);
  }
  const consoleMatch = CONSOLE_SOCKET_PATH.exec(url.pathname);
  if (
    consoleMatch &&
    request.headers.get("upgrade")?.toLowerCase() === "websocket"
  ) {
    const siteId = parseResourceId(consoleMatch[1] ?? "");
    if (!server || typeof server.upgrade !== "function" || !siteId) {
      return Response.json(
        { error: { code: "NOT_FOUND", message: "No such console" } },
        { status: 404 },
      );
    }
    const rateLimit = consoleUpgradeRateLimiter.consume(request);
    if (!rateLimit.allowed) {
      return Response.json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests, try again later",
          },
        },
        {
          status: 429,
          headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
        },
      );
    }
    const { consoleService } = await ensureRuntime();
    if (!consoleService) {
      return Response.json(
        {
          error: {
            code: "DEPLOY_AGENT_NOT_CONFIGURED",
            message: "This host has no deploy agent",
          },
        },
        { status: 503 },
      );
    }
    return consoleService.upgrade(request, server, siteId);
  }
  return honoFetch(request);
}

const hostname = process.env.API_HOSTNAME;

export default Object.assign(app, {
  fetch: serverFetch,
  ...(hostname ? { hostname } : {}),
  // 0 disables Bun.serve's idle timeout. Any finite value aborts long
  // downloads whenever the client stalls — a paused transfer or a slow link on
  // a multi-GB file trips it, the connection dies mid-stream and the request
  // surfaces as a failed download. This regressed once before; see
  // deniz-cloud d60d38d "stop large downloads aborting mid-stream".
  idleTimeout: 0 as const,
  websocket: terminalProxyWebsocket,
});
export { createCloudApiApp } from "./app";
