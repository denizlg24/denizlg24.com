import type { Database } from "@repo/cloud-core";
import {
  authOauthClient,
  authOauthClientResource,
  authOauthResource,
} from "@repo/cloud-core/db/schema";
import { eq } from "drizzle-orm";
import { Hono } from "hono";

/**
 * What the sign-in screens call the app a visitor is on the way to. The
 * plugin's `/oauth2/public-client` wants a session, so a signed-out visitor
 * only ever saw the client id, and anyone but the owner saw a resource as its
 * identifier (`https://family.invalid/stream`). Consent shows all of it anyway.
 */
export function publicClientRoutes(options: { db: Database }) {
  const app = new Hono();
  app.get("/:clientId", async (c) => {
    const client = await options.db.query.authOauthClient.findFirst({
      columns: {
        clientId: true,
        name: true,
        uri: true,
        icon: true,
        disabled: true,
      },
      where: eq(authOauthClient.clientId, c.req.param("clientId")),
    });
    if (!client || client.disabled)
      return c.json(
        { error: { code: "NOT_FOUND", message: "Unknown client." } },
        404,
      );
    const resources = await options.db
      .select({
        identifier: authOauthResource.identifier,
        name: authOauthResource.name,
      })
      .from(authOauthClientResource)
      .innerJoin(
        authOauthResource,
        eq(authOauthResource.identifier, authOauthClientResource.resourceId),
      )
      .where(eq(authOauthClientResource.clientId, client.clientId));
    c.header("Cache-Control", "public, max-age=300");
    return c.json({
      client_id: client.clientId,
      client_name: client.name ?? undefined,
      client_uri: client.uri ?? undefined,
      logo_uri: client.icon ?? undefined,
      resources,
    });
  });
  return app;
}
