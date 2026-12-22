import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  loadSiteDeployment,
  resolveSiteContainer,
} from "@repo/cloud-core/platform";
import {
  consoleTicketRequestSchema,
  resourceParamsSchema,
  runtimeLogsQuerySchema,
  siteDeploymentParamsSchema,
} from "@repo/schemas/platform";
import type { Context } from "hono";
import { Hono } from "hono";

import { DeployAgentUnavailableError } from "../deploy/proxy";
import type { ConsoleService } from "./console";
import { ConsoleTicketLimitError } from "./console";
import { jsonBody, parsedIdOrThrow } from "./http";

export interface ConsoleRouteOptions {
  db: Database;
  /** Null on a host with no deploy agent; every route then answers 503. */
  console: ConsoleService | null;
}

const SITE = "/resourceGroups/:group/providers/Deniz.Web/sites/:name";

function error(
  context: Context,
  status: 409 | 429 | 502 | 503,
  code: string,
  message: string,
) {
  return context.json({ error: { code, message } }, status);
}

function siteParams(context: Context) {
  return resourceParamsSchema.parse({
    ...context.req.param(),
    provider: "Deniz.Web",
    type: "sites",
  });
}

function siteIdOf(context: Context) {
  const { group, name } = siteParams(context);
  return parsedIdOrThrow(
    `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
  );
}

/**
 * Runtime features of a site, keyed by its registry id: the console ticket,
 * the container's live logs and a deployment's build log. Registered before
 * the generic resource routes, whose child-resource shape these would match.
 */
export function consoleRoutes(options: ConsoleRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();
  const service = options.console;
  const unconfigured = (context: Context) =>
    error(
      context,
      503,
      "DEPLOY_AGENT_NOT_CONFIGURED",
      "This host has no deploy agent",
    );

  app.post(`${SITE}/console/tickets`, async (context) => {
    if (!service) return unconfigured(context);
    if (!service.originAllowed(context.req.raw)) {
      return context.json(
        {
          error: { code: "ORIGIN_FORBIDDEN", message: "Origin is not allowed" },
        },
        403,
      );
    }
    const siteId = siteIdOf(context);
    const body = consoleTicketRequestSchema.parse(
      await jsonBody(context, true),
    );
    try {
      return context.json(
        await service.mint(context.get("user").id, siteId, body),
        201,
      );
    } catch (thrown) {
      if (thrown instanceof ConsoleTicketLimitError) {
        return error(context, 429, "TOO_MANY_TICKETS", thrown.message);
      }
      throw thrown;
    }
  });

  app.get(`${SITE}/runtimeLogs`, async (context) => {
    if (!service) return unconfigured(context);
    const siteId = siteIdOf(context);
    const query = runtimeLogsQuerySchema.parse(context.req.query());
    const container = await resolveSiteContainer(
      db,
      siteId,
      query.deploymentId,
    );
    try {
      return await service.agent.stream(
        `/containers/${encodeURIComponent(container.containerId)}/logs?tail=${query.tail}`,
        context.req.raw.signal,
      );
    } catch (thrown) {
      if (thrown instanceof DeployAgentUnavailableError) {
        return error(context, 502, "DEPLOY_AGENT_UNAVAILABLE", thrown.message);
      }
      throw thrown;
    }
  });

  app.get(`${SITE}/deployments/:deploymentId/buildLogs`, async (context) => {
    if (!service) return unconfigured(context);
    const { group, name, deploymentId } = siteDeploymentParamsSchema.parse({
      ...context.req.param(),
      provider: "Deniz.Web",
      type: "sites",
    });
    const siteId = parsedIdOrThrow(
      `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
    );
    const deployment = await loadSiteDeployment(db, siteId, deploymentId);
    try {
      return await service.agent.stream(
        `/deployments/${deployment.id}/logs`,
        context.req.raw.signal,
      );
    } catch (thrown) {
      if (thrown instanceof DeployAgentUnavailableError) {
        return error(context, 502, "DEPLOY_AGENT_UNAVAILABLE", thrown.message);
      }
      throw thrown;
    }
  });

  return app;
}
