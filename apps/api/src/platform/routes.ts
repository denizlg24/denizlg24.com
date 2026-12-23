import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  createProviderRegistry,
  getDeploymentFeedItem,
  getGroup,
  getResource,
  listAllActivity,
  listAllResources,
  listDeploymentFeed,
  listGroupReferences,
  listGroups,
  listReferences,
  listResources,
  type ProviderRegistry,
  type RootKeyRing,
  type Scheduler,
  type SiteOperations,
} from "@repo/cloud-core/platform";
import {
  activityQuerySchema,
  allResourcesQuerySchema,
  buildPlatformOpenApiDocument,
  childResourceParamsSchema,
  deploymentFeedQuerySchema,
  deploymentParamsSchema,
  groupParamsSchema,
  listQuerySchema,
  referenceQuerySchema,
  resourceListQuerySchema,
  resourceParamsSchema,
} from "@repo/schemas/platform";
import { Hono } from "hono";
import type { GithubBrowser } from "../deploy/github-browse";
import type { DeploymentScreenshots } from "../deploy/screenshots";
import type { SiteIcons } from "../deploy/site-icons";
import type { NotificationDispatcher } from "../ops/notifications";
import { accessTokenRoutes } from "./access-token-routes";
import type { ConsoleService } from "./console";
import { consoleRoutes } from "./console-routes";
import { githubRoutes } from "./github-routes";
import { parsedIdOrThrow, resourcePathParams } from "./http";
import { notificationRoutes } from "./notification-routes";
import {
  type SchedulerRouteOptions,
  schedulerRoutes,
} from "./scheduler-routes";
import { siteRoutes } from "./site-routes";
import { tfStateRoutes } from "./tfstate-routes";
import { vaultRoutes } from "./vault-routes";
import { writeRoutes } from "./write-routes";

export interface ResourceManagerRouteOptions {
  db: Database;
  /** Null when no KMS root key could be loaded; vault routes then answer 503. */
  kms: RootKeyRing | null;
  /** Providers the write pipeline dispatches to; none registered by default. */
  providers?: ProviderRegistry;
  /** Runs accepted asynchronous operations; defaults to the API process. */
  schedule?: Scheduler;
  /** Null or absent on a host with no deploy agent; runtime routes then answer 503. */
  console?: ConsoleService | null;
  /** Null or absent on a host with no deploy agent; deploy-now then answers 503. */
  sites?: Pick<SiteOperations, "deploy" | "settingsSource"> | null;
  /** Absent in tests that do not touch GitHub; its routes then answer 503. */
  github?: GithubBrowser;
  /** Null or absent on a host with no ops scheduler. */
  notifications?: NotificationDispatcher | null;
  /** Where the console lives; test notifications link to it. */
  consoleUrl?: string;
  /** Null or absent when no browser is configured; capturing then answers 503. */
  screenshots?: DeploymentScreenshots | null;
  /** Absent in tests that do not fetch icons; refreshing then answers 503. */
  siteIcons?: SiteIcons | null;
  /** Absent when no scheduler is configured; its routes then answer 503. */
  scheduler?: Omit<SchedulerRouteOptions, "db">;
}

/**
 * Resource Manager over the registry: read-only registry routes (phase 1) and
 * the Key Vault routes (phase 2). Mounted behind the superuser guard.
 */
