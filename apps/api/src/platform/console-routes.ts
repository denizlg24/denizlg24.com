import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  getGroupIcon,
  getSiteDeploymentScreenshot,
  getSiteIcon,
  getSiteProductionScreenshot,
  iconEtag,
  listIconIndex,
  loadCapturableDeployment,
  loadSiteDeployment,
  resolveSiteContainer,
  type StoredScreenshot,
  type StoredSiteIcon,
  siteTargetId,
} from "@repo/cloud-core/platform";
import {
  consoleTicketRequestSchema,
  type DeploymentScreenshot,
  groupParamsSchema,
  resourceParamsSchema,
  runtimeLogsQuerySchema,
  type SiteIcon,
  siteDeploymentParamsSchema,
} from "@repo/schemas/platform";
import type { Context } from "hono";
import { Hono } from "hono";

import { DeployAgentUnavailableError } from "../deploy/proxy";
import {
  type DeploymentScreenshots,
  ScreenshotUnavailableError,
} from "../deploy/screenshots";
import {
  SiteIconHostUnavailableError,
  type SiteIcons,
} from "../deploy/site-icons";
import type { ConsoleService } from "./console";
import { ConsoleTicketLimitError } from "./console";
import { jsonBody, parsedIdOrThrow } from "./http";

export interface ConsoleRouteOptions {
  db: Database;
  /** Null on a host with no deploy agent; every route then answers 503. */
  console: ConsoleService | null;
  /** Null when no browser is configured; capturing then answers 503. */
  screenshots?: DeploymentScreenshots | null;
  /** Null when icon fetching is not wired; refreshing then answers 503. */
  siteIcons?: SiteIcons | null;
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

const DEPLOYMENT_IMAGE_CACHE = "private, max-age=31536000, immutable";
const PRODUCTION_IMAGE_CACHE = "private, max-age=60";

function screenshotEtag(shot: StoredScreenshot): string {
  return `"${shot.deploymentId}-${shot.capturedAt.getTime()}"`;
}

/**
 * Loaded by the console as a credentialed cross-origin `<img>`, so the
 * resource policy has to admit the console's origin as well as the CORS
 * middleware's allow-credentials answer.
 */
function imageResponse(
  context: Context,
  shot: StoredScreenshot,
  cache: string,
) {
  const etag = screenshotEtag(shot);
  const headers = {
    ETag: etag,
    "Cache-Control": cache,
    "Cross-Origin-Resource-Policy": "cross-site",
    "X-Content-Type-Options": "nosniff",
  };
  const presented = context.req.header("if-none-match");
  if (presented?.split(",").some((tag) => tag.trim() === etag)) {
    return context.body(null, 304, headers);
  }
  return context.body(new Uint8Array(shot.bytes), 200, {
    ...headers,
    "Content-Type": shot.contentType,
    "Content-Length": String(shot.bytes.byteLength),
  });
}

function matchesIfNoneMatch(presented: string | undefined, etag: string) {
  if (presented === undefined) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  return presented
    .split(",")
    .some((tag) => opaque(tag) === "*" || opaque(tag) === etag);
}

const ICON_CACHE = "private, max-age=3600";

function iconResponse(context: Context, icon: StoredSiteIcon) {
  const etag = iconEtag(icon);
  const headers = {
    ETag: etag,
    "Cache-Control": ICON_CACHE,
    "Cross-Origin-Resource-Policy": "cross-site",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (matchesIfNoneMatch(context.req.header("if-none-match"), etag)) {
    return context.body(null, 304, headers);
  }
  return context.body(new Uint8Array(icon.bytes), 200, {
    ...headers,
    "Content-Type": icon.contentType,
    "Content-Length": String(icon.bytes.byteLength),
  });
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

  app.get(`${SITE}/screenshot`, async (context) =>
    imageResponse(
      context,
      await getSiteProductionScreenshot(db, siteIdOf(context)),
      PRODUCTION_IMAGE_CACHE,
    ),
  );

  app.get(`${SITE}/deployments/:deploymentId/screenshot`, async (context) => {
    const { deploymentId } = siteDeploymentParamsSchema.parse({
      ...context.req.param(),
      provider: "Deniz.Web",
      type: "sites",
    });
    return imageResponse(
      context,
      await getSiteDeploymentScreenshot(db, siteIdOf(context), deploymentId),
      DEPLOYMENT_IMAGE_CACHE,
    );
  });

  app.post(`${SITE}/deployments/:deploymentId/screenshot`, async (context) => {
    const screenshots = options.screenshots;
    if (!screenshots) {
      return error(
        context,
        503,
        "SCREENSHOTS_NOT_CONFIGURED",
        "This host has no screenshot browser",
      );
    }
    const { deploymentId } = siteDeploymentParamsSchema.parse({
      ...context.req.param(),
      provider: "Deniz.Web",
      type: "sites",
    });
    const deployment = await loadCapturableDeployment(
      db,
      siteIdOf(context),
      deploymentId,
    );
    if (deployment.status !== "ready") {
      return error(
        context,
        409,
        "DEPLOYMENT_NOT_READY",
        "Only a ready deployment can be captured",
      );
    }
    try {
      const shot = await screenshots.capture(deployment);
      const body: DeploymentScreenshot = {
        width: shot.width,
        height: shot.height,
        capturedAt: shot.capturedAt.toISOString(),
      };
      return context.json(body);
    } catch (thrown) {
      if (thrown instanceof ScreenshotUnavailableError) {
        return error(context, 502, "SCREENSHOT_FAILED", thrown.message);
      }
      throw thrown;
    }
  });

  app.get("/icons", async (context) => context.json(await listIconIndex(db)));

  app.get("/resourceGroups/:group/icon", async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return iconResponse(context, await getGroupIcon(db, group));
  });

  app.get(`${SITE}/icon`, async (context) =>
    iconResponse(context, await getSiteIcon(db, siteIdOf(context))),
  );

  app.post(`${SITE}/icon`, async (context) => {
    const icons = options.siteIcons;
    if (!icons) {
      return error(
        context,
        503,
        "SITE_ICONS_NOT_CONFIGURED",
        "This host does not fetch site icons",
      );
    }
    const targetId = await siteTargetId(db, siteIdOf(context));
    try {
      const icon = await icons.refresh(targetId);
      if (!icon) {
        return error(
          context,
          502,
          "ICON_FETCH_FAILED",
          "The site's page offers no icon that could be fetched",
        );
      }
      const body: SiteIcon = {
        contentType: icon.contentType,
        bytes: icon.bytes.byteLength,
        sourceUrl: icon.sourceUrl,
        hash: icon.hash,
        fetchedAt: icon.fetchedAt.toISOString(),
      };
      return context.json(body);
    } catch (thrown) {
      if (thrown instanceof SiteIconHostUnavailableError) {
        return error(context, 409, "SITE_HAS_NO_HOST", thrown.message);
      }
      throw thrown;
    }
  });

  return app;
}
