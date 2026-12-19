import {
  type AuthVariables,
  ConflictError,
  type Database,
} from "@repo/cloud-core";
import { loadSiteTarget, type SiteOperations } from "@repo/cloud-core/platform";
import {
  deploySiteRequestSchema,
  resourceParamsSchema,
} from "@repo/schemas/platform";
import { Hono } from "hono";

import { guarded } from "./github-routes";
import { jsonBody, parsedIdOrThrow } from "./http";

export interface SiteRouteOptions {
  db: Database;
  /** Null on a host with no deploy agent; deploy-now then answers 503. */
  sites: Pick<SiteOperations, "deploy"> | null;
}

const SITE = "/resourceGroups/:group/providers/Deniz.Web/sites/:name";

/** Actions on a registered site that are verbs, not resource writes. */
export function siteRoutes(options: SiteRouteOptions) {
  const { db, sites } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.post(
    `${SITE}/deploy`,
    guarded(async (context) => {
      if (!sites) {
        return context.json(
          {
            error: {
              code: "DEPLOY_AGENT_NOT_CONFIGURED",
              message: "This host has no deploy agent",
            },
          },
          503,
        );
      }
      const { group, name } = resourceParamsSchema.parse({
        ...context.req.param(),
        provider: "Deniz.Web",
        type: "sites",
      });
      const body = deploySiteRequestSchema.parse(await jsonBody(context, true));
      const target = await loadSiteTarget(
        db,
        parsedIdOrThrow(
          `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
        ),
      );
      if (target.pausedAt !== null) {
        throw new ConflictError(
          "This site is paused. Resume it before deploying.",
          "TARGET_PAUSED",
        );
      }
      return context.json(
        await sites.deploy(target, body.ref, context.get("user").id),
      );
    }),
  );

  return app;
}
