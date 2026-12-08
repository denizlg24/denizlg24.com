import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  deleteGroup,
  deleteLock,
  getOperation,
  type LockScope,
  listGroupActivity,
  listGroupLocks,
  listOperations,
  listResourceActivity,
  listScopeLocks,
  type ProviderRegistry,
  putLock,
  type Scheduler,
  type WriteOutcome,
  whatIf,
  writeGroup,
  writeResource,
} from "@repo/cloud-core/platform";
import {
  childResourceLockParamsSchema,
  childResourceParamsSchema,
  confirmQuerySchema,
  formatResourceId,
  groupActivityQuerySchema,
  groupLockParamsSchema,
  groupParamsSchema,
  OPERATION_LOCATION_HEADER,
  OPERATION_RETRY_AFTER_SECONDS,
  operationListQuerySchema,
  operationParamsSchema,
  PLATFORM_API_PREFIX,
  patchResourceRequestSchema,
  putGroupRequestSchema,
  putLockRequestSchema,
  putResourceRequestSchema,
  resourceActivityQuerySchema,
  resourceLockParamsSchema,
  resourceParamsSchema,
  whatIfRequestSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

import {
  jsonBody,
  parsedIdOrThrow,
  resourcePathParams,
  writeOptions,
} from "./http";

export interface WriteRouteOptions {
  db: Database;
  providers: ProviderRegistry;
  schedule?: Scheduler;
}

const GROUP = "/resourceGroups/:group";
const TOP = `${GROUP}/providers/:provider/:type/:name`;
const CHILD = `${TOP}/:childType/:childName`;

function respond(context: Context, outcome: WriteOutcome) {
  switch (outcome.kind) {
    case "deleted":
      return context.body(null, 204);
    case "unchanged":
      context.header("ETag", outcome.resource.etag);
      return context.json(outcome.resource, 200);
    case "completed":
      context.header("ETag", outcome.resource.etag);
      return context.json(outcome.resource, outcome.created ? 201 : 200);
    case "accepted":
      context.header(
        OPERATION_LOCATION_HEADER,
        `${PLATFORM_API_PREFIX}/operations/${outcome.operation.id}`,
      );
      context.header("Retry-After", String(OPERATION_RETRY_AFTER_SECONDS));
      if (outcome.resource) context.header("ETag", outcome.resource.etag);
      return context.json(
        { operation: outcome.operation, resource: outcome.resource },
        202,
      );
  }
}

/**
 * The generic write surface of the Resource Manager: PUT/PATCH/DELETE on
 * groups and resources, soft-delete recovery and purge, what-if, locks, the
 * operation poll and the activity log. Superuser only.
 */
export function writeRoutes(options: WriteRouteOptions) {
  const { db, providers, schedule } = options;
  const app = new Hono<{ Variables: AuthVariables }>();
  const writeContext = { db, providers, schedule };

  app.put(GROUP, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    const body = putGroupRequestSchema.parse(await jsonBody(context, true));
    const request = writeOptions(context);
    const { group: written, created } = await writeGroup(db, {
      name: group,
      caller: request.caller,
      tags: body.tags,
      ifMatch: request.ifMatch,
      ifNoneMatch: request.ifNoneMatch,
    });
    context.header("ETag", written.etag);
    return context.json(written, created ? 201 : 200);
  });

  app.patch(GROUP, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    const body = putGroupRequestSchema.parse(await jsonBody(context));
    const request = writeOptions(context);
    const { group: written } = await writeGroup(db, {
      name: group,
      caller: request.caller,
      tags: body.tags,
      ifMatch: request.ifMatch,
      requireExisting: true,
    });
    context.header("ETag", written.etag);
    return context.json(written);
  });

  app.delete(GROUP, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    const request = writeOptions(context);
    await deleteGroup(db, {
      name: group,
      caller: request.caller,
      ifMatch: request.ifMatch,
    });
    return context.body(null, 204);
  });

  app.post(`${GROUP}/whatIf`, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    const body = whatIfRequestSchema.parse(await jsonBody(context));
    return context.json(await whatIf({ db, providers }, group, body));
  });

  app.get(`${GROUP}/activity`, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return context.json(
      await listGroupActivity(
        db,
        group,
        groupActivityQuerySchema.parse(context.req.query()),
      ),
    );
  });

  app.get("/operations", async (context) =>
    context.json(
      await listOperations(
        db,
        operationListQuerySchema.parse(context.req.query()),
      ),
    ),
  );

  app.get("/operations/:operationId", async (context) => {
    const { operationId } = operationParamsSchema.parse(context.req.param());
    const operation = await getOperation(db, operationId);
    if (operation.status === "Accepted" || operation.status === "Running") {
      context.header("Retry-After", String(OPERATION_RETRY_AFTER_SECONDS));
    }
    return context.json(operation);
  });

  // Locks, registered before the generic child routes: "locks" would
  // otherwise read as a child type.
  app.get(`${GROUP}/locks`, async (context) => {
    const { group } = groupParamsSchema.parse(context.req.param());
    return context.json({ value: await listGroupLocks(db, group) });
  });

  app.put(`${GROUP}/locks/:level`, async (context) => {
    const { group, level } = groupLockParamsSchema.parse(context.req.param());
    const body = putLockRequestSchema.parse(await jsonBody(context, true));
    const { lock, created } = await putLock(
      db,
      { group },
      level,
      body.notes ?? null,
      writeOptions(context).caller,
    );
    return context.json(lock, created ? 201 : 200);
  });

  app.delete(`${GROUP}/locks/:level`, async (context) => {
    const { group, level } = groupLockParamsSchema.parse(context.req.param());
    await deleteLock(db, { group }, level, writeOptions(context).caller);
    return context.body(null, 204);
  });

  function topScope(context: Context): LockScope {
    const { group, provider, type, name } = resourcePathParams(
      resourceParamsSchema,
      context.req.param(),
    );
    return {
      group,
      resource: parsedIdOrThrow(
        `/resourceGroups/${group}/providers/${provider}/${type}/${name}`,
      ),
    };
  }

  function childScope(context: Context): LockScope {
    const { group, provider, type, name, childType, childName } =
      resourcePathParams(childResourceParamsSchema, context.req.param());
    return {
      group,
      resource: parsedIdOrThrow(
        `/resourceGroups/${group}/providers/${provider}/${type}/${name}/${childType}/${childName}`,
      ),
    };
  }

  function levelOf(context: Context, child: boolean) {
    const schema = child
      ? childResourceLockParamsSchema
      : resourceLockParamsSchema;
    return resourcePathParams(schema, context.req.param()).level;
  }

  for (const [prefix, scopeOf, child] of [
    [TOP, topScope, false],
    [CHILD, childScope, true],
  ] as const) {
    app.get(`${prefix}/locks`, async (context) =>
      context.json({ value: await listScopeLocks(db, scopeOf(context)) }),
    );
    app.put(`${prefix}/locks/:level`, async (context) => {
      const scope = scopeOf(context);
      const level = levelOf(context, child);
      const body = putLockRequestSchema.parse(await jsonBody(context, true));
      const { lock, created } = await putLock(
        db,
        scope,
        level,
        body.notes ?? null,
        writeOptions(context).caller,
      );
      return context.json(lock, created ? 201 : 200);
    });
    app.delete(`${prefix}/locks/:level`, async (context) => {
      const scope = scopeOf(context);
      const level = levelOf(context, child);
      await deleteLock(db, scope, level, writeOptions(context).caller);
      return context.body(null, 204);
    });
    app.get(`${prefix}/activity`, async (context) => {
      const { resource } = scopeOf(context);
      if (!resource) throw new Error("A resource scope names a resource");
      return context.json(
        await listResourceActivity(
          db,
          formatResourceId(resource),
          resourceActivityQuerySchema.parse(context.req.query()),
        ),
      );
    });
  }

  app.post(`${TOP}/recover`, async (context) => {
    const { resource } = topScope(context);
    if (!resource) throw new Error("A resource scope names a resource");
    const request = writeOptions(context);
    return respond(
      context,
      await writeResource(writeContext, {
        verb: "recover",
        id: resource,
        caller: request.caller,
        ifMatch: request.ifMatch,
      }),
    );
  });

  app.post(`${TOP}/purge`, async (context) => {
    const { resource } = topScope(context);
    if (!resource) throw new Error("A resource scope names a resource");
    const request = writeOptions(context);
    return respond(
      context,
      await writeResource(writeContext, {
        verb: "purge",
        id: resource,
        caller: request.caller,
        ifMatch: request.ifMatch,
        confirm: confirmQuerySchema.parse(context.req.query()).confirm,
      }),
    );
  });

  function resourceIdOf(context: Context) {
    const params = context.req.param();
    return "childType" in params
      ? childScope(context).resource
      : topScope(context).resource;
  }

  for (const path of [TOP, CHILD]) {
    app.put(path, async (context) => {
      const id = resourceIdOf(context);
      if (!id) throw new Error("A resource path names a resource");
      const body = putResourceRequestSchema.parse(
        await jsonBody(context, true),
      );
      const request = writeOptions(context);
      return respond(
        context,
        await writeResource(writeContext, {
          verb: "put",
          id,
          caller: request.caller,
          ifMatch: request.ifMatch,
          ifNoneMatch: request.ifNoneMatch,
          properties: body.properties,
          tags: body.tags,
          settings: body.settings,
        }),
      );
    });

    app.patch(path, async (context) => {
      const id = resourceIdOf(context);
      if (!id) throw new Error("A resource path names a resource");
      const body = patchResourceRequestSchema.parse(await jsonBody(context));
      const request = writeOptions(context);
      return respond(
        context,
        await writeResource(writeContext, {
          verb: "patch",
          id,
          caller: request.caller,
          ifMatch: request.ifMatch,
          properties: body.properties,
          tags: body.tags,
          settings: body.settings,
        }),
      );
    });

    app.delete(path, async (context) => {
      const id = resourceIdOf(context);
      if (!id) throw new Error("A resource path names a resource");
      const request = writeOptions(context);
      return respond(
        context,
        await writeResource(writeContext, {
          verb: "delete",
          id,
          caller: request.caller,
          ifMatch: request.ifMatch,
          confirm: confirmQuerySchema.parse(context.req.query()).confirm,
        }),
      );
    });
  }

  return app;
}
