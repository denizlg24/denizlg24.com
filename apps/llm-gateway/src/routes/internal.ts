import { createHash, timingSafeEqual } from "node:crypto";
import type { GatewayState } from "@repo/llm-core/contract";
import type { Hono } from "hono";
import { readObject, requireModel } from "../body";
import type { AppEnv, Context } from "../context";
import { respond } from "./inference";

export function sameToken(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function bearer(headers: Headers): string {
  return /^Bearer (.+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? "";
}

async function state(context: Context): Promise<GatewayState> {
  const rows = await context.config.models();
  return {
    startedAt: context.startedAt.toISOString(),
    version: context.options.version,
    models: rows
      .filter((model) => model.enabled)
      .map((model) => {
        const health = context.health.get(model.id);
        return {
          id: model.id,
          healthy: health?.healthy ?? false,
          checkedAt: health?.checkedAt.toISOString() ?? null,
          error: health?.error ?? null,
          build: health?.build ?? null,
          ...context.queues.load(model.id),
        };
      }),
    requests: context.pipeline.live().map((request) => ({
      ...request,
      startedAt: request.startedAt.toISOString(),
    })),
  };
}

export function internalRoutes(app: Hono<AppEnv>, context: Context): void {
  app.use("/internal/*", async (c, next) => {
    const given = bearer(c.req.raw.headers);
    if (!given || !sameToken(given, context.options.internalToken)) {
      return c.notFound();
    }
    return next();
  });

  app.get("/internal/state", async (c) => c.json(await state(context)));

  app.post("/internal/requests/:traceId/cancel", (c) =>
    context.pipeline.cancel(c.req.param("traceId"))
      ? c.body(null, 204)
      : c.notFound(),
  );

  app.post("/internal/chat", async (c) => {
    const lease = context.bodies.lease();
    try {
      const { body, bytes } = await readObject(
        c.req.raw,
        lease,
        context.bodies.readMs,
      );
      return await respond(context, {
        endpoint: "chat.completions",
        source: "playground",
        principal: { kind: "internal", name: "playground" },
        body: requireModel(body),
        bodyBytes: bytes,
        lease,
        request: c.req.raw,
        ip: c.env.ip,
        requestId: c.get("requestId"),
      });
    } catch (error) {
      lease.release();
      throw error;
    }
  });

  app.post("/internal/eval-runs/:id/wake", (c) => {
    context.evals?.wake();
    return c.body(null, 202);
  });

  app.post("/internal/config/reload", async (c) => {
    context.config.reload();
    // Loading now lets a raised concurrency release whoever is already waiting.
    await context.config.models();
    return c.body(null, 204);
  });
}
