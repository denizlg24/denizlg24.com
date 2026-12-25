import {
  type AuthVariables,
  ConflictError,
  type Database,
  ForbiddenError,
} from "@repo/cloud-core";
import {
  loadSiteTarget,
  type SiteEnvironmentOperations,
  type SiteOperations,
} from "@repo/cloud-core/platform";
import {
  type DeploySiteRequest,
  deploySiteRequestSchema,
  GITHUB_DEV_ENVIRONMENT,
  putSiteEnvironmentRequestSchema,
  resourceParamsSchema,
  settingsSourcePreviewRequestSchema,
  settingsSourceRequestSchema,
  siteEnvironmentParamsSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

import type { GithubPrincipal } from "./github-actions/principal";
import { guarded } from "./github-routes";
import { jsonBody, parsedIdOrThrow, writeOptions } from "./http";

export interface SiteRouteOptions {
  db: Database;
  /** Null on a host with no deploy agent; its actions then answer 503. */
  sites:
    | (Pick<SiteOperations, "deploy" | "settingsSource"> & {
        environments: SiteEnvironmentOperations;
      })
    | null;
}

const SITE = "/resourceGroups/:group/providers/Deniz.Web/sites/:name";
const ENVIRONMENT = `${SITE}/environments/:environment`;

/**
 * CI names no branch. The production one is dropped so it is resolved from the
 * same row that is deployed, whatever it was renamed to in the meantime.
 */
function ciDeployRequest(
  body: DeploySiteRequest,
  productionBranch: string,
  principal: GithubPrincipal,
): DeploySiteRequest {
  if (body.ref !== undefined && body.ref !== productionBranch) {
    throw new ForbiddenError(
      "CI may only deploy the production branch",
      "DEPLOY_REF_NOT_ALLOWED",
    );
  }
  const allowed =
    principal.profile === "dev" ? GITHUB_DEV_ENVIRONMENT : undefined;
  if (body.environment !== allowed) {
    throw new ForbiddenError(
      allowed
        ? `This token may only deploy the ${allowed} environment`
        : "This token may only deploy production",
      "DEPLOY_NOT_APPROVED",
    );
  }
  if (
    principal.approvedCommit !== undefined &&
    body.sha !== principal.approvedCommit
  ) {
    throw new ForbiddenError(
      "Another commit was approved for this run",
      "DEPLOY_NOT_APPROVED",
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
      const principal = context.get("githubActions");
      const body = principal
        ? ciDeployRequest(request, target.productionBranch, principal)
        : request;
      return context.json(
        await sites.deploy(target, body, context.get("user").id),
      );
    }),
  );

  const environmentOf = (context: Context) =>
    siteEnvironmentParamsSchema.shape.environment.parse(
      context.req.param("environment"),
    );

  app.get(
    ENVIRONMENT,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const target = await loadSiteTarget(db, siteOf(context));
      return context.json(
        await sites.environments.get(target, environmentOf(context)),
      );
    }),
  );

  app.put(
    ENVIRONMENT,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const name = environmentOf(context);
      const body = putSiteEnvironmentRequestSchema.parse(
        await jsonBody(context),
      );
      const target = await loadSiteTarget(db, siteOf(context));
      return context.json(await sites.environments.put(target, name, body));
    }),
  );

  app.delete(
    ENVIRONMENT,
    guarded(async (context) => {
      if (!sites) return noAgent(context);
      const target = await loadSiteTarget(db, siteOf(context));
      return context.json(
        await sites.environments.remove(target, environmentOf(context)),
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
