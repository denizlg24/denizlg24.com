import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  createAccessToken,
  listAccessTokens,
  revokeAccessToken,
} from "@repo/cloud-core/platform";
import {
  accessTokenParamsSchema,
  createAccessTokenRequestSchema,
} from "@repo/schemas/platform";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import { isTokenSessionId } from "../auth/access-token-bearer";
import { jsonBody, resourcePathParams } from "./http";

export interface AccessTokenRouteOptions {
  db: Database;
}

/**
 * Minting credentials takes a person's session. A token, whether a personal
 * one or an OAuth grant, is refused here so a leaked one cannot mint, list or
 * revoke others.
 */
export function accessTokenRoutes(options: AccessTokenRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  const humanOnly = createMiddleware<{ Variables: AuthVariables }>(
    async (context, next) =>
      isTokenSessionId(context.get("sessionId"))
        ? context.json(
            {
              error: {
                code: "SESSION_REQUIRED",
                message: "A human session is required",
              },
            },
            403,
          )
        : next(),
  );
  app.use("/accessTokens", humanOnly);
  app.use("/accessTokens/*", humanOnly);

  app.get("/accessTokens", async (context) =>
    context.json({ value: await listAccessTokens(db, context.get("user").id) }),
  );

  app.post("/accessTokens", async (context) => {
    const body = createAccessTokenRequestSchema.parse(await jsonBody(context));
    context.header("Cache-Control", "no-store");
    return context.json(
      await createAccessToken(db, context.get("user").id, body),
      201,
    );
  });

  app.delete("/accessTokens/:id", async (context) => {
    const { id } = resourcePathParams(
      accessTokenParamsSchema,
      context.req.param(),
    );
    await revokeAccessToken(db, context.get("user").id, id);
    return context.body(null, 204);
  });

  return app;
}
