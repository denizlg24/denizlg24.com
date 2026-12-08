import { type Query, sendRequest } from "@repo/cloud-ui/api-client";
import {
  type AcceptedWrite,
  type ActivityEntry,
  type ActivityQuery,
  type AllResourcesQuery,
  acceptedWriteSchema,
  activityEntrySchema,
  type DeploymentFeedItem,
  type DeploymentFeedQuery,
  deploymentFeedItemSchema,
  type GroupActivityQuery,
  type IconIndex,
  iconIndexSchema,
  LIST_LIMIT_MAX,
  type Lock,
  type LockLevel,
  listResponseSchema,
  lockSchema,
  type Operation,
  type OperationListQuery,
  operationSchema,
  type PatchResourceRequest,
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
  type PutGroupRequest,
  type PutVaultRequest,
  type Resource,
  type ResourceGroup,
  type ResourceListQuery,
  type ResourceReference,
  type RevealedSecret,
  resourceGroupSchema,
  resourceReferenceSchema,
  resourceSchema,
  revealedSecretSchema,
  type SecretVersion,
  type SetSecretRequest,
  secretVersionSchema,
  type UpdateSecretRequest,
  type WhatIfResult,
  type whatIfRequestSchema,
  whatIfResultSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

/** Every console request names itself, so activity reads "portal". */
const CALLER_HEADERS = { [PLATFORM_CALLER_HEADER]: "portal" };

export interface Page<T> {
  value: T[];
  nextCursor: string | null;
}

export interface Tagged<T> {
  data: T;
  /** The `ETag` response header; null where the API sends none. */
  etag: string | null;
}

type ListParams<Q> = Partial<Q> & { cursor?: string; limit?: number };

function toQuery(params: object): Query {
  const query: Query = {};
  for (const [key, value] of Object.entries(params)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      query[key] = value;
    }
  }
  return query;
}

async function getParsed<T extends z.ZodType>(
  schema: T,
  path: string,
  query?: Query,
): Promise<Tagged<z.output<T>>> {
  const response = await sendRequest(`${PLATFORM_API_PREFIX}${path}`, {
    query,
    headers: CALLER_HEADERS,
  });
  return {
    data: schema.parse(await response.json()),
    etag: response.headers.get("ETag"),
  };
}

async function getPage<T extends z.ZodType>(
  item: T,
  path: string,
  params: object,
): Promise<Page<z.output<T>>> {
  const { data } = await getParsed(
    listResponseSchema(item),
    path,
    toQuery(params),
  );
  return data;
}

const MAX_PAGES = 20;

/**
 * Follows `nextCursor` at the largest page size until the list ends. Capped so
 * a cursor bug can never spin forever; the estate is far below the cap.
 */
export async function collectAll<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
  maxPages = MAX_PAGES,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await fetchPage(cursor);
    items.push(...result.value);
    if (result.nextCursor === null) break;
    cursor = result.nextCursor;
  }
  return items;
}

/** What a write answered: finished inline, or accepted as an operation. */
export type WriteResult =
  | { kind: "done"; resource: Resource | null; etag: string | null }
  | {
      kind: "accepted";
      operation: AcceptedWrite["operation"];
      resource: Resource | null;
    };

export interface Preconditions {
  ifMatch?: string;
  ifNoneMatch?: string;
}

function preconditionHeaders(
  conditions: Preconditions,
): Record<string, string> {
  const headers: Record<string, string> = { ...CALLER_HEADERS };
  if (conditions.ifMatch) headers["If-Match"] = conditions.ifMatch;
  if (conditions.ifNoneMatch) headers["If-None-Match"] = conditions.ifNoneMatch;
  return headers;
}

