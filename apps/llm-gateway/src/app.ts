import { randomBytes } from "node:crypto";
import { Hono, type Context as HonoContext } from "hono";
import type { AppEnv, Context } from "./context";
import { type ErrorFamily, errorResponse, GatewayError } from "./errors";
import { LimitError } from "./limits";
import { logError } from "./log";
import { bearer, internalRoutes, sameToken } from "./routes/internal";
import { publicRoutes } from "./routes/public";

const HEALTH_TIMEOUT_MS = 3000;

function family(c: HonoContext): ErrorFamily {
  return c.req.path.startsWith("/v1/messages") ? "anthropic" : "openai";
}

async function databaseAnswers(context: Context): Promise<boolean> {
  let timer: Timer | undefined;
  try {
    await Promise.race([
      context.pool.query("select 1"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timeout")),
          HEALTH_TIMEOUT_MS,
        );
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(context: Context): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { options, metrics, config, queues, health } = context;

  app.use(async (c, next) => {
    const requestId = `req_${randomBytes(12).toString("hex")}`;
    c.set("requestId", requestId);
    await next();
    c.res.headers.set("x-request-id", requestId);
  });

  app.get("/healthz", async (c) =>
    (await databaseAnswers(context))
      ? c.json({ status: "ok", version: options.version })
      : c.json({ status: "unavailable", version: options.version }, 503),
  );

  app.get("/metrics", async (c) => {
    if (!options.metricsToken) return c.notFound();
    if (!sameToken(bearer(c.req.raw.headers), options.metricsToken)) {
      return c.json({ error: { message: "Unauthorized" } }, 401);
    }
    const models = await config.models().catch(() => []);
    return c.text(
      metrics.render(
        models.map((model) => ({
          id: model.id,
          ...queues.load(model.id),
          up: health.get(model.id)?.healthy ?? false,
        })),
      ),
      200,
      { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
    );
  });

  app.get("/", (c) => c.redirect(options.consoleUrl, 302));

  publicRoutes(app, context);
  internalRoutes(app, context);

  app.notFound((c) =>
    errorResponse(new GatewayError(404, "not_found", "Not found"), family(c)),
  );

  app.onError((error, c) => {
    if (error instanceof GatewayError) {
      return errorResponse(
        error,
        family(c),
        new Headers(error instanceof LimitError ? error.headers : undefined),
      );
    }
    logError(c.req.path, error);
    return errorResponse(
      new GatewayError(500, "internal_error", "Internal error"),
      family(c),
    );
  });

  return app;
}
