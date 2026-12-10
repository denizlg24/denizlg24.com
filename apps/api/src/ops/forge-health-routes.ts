import type { ForgeHealthSiteList } from "@repo/schemas/cloud";
import { Hono } from "hono";
import { acceptsStatusToken } from "./status-monitoring";
import type { DeepSyntheticService } from "./synthetic";

export interface ForgeHealthRoutesOptions {
  /** `FORGE_HEALTH_API_TOKEN`; unset or short, every route is a 404. */
  token: string | undefined;
  synthetic: Pick<DeepSyntheticService, "check"> | null;
  listSites: () => Promise<ForgeHealthSiteList["sites"]>;
}

function bearer(header: string | undefined): string {
  return /^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "";
}

/**
 * What the forge-health sentinel reads from the control plane. Mounted under
 * `/healthz/status/forge-health`, next to the collector route, so it needs no
 * change to the app's route table. The sentinel owns timeout and schedule;
 * this only runs the transaction when asked.
 */
export function forgeHealthRoutes(options: ForgeHealthRoutesOptions): Hono {
  const app = new Hono();

  app.use("*", async (context, next) => {
    if (
      !acceptsStatusToken(
        options.token,
        bearer(context.req.header("authorization")),
      )
    ) {
      return context.notFound();
    }
    context.header("Cache-Control", "private, no-store");
    await next();
  });

  app.get("/deep", async (context) => {
    if (!options.synthetic) {
      return context.json({ error: "deep transaction is not configured" }, 503);
    }
    const result = await options.synthetic.check();
    return context.json(result, result.status === "down" ? 503 : 200);
  });

  app.get("/sites", async (context) =>
    context.json({ sites: await options.listSites() }),
  );

  return app;
}