export async function sendWrite(
  method: "PUT" | "PATCH" | "POST" | "DELETE",
  path: string,
  body: unknown,
  conditions: Preconditions = {},
  query?: Query,
): Promise<WriteResult> {
  const response = await sendRequest(`${PLATFORM_API_PREFIX}${path}`, {
    method,
    body,
    query,
    headers: preconditionHeaders(conditions),
  });
  if (response.status === 204) {
    return { kind: "done", resource: null, etag: null };
  }
  const payload: unknown = await response.json();
  if (response.status === 202) {
    const accepted = acceptedWriteSchema.parse(payload);
    return {
      kind: "accepted",
      operation: accepted.operation,
      resource: accepted.resource,
    };
  }
  return {
    kind: "done",
    resource: resourceSchema.parse(payload),
    etag: response.headers.get("ETag"),
  };
}

async function postParsed<T extends z.ZodType>(
  schema: T,
  path: string,
  body: unknown,
): Promise<z.output<T>> {
  const response = await sendRequest(`${PLATFORM_API_PREFIX}${path}`, {
    method: "POST",
    body,
    headers: CALLER_HEADERS,
  });
  return schema.parse(await response.json());
}

const valueOf = <T extends z.ZodType>(item: T) =>
  z.object({ value: z.array(item) });

async function sendGroup(
  method: "PUT" | "PATCH",
  group: string,
  body: PutGroupRequest,
  conditions: Preconditions,
): Promise<Tagged<ResourceGroup>> {
  const response = await sendRequest(
    `${PLATFORM_API_PREFIX}/resourceGroups/${group}`,
    { method, body, headers: preconditionHeaders(conditions) },
  );
  return {
    data: resourceGroupSchema.parse(await response.json()),
    etag: response.headers.get("ETag"),
  };
}

/** A lock's scope is a group id or a resource id; both take `/locks/{level}`. */
function lockPath(scope: string, level: LockLevel): string {
  return `${PLATFORM_API_PREFIX}${scope}/locks/${level}`;
}

