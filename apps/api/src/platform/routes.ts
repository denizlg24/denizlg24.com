import {
  type AuthVariables,
  type Database,
  ValidationError,
} from "@repo/cloud-core";
import {
  getGroup,
  getResource,
  listGroups,
  listReferences,
  listResources,
} from "@repo/cloud-core/platform";
import {
  buildPlatformOpenApiDocument,
  childResourceParamsSchema,
  groupParamsSchema,
  listQuerySchema,
  type ParsedResourceId,
  parseResourceId,
  referenceQuerySchema,
  resourceListQuerySchema,
  resourceParamsSchema,
} from "@repo/schemas/platform";
import { Hono } from "hono";
import type { z } from "zod";

export interface ResourceManagerRouteOptions {
  db: Database;
}

function parsedIdOrThrow(path: string): ParsedResourceId {
  const parsed = parseResourceId(path);
  if (!parsed) {
    throw new ValidationError(
      `Not a resource path: ${path}`,
      "INVALID_RESOURCE_ID",
    );
  }
  return parsed;
}

// A path segment that fails its schema is a malformed id, not generic bad
// input: clients key on INVALID_RESOURCE_ID for both.
function resourcePathParams<T extends z.ZodType>(
  schema: T,
  params: Record<string, string>,
): z.output<T> {
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new ValidationError("Not a resource path", "INVALID_RESOURCE_ID");
  }
  return parsed.data;
}

/**
 * Read-only Resource Manager over the registry (plan 038 phase 1). Mounted
 * behind the superuser guard; nothing here writes.
 */
export function resourceManagerRoutes(options: ResourceManagerRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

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

  return app;
}
