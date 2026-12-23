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
  settingsSourcePreviewRequestSchema,
  settingsSourceRequestSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

import { guarded } from "./github-routes";
import { jsonBody, parsedIdOrThrow, writeOptions } from "./http";

export interface SiteRouteOptions {
  db: Database;
  /** Null on a host with no deploy agent; its actions then answer 503. */
  sites: Pick<SiteOperations, "deploy" | "settingsSource"> | null;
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

  const siteOf = (context: Context) => {
    const { group, name } = resourceParamsSchema.parse({
      ...context.req.param(),
      provider: "Deniz.Web",
      type: "sites",
    });
    return parsedIdOrThrow(
      `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
    );
  };
  const noAgent = (context: Context) =>
    context.json(
      {
        error: {
          code: "DEPLOY_AGENT_NOT_CONFIGURED",
          message: "This host has no deploy agent",
        },
      },
      503,
    );

  app.post(
    `${SITE}/deploy`,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const id = siteOf(context);
      const request = deploySiteRequestSchema.parse(
        await jsonBody(context, true),
      );
      const target = await loadSiteTarget(db, id);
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
        await sites.deploy(target, body, context.get("user").id),
      );
    }),
  );

  app.get(
    `${SITE}/settingsSource`,
    guarded(async (context) => {
      const target = await loadSiteTarget(db, siteOf(context));
      return context.json({ source: target.settingsSource });
    }),
  );

  app.post(
    `${SITE}/settingsSource/preview`,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const id = siteOf(context);
      const { source } = settingsSourcePreviewRequestSchema.parse(
        await jsonBody(context, true),
      );
      return context.json(
        await sites.settingsSource.preview(
          id,
          await loadSiteTarget(db, id),
          source,
        ),
      );
    }),
  );

  app.put(
    `${SITE}/settingsSource`,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const id = siteOf(context);
      const body = settingsSourceRequestSchema.parse(await jsonBody(context));
      return context.json(
        await sites.settingsSource.switch(
          id,
          await loadSiteTarget(db, id),
          body,
          writeOptions(context).caller,
        ),
      );
    }),
  );

  return app;
}
