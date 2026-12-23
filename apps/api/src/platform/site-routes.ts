import {
  type AuthVariables,
  ConflictError,
  type Database,
  ForbiddenError,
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

/**
 * CI names no branch. The production one is dropped so it is resolved from the
 * same row that is deployed, whatever it was renamed to in the meantime.
 */
function ciDeployRequest<T extends { ref?: string }>(
  body: T,
  productionBranch: string,
): T {
  if (body.ref !== undefined && body.ref !== productionBranch) {
    throw new ForbiddenError(
      "CI may only deploy the production branch",
      "DEPLOY_REF_NOT_ALLOWED",
    );
  }
  return { ...body, ref: undefined };
}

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
      const request = deploySiteRequestSchema.parse(
        await jsonBody(context, true),
      );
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
      const body = context.get("githubActions")
        ? ciDeployRequest(request, target.productionBranch)
        : request;
      return context.json(
        await sites.deploy(target, body.ref, context.get("user").id),
      );
    }),
  );

  return app;
}