export const platform = {
  groups: {
    list: (params: ListParams<{ limit: number }> = {}) =>
      getPage(resourceGroupSchema, "/resourceGroups", params),
    all: (): Promise<ResourceGroup[]> =>
      collectAll((cursor) =>
        platform.groups.list({ cursor, limit: LIST_LIMIT_MAX }),
      ),
    get: (group: string): Promise<Tagged<ResourceGroup>> =>
      getParsed(resourceGroupSchema, `/resourceGroups/${group}`),
    resources: (
      group: string,
      params: ListParams<ResourceListQuery> = {},
    ): Promise<Page<Resource>> =>
      getPage(resourceSchema, `/resourceGroups/${group}/resources`, params),
    allResources: (
      group: string,
      params: Omit<ListParams<ResourceListQuery>, "cursor" | "limit"> = {},
    ): Promise<Resource[]> =>
      collectAll((cursor) =>
        platform.groups.resources(group, {
          ...params,
          cursor,
          limit: LIST_LIMIT_MAX,
        }),
      ),
    references: async (group: string): Promise<ResourceReference[]> =>
      (
        await getParsed(
          valueOf(resourceReferenceSchema),
          `/resourceGroups/${group}/references`,
        )
      ).data.value,
    locks: async (group: string): Promise<Lock[]> =>
      (await getParsed(valueOf(lockSchema), `/resourceGroups/${group}/locks`))
        .data.value,
    put: (group: string, body: PutGroupRequest, conditions: Preconditions) =>
      sendGroup("PUT", group, body, conditions),
    patch: (group: string, body: PutGroupRequest, conditions: Preconditions) =>
      sendGroup("PATCH", group, body, conditions),
    delete: async (group: string, conditions: Preconditions): Promise<void> => {
      await sendRequest(`${PLATFORM_API_PREFIX}/resourceGroups/${group}`, {
        method: "DELETE",
        headers: preconditionHeaders(conditions),
      });
    },
    activity: (
      group: string,
      params: ListParams<GroupActivityQuery> = {},
    ): Promise<Page<ActivityEntry>> =>
      getPage(activityEntrySchema, `/resourceGroups/${group}/activity`, params),
  },
  resources: {
    list: (
      params: ListParams<AllResourcesQuery> = {},
    ): Promise<Page<Resource>> => getPage(resourceSchema, "/resources", params),
    all: (
      params: Omit<ListParams<AllResourcesQuery>, "cursor" | "limit"> = {},
    ): Promise<Resource[]> =>
      collectAll((cursor) =>
        platform.resources.list({ ...params, cursor, limit: LIST_LIMIT_MAX }),
      ),
    // A resource id is its own API path under the prefix.
    get: (id: string): Promise<Tagged<Resource>> =>
      getParsed(resourceSchema, id),
  },
  operations: {
    list: (
      params: ListParams<OperationListQuery> = {},
    ): Promise<Page<Operation>> =>
      getPage(operationSchema, "/operations", params),
    get: (id: string): Promise<Tagged<Operation>> =>
      getParsed(operationSchema, `/operations/${id}`),
  },
  locks: {
    put: async (scope: string, level: LockLevel): Promise<Lock> => {
      const response = await sendRequest(lockPath(scope, level), {
        method: "PUT",
        body: {},
        headers: CALLER_HEADERS,
      });
      return lockSchema.parse(await response.json());
    },
    delete: async (scope: string, level: LockLevel): Promise<void> => {
      await sendRequest(lockPath(scope, level), {
        method: "DELETE",
        headers: CALLER_HEADERS,
      });
    },
  },
  deployments: {
    list: (
      params: ListParams<DeploymentFeedQuery> = {},
    ): Promise<Page<DeploymentFeedItem>> =>
      getPage(deploymentFeedItemSchema, "/deployments", params),
  },
  icons: {
    index: async (): Promise<IconIndex> =>
      (await getParsed(iconIndexSchema, "/icons")).data,
  },
  activity: {
    list: (
      params: ListParams<ActivityQuery> = {},
    ): Promise<Page<ActivityEntry>> =>
      getPage(activityEntrySchema, "/activity", params),
  },
  writes: {
    whatIf: (
      group: string,
      body: z.input<typeof whatIfRequestSchema>,
    ): Promise<WhatIfResult> =>
      postParsed(whatIfResultSchema, `/resourceGroups/${group}/whatIf`, body),
    patch: (
      id: string,
      body: PatchResourceRequest,
      conditions: Preconditions,
    ): Promise<WriteResult> => sendWrite("PATCH", id, body, conditions),
    put: (
      id: string,
      body: PatchResourceRequest,
      conditions: Preconditions,
    ): Promise<WriteResult> => sendWrite("PUT", id, body, conditions),
    recover: (id: string): Promise<WriteResult> =>
      sendWrite("POST", `${id}/recover`, undefined),
    /** `confirm` repeats the name when the what-if said it is required. */
    delete: (
      id: string,
      conditions: Preconditions,
      confirm?: string,
    ): Promise<WriteResult> =>
      sendWrite(
        "DELETE",
        id,
        undefined,
        conditions,
        confirm === undefined ? undefined : { confirm },
      ),
  },
  vault: {
    put: (
      id: string,
      body: PutVaultRequest,
      conditions: Preconditions,
    ): Promise<WriteResult> => sendWrite("PUT", id, body, conditions),
    versions: async (secretId: string): Promise<SecretVersion[]> =>
      (await getParsed(valueOf(secretVersionSchema), `${secretId}/versions`))
        .data.value,
    reveal: (secretId: string, version?: number): Promise<RevealedSecret> =>
      postParsed(revealedSecretSchema, `${secretId}/reveal`, { version }),
    setSecret: (
      secretId: string,
      body: SetSecretRequest,
      conditions: Preconditions,
    ): Promise<WriteResult> => sendWrite("PUT", secretId, body, conditions),
    updateSecret: (
      secretId: string,
      body: UpdateSecretRequest,
      conditions: Preconditions,
    ): Promise<WriteResult> => sendWrite("PATCH", secretId, body, conditions),
    setVersionEnabled: async (
      secretId: string,
      version: number,
      enabled: boolean,
    ): Promise<void> => {
      await sendRequest(
        `${PLATFORM_API_PREFIX}${secretId}/versions/${version}`,
        { method: "PATCH", body: { enabled }, headers: CALLER_HEADERS },
      );
    },
  },
};