export function resourceManagerRoutes(options: ResourceManagerRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  // Before the generic resource routes so vault verbs never fall through to them.
  app.route(
    "/",
    consoleRoutes({
      db,
      console: options.console ?? null,
      screenshots: options.screenshots ?? null,
      siteIcons: options.siteIcons ?? null,
    }),
  );
  app.route(
    "/",
    schedulerRoutes({
      db,
      serviceClientId: options.scheduler?.serviceClientId ?? null,
      resolve: options.scheduler?.resolve ?? null,
      exec: options.scheduler?.exec ?? null,
      picron: options.scheduler?.picron ?? null,
    }),
  );
  app.route("/", githubRoutes({ db, github: options.github ?? null }));
  app.route("/", siteRoutes({ db, sites: options.sites ?? null }));
  app.route("/", accessTokenRoutes({ db }));
  app.route(
    "/",
    notificationRoutes({
      db,
      notifications: options.notifications ?? null,
      consoleUrl: options.consoleUrl ?? "https://cloud.denizlg24.com",
    }),
  );
  app.route("/", vaultRoutes({ db, kms: options.kms }));
  app.route("/", tfStateRoutes({ db, kms: options.kms }));
  app.route(
    "/",
    writeRoutes({
      db,
      providers: options.providers ?? createProviderRegistry([]),
      schedule: options.schedule,
    }),
  );

  let document: ReturnType<typeof buildPlatformOpenApiDocument> | undefined;
  app.get("/openapi.json", (context) => {
    document ??= buildPlatformOpenApiDocument();
    return context.json(document);
  });

  app.get("/resourceGroups", async (context) =>
    context.json(
      await listGroups(db, listQuerySchema.parse(context.req.query())),
    ),
  );

  app.get("/resourceGroups/:group", async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return context.json(await getGroup(db, group));
  });

  app.get("/resources", async (context) =>
    context.json(
      await listAllResources(
        db,
        allResourcesQuerySchema.parse(context.req.query()),
      ),
    ),
  );

  app.get("/activity", async (context) =>
    context.json(
      await listAllActivity(db, activityQuerySchema.parse(context.req.query())),
    ),
  );

  app.get("/deployments", async (context) =>
    context.json(
      await listDeploymentFeed(
        db,
        deploymentFeedQuerySchema.parse(context.req.query()),
      ),
    ),
  );

  app.get("/deployments/:deploymentId", async (context) => {
    const { deploymentId } = deploymentParamsSchema.parse(context.req.param());
    return context.json(await getDeploymentFeedItem(db, deploymentId));
  });

  app.get("/resourceGroups/:group/references", async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return context.json({ value: await listGroupReferences(db, group) });
  });

  app.get("/resourceGroups/:group/resources", async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return context.json(
      await listResources(
        db,
        group,
        resourceListQuerySchema.parse(context.req.query()),
      ),
    );
  });

  app.get(
    "/resourceGroups/:group/providers/:provider/:type/:name",
    async (context) => {
      const { group, provider, type, name } = resourcePathParams(
        resourceParamsSchema,
        context.req.param(),
      );
      const resource = await getResource(
        db,
        parsedIdOrThrow(
          `/resourceGroups/${group}/providers/${provider}/${type}/${name}`,
        ),
      );
      context.header("ETag", resource.etag);
      return context.json(resource);
    },
  );

  app.get(
    "/resourceGroups/:group/providers/:provider/:type/:name/references",
    async (context) => {
      const { group, provider, type, name } = resourcePathParams(
        resourceParamsSchema,
        context.req.param(),
      );
      const value = await listReferences(
        db,
        parsedIdOrThrow(
          `/resourceGroups/${group}/providers/${provider}/${type}/${name}`,
        ),
        referenceQuerySchema.parse(context.req.query()),
      );
      return context.json({ value });
    },
  );

  app.get(
    "/resourceGroups/:group/providers/:provider/:type/:name/:childType/:childName",
    async (context) => {
      const { group, provider, type, name, childType, childName } =
        resourcePathParams(childResourceParamsSchema, context.req.param());
      const resource = await getResource(
        db,
        parsedIdOrThrow(
          `/resourceGroups/${group}/providers/${provider}/${type}/${name}/${childType}/${childName}`,
        ),
      );
      context.header("ETag", resource.etag);
      return context.json(resource);
    },
  );

  // The app refuses this client everywhere but the resolve route, so it reads
  // the id from here rather than from a second option that could disagree.
  return Object.assign(app, {
    schedulerClientId: options.scheduler?.serviceClientId ?? null,
  });
}
