import { z } from "zod";
import {
  accessTokenListSchema,
  accessTokenParamsSchema,
  accessTokenSchema,
  createAccessTokenRequestSchema,
  createdAccessTokenSchema,
} from "./access-tokens";
import {
  listQuerySchema,
  listResponseSchema,
  PLATFORM_API_PREFIX,
  platformErrorResponseSchema,
} from "./common";
import {
  consoleTicketRequestSchema,
  consoleTicketSchema,
  deploymentScreenshotSchema,
  runtimeLogsQuerySchema,
  siteDeploymentParamsSchema,
} from "./console";
import {
  deploymentFeedItemSchema,
  deploymentFeedQuerySchema,
  deploymentParamsSchema,
} from "./deployments";
import {
  githubBadgeListSchema,
  githubBadgesRequestSchema,
  githubBranchListSchema,
  githubConnectionSchema,
  githubDetectQuerySchema,
  githubDetectSchema,
  githubInstallationListSchema,
  githubRepositoryListSchema,
  githubRepositoryParamsSchema,
  githubTreeQuerySchema,
  githubTreeSchema,
} from "./github";
import {
  activityEntrySchema,
  lockSchema,
  operationSchema,
  resourceGroupSchema,
  roleAssignmentSchema,
} from "./groups";
import { iconIndexSchema, siteIconSchema } from "./icons";
import {
  notificationChannelListSchema,
  notificationHistoryQuerySchema,
  notificationHistorySchema,
  notificationPreferencesSchema,
  putNotificationPreferencesRequestSchema,
  testNotificationRequestSchema,
  testNotificationResultSchema,
} from "./notifications";
import { referenceQuerySchema, resourceReferenceSchema } from "./references";
import {
  allResourcesQuerySchema,
  childResourceParamsSchema,
  groupParamsSchema,
  resourceListQuerySchema,
  resourceParamsSchema,
} from "./requests";
import {
  bucketSchema,
  deploymentSchema,
  dnsRecordSchema,
  domainSchema,
  endpointSchema,
  jobSchema,
  keySchema,
  managedIdentitySchema,
  meiliIndexSchema,
  meiliSourceSchema,
  mongoDatabaseSchema,
  postgresDatabaseSchema,
  redisCacheSchema,
  resourceSchema,
  schedulerSchema,
  secretSchema,
  servicePrincipalSchema,
  settingsSchema,
  siteSchema,
  slotSchema,
  vaultSchema,
} from "./resource-types";
import {
  runJobResponseSchema,
  SCHEDULER_INTERNAL_PREFIX,
  schedulerDriftSchema,
  schedulerExecResponseSchema,
  schedulerJobParamsSchema,
  schedulerResolveRequestSchema,
  schedulerResolveResponseSchema,
  schedulerRunListSchema,
  schedulerRunsQuerySchema,
} from "./scheduler";
import {
  settingsSourcePreviewRequestSchema,
  settingsSourcePreviewSchema,
  settingsSourceRequestSchema,
  settingsSourceResultSchema,
  settingsSourceStateSchema,
} from "./settings-source";
import {
  putVaultRequestSchema,
  revealedSecretSchema,
  revealSecretRequestSchema,
  rewrapResultSchema,
  secretParamsSchema,
  secretVersionParamsSchema,
  secretVersionSchema,
  setSecretRequestSchema,
  updateSecretRequestSchema,
  updateSecretVersionRequestSchema,
  vaultParamsSchema,
} from "./vault";
import {
  acceptedWriteSchema,
  activityQuerySchema,
  childResourceLockParamsSchema,
  confirmQuerySchema,
  deploySiteRequestSchema,
  deploySiteResponseSchema,
  groupActivityQuerySchema,
  groupLockParamsSchema,
  operationListQuerySchema,
  operationParamsSchema,
  propertyDiffSchema,
  putGroupRequestSchema,
  putLockRequestSchema,
  putResourceRequestSchema,
  putSiteEnvironmentRequestSchema,
  resourceActivityQuerySchema,
  resourceLockParamsSchema,
  siteEnvironmentParamsSchema,
  siteEnvironmentSchema,
  whatIfRequestSchema,
  whatIfResultSchema,
} from "./writes";

/** Bump when a change to the wire contract lands; clients pin against it. */
export const PLATFORM_OPENAPI_VERSION = "1.4.0";

type JsonSchema = z.core.JSONSchema.BaseSchema;

interface OpenApiParameter {
  name: string;
  in: "path" | "query";
  required: boolean;
  schema: JsonSchema;
}

interface OpenApiOperation {
  operationId: string;
  summary: string;
  tags: string[];
  parameters: OpenApiParameter[];
  requestBody?: Record<string, unknown>;
  responses: Record<string, unknown>;
  security: Record<string, string[]>[];
}

type HttpMethod = "get" | "put" | "patch" | "post" | "delete";

export interface PlatformOpenApiDocument {
  openapi: "3.1.0";
  info: { title: string; version: string };
  servers: { url: string }[];
  security: Record<string, string[]>[];
  paths: Record<string, Partial<Record<HttpMethod, OpenApiOperation>>>;
  components: {
    schemas: Record<string, JsonSchema>;
    securitySchemes: Record<string, unknown>;
  };
}

const registry = z.registry<{ id: string }>();

const RegisteredResourceList = listResponseSchema(resourceSchema);
const RegisteredGroupList = listResponseSchema(resourceGroupSchema);
const RegisteredReferenceList = z.object({
  value: z.array(resourceReferenceSchema),
});
const RegisteredSecretVersionList = z.object({
  value: z.array(secretVersionSchema),
});

const components: [string, z.ZodType][] = [
  ["ResourceGroup", resourceGroupSchema],
  ["ResourceGroupList", RegisteredGroupList],
  ["Site", siteSchema],
  ["SiteSlot", slotSchema],
  ["SiteDeployment", deploymentSchema],
  ["SiteSettings", settingsSchema],
  ["SiteDomain", domainSchema],
  ["PostgresDatabase", postgresDatabaseSchema],
  ["MongoDatabase", mongoDatabaseSchema],
  ["RedisCache", redisCacheSchema],
  ["Bucket", bucketSchema],
  ["MeiliIndex", meiliIndexSchema],
  ["MeiliIndexSource", meiliSourceSchema],
  ["Vault", vaultSchema],
  ["VaultSecret", secretSchema],
  ["VaultKey", keySchema],
  ["ManagedIdentity", managedIdentitySchema],
  ["ServicePrincipal", servicePrincipalSchema],
  ["DnsRecord", dnsRecordSchema],
  ["Endpoint", endpointSchema],
  ["SchedulerJob", jobSchema],
  ["Scheduler", schedulerSchema],
  ["Resource", resourceSchema],
  ["ResourceList", RegisteredResourceList],
  ["ResourceReference", resourceReferenceSchema],
  ["ResourceReferenceList", RegisteredReferenceList],
  ["VaultSecretList", listResponseSchema(secretSchema)],
  ["VaultSecretVersion", secretVersionSchema],
  ["VaultSecretVersionList", RegisteredSecretVersionList],
  ["RevealedSecret", revealedSecretSchema],
  ["RewrapResult", rewrapResultSchema],
  ["PutVaultRequest", putVaultRequestSchema],
  ["SetSecretRequest", setSecretRequestSchema],
  ["UpdateSecretRequest", updateSecretRequestSchema],
  ["UpdateSecretVersionRequest", updateSecretVersionRequestSchema],
  ["RevealSecretRequest", revealSecretRequestSchema],
  ["Operation", operationSchema],
  ["Lock", lockSchema],
  ["RoleAssignment", roleAssignmentSchema],
  ["ActivityEntry", activityEntrySchema],
  ["PutResourceRequest", putResourceRequestSchema],
  ["PutGroupRequest", putGroupRequestSchema],
  ["PutLockRequest", putLockRequestSchema],
  ["WhatIfRequest", whatIfRequestSchema],
  ["WhatIfResult", whatIfResultSchema],
  ["PropertyDiff", propertyDiffSchema],
  ["AcceptedWrite", acceptedWriteSchema],
  ["OperationList", listResponseSchema(operationSchema)],
  ["LockList", z.object({ value: z.array(lockSchema) })],
  ["ActivityList", listResponseSchema(activityEntrySchema)],
  ["DeploymentFeedItem", deploymentFeedItemSchema],
  ["DeploymentFeed", listResponseSchema(deploymentFeedItemSchema)],
  ["ConsoleTicketRequest", consoleTicketRequestSchema],
  ["ConsoleTicket", consoleTicketSchema],
  ["DeploySiteRequest", deploySiteRequestSchema],
  ["SiteEnvironment", siteEnvironmentSchema],
  ["PutSiteEnvironmentRequest", putSiteEnvironmentRequestSchema],
  ["SettingsSourcePreviewRequest", settingsSourcePreviewRequestSchema],
  ["SettingsSourcePreview", settingsSourcePreviewSchema],
  ["SettingsSourceRequest", settingsSourceRequestSchema],
  ["SettingsSourceResult", settingsSourceResultSchema],
  ["SettingsSourceState", settingsSourceStateSchema],
  ["DeploySiteResponse", deploySiteResponseSchema],
  ["GithubConnection", githubConnectionSchema],
  ["GithubInstallationList", githubInstallationListSchema],
  ["GithubRepositoryList", githubRepositoryListSchema],
  ["GithubBranchList", githubBranchListSchema],
  ["GithubTree", githubTreeSchema],
  ["GithubDetect", githubDetectSchema],
  ["GithubBadgesRequest", githubBadgesRequestSchema],
  ["GithubBadgeList", githubBadgeListSchema],
  ["AccessToken", accessTokenSchema],
  ["AccessTokenList", accessTokenListSchema],
  ["CreateAccessTokenRequest", createAccessTokenRequestSchema],
  ["CreatedAccessToken", createdAccessTokenSchema],
  ["NotificationChannelList", notificationChannelListSchema],
  ["NotificationPreferences", notificationPreferencesSchema],
  [
    "PutNotificationPreferencesRequest",
    putNotificationPreferencesRequestSchema,
  ],
  ["TestNotificationRequest", testNotificationRequestSchema],
  ["TestNotificationResult", testNotificationResultSchema],
  ["NotificationHistory", notificationHistorySchema],
  ["SchedulerRunList", schedulerRunListSchema],
  ["RunJobResponse", runJobResponseSchema],
  ["SchedulerDrift", schedulerDriftSchema],
  ["SchedulerResolveRequest", schedulerResolveRequestSchema],
  ["SchedulerResolveResponse", schedulerResolveResponseSchema],
  ["SchedulerExecResponse", schedulerExecResponseSchema],
  ["DeploymentScreenshot", deploymentScreenshotSchema],
  ["SiteIcon", siteIconSchema],
  ["IconIndex", iconIndexSchema],
  ["Error", platformErrorResponseSchema],
];
for (const [id, schema] of components) registry.add(schema, { id });

const SCHEMA_REF_PREFIX = "#/components/schemas/";

function componentSchemas(): Record<string, JsonSchema> {
  const generated = z.toJSONSchema(registry, {
    io: "output",
    target: "draft-2020-12",
    uri: (id) => `${SCHEMA_REF_PREFIX}${id}`,
  });
  const schemas: Record<string, JsonSchema> = {};
  for (const [id, schema] of Object.entries(generated.schemas)) {
    // The document declares its own dialect and ids.
    const { $schema: _dialect, $id: _id, ...rest } = schema;
    schemas[id] = rest;
  }
  return schemas;
}

function ref(id: string): JsonSchema {
  return { $ref: `${SCHEMA_REF_PREFIX}${id}` };
}

function parametersOf(
  where: "path" | "query",
  schema: z.ZodObject,
): OpenApiParameter[] {
  const json = z.toJSONSchema(schema, {
    io: "input",
    target: "draft-2020-12",
    unrepresentable: "any",
  });
  const required = new Set(json.required ?? []);
  return Object.entries(json.properties ?? {}).map(([name, property]) => {
    const { $schema: _dialect, ...rest } =
      typeof property === "object" ? property : {};
    return {
      name,
      in: where,
      required: where === "path" || required.has(name),
      schema: rest,
    };
  });
}

function jsonResponse(description: string, schemaId: string) {
  return {
    description,
    content: { "application/json": { schema: ref(schemaId) } },
  };
}

const errorResponses = {
  "401": jsonResponse("Not signed in", "Error"),
  "403": jsonResponse("Not a superuser", "Error"),
  "404": jsonResponse("No such group or resource", "Error"),
};

function operation(
  input: Pick<OpenApiOperation, "operationId" | "summary" | "parameters"> & {
    ok: Record<string, unknown>;
    tag?: string;
    requestSchemaId?: string;
    extraResponses?: Record<string, unknown>;
  },
): OpenApiOperation {
  return {
    operationId: input.operationId,
    summary: input.summary,
    tags: [input.tag ?? "Resource Manager"],
    parameters: input.parameters,
    ...(input.requestSchemaId === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: ref(input.requestSchemaId) },
            },
          },
        }),
    responses: {
      "200": input.ok,
      ...input.extraResponses,
      ...errorResponses,
    },
    security: [{ bearerAuth: [] }],
  };
}

const RESOURCE_PATH =
  "/resourceGroups/{group}/providers/{provider}/{type}/{name}";

const VAULT_PATH =
  "/resourceGroups/{group}/providers/Deniz.KeyVault/vaults/{vault}";
const SECRET_PATH = `${VAULT_PATH}/secrets/{secret}`;
const KEY_VAULT_TAG = "Key Vault";

function vaultPaths(): PlatformOpenApiDocument["paths"] {
  const vaultParameters = parametersOf("path", vaultParamsSchema);
  const secretParameters = parametersOf("path", secretParamsSchema);
  const versionParameters = parametersOf("path", secretVersionParamsSchema);
  const secretOk = {
    ...jsonResponse("The secret, without its value", "VaultSecret"),
    headers: { ETag: { schema: { type: "string" } } },
  };
  const vaultErrors = {
    "409": jsonResponse("ETag mismatch or disabled secret", "Error"),
    "503": jsonResponse("The KMS root key is not available", "Error"),
  };
  const created = {
    "201": { description: "Created" },
    ...vaultErrors,
  };
  return {
    [VAULT_PATH]: {
      put: operation({
        operationId: "putVault",
        summary: "Create a vault or update its tags and properties",
        tag: KEY_VAULT_TAG,
        parameters: vaultParameters,
        requestSchemaId: "PutVaultRequest",
        ok: jsonResponse("The vault", "Vault"),
        extraResponses: created,
      }),
    },
    [`${VAULT_PATH}/rewrap`]: {
      post: operation({
        operationId: "rewrapVault",
        summary: "Wrap the vault key under the newest KMS root key version",
        tag: KEY_VAULT_TAG,
        parameters: vaultParameters,
        ok: jsonResponse("The wrapping key now in use", "RewrapResult"),
        extraResponses: vaultErrors,
      }),
    },
    [`${VAULT_PATH}/secrets`]: {
      get: operation({
        operationId: "listVaultSecrets",
        summary: "List the secrets in a vault, without values",
        tag: KEY_VAULT_TAG,
        parameters: [
          ...vaultParameters,
          ...parametersOf("query", listQuerySchema),
        ],
        ok: jsonResponse("Secrets ordered by name", "VaultSecretList"),
      }),
    },
    [SECRET_PATH]: {
      put: operation({
        operationId: "setVaultSecret",
        summary: "Create a secret, or add a version to an existing one",
        tag: KEY_VAULT_TAG,
        parameters: secretParameters,
        requestSchemaId: "SetSecretRequest",
        ok: secretOk,
        extraResponses: created,
      }),
      patch: operation({
        operationId: "updateVaultSecret",
        summary: "Update secret metadata; honours If-Match",
        tag: KEY_VAULT_TAG,
        parameters: secretParameters,
        requestSchemaId: "UpdateSecretRequest",
        ok: secretOk,
        extraResponses: vaultErrors,
      }),
      delete: operation({
        operationId: "deleteVaultSecret",
        summary: "Soft-delete a secret; versions are retained",
        tag: KEY_VAULT_TAG,
        parameters: secretParameters,
        ok: { description: "Deleted" },
      }),
    },
    [`${SECRET_PATH}/versions`]: {
      get: operation({
        operationId: "listVaultSecretVersions",
        summary: "List a secret's versions, without values",
        tag: KEY_VAULT_TAG,
        parameters: secretParameters,
        ok: jsonResponse("Versions, newest first", "VaultSecretVersionList"),
      }),
    },
    [`${SECRET_PATH}/versions/{version}`]: {
      patch: operation({
        operationId: "updateVaultSecretVersion",
        summary: "Enable or disable one version",
        tag: KEY_VAULT_TAG,
        parameters: versionParameters,
        requestSchemaId: "UpdateSecretVersionRequest",
        ok: jsonResponse("The version", "VaultSecretVersion"),
        extraResponses: vaultErrors,
      }),
    },
    [`${SECRET_PATH}/reveal`]: {
      post: operation({
        operationId: "revealVaultSecret",
        summary: "Return a secret value; every call is audited",
        tag: KEY_VAULT_TAG,
        parameters: secretParameters,
        requestSchemaId: "RevealSecretRequest",
        ok: jsonResponse("The value", "RevealedSecret"),
        extraResponses: vaultErrors,
      }),
    },
  };
}

const WRITES_TAG = "Writes";
const LOCKS_TAG = "Locks";
const OPERATIONS_TAG = "Operations";
const ACTIVITY_TAG = "Activity";
const GROUP_PATH = "/resourceGroups/{group}";

const IF_MATCH_NOTE =
  "Honours If-Match (409 ETAG_MISMATCH when stale); refused with 409 RESOURCE_LOCKED under a lock";

type PathItem = Partial<Record<HttpMethod, OpenApiOperation>>;

const SITE_PATH = "/resourceGroups/{group}/providers/Deniz.Web/sites/{name}";
const JOB_PATH =
  "/resourceGroups/{group}/providers/Deniz.Scheduler/jobs/{name}";
const SCHEDULER_TAG = "Scheduler";
const RUNTIME_TAG = "Site runtime";

function eventStream(description: string) {
  return {
    description,
    content: { "text/event-stream": { schema: { type: "string" } } },
  };
}

function imageResponse(description: string, mediaType = "image/webp") {
  return {
    description,
    content: {
      [mediaType]: { schema: { type: "string", format: "binary" } },
    },
  };
}

/** The socket answers 101, never 200, so the shared response map does not fit. */
function consoleSocketOperation(
  parameters: OpenApiOperation["parameters"],
): OpenApiOperation {
  const base = operation({
    operationId: "openSiteConsole",
    summary:
      "WebSocket shell in the site's running container. Authenticate with the subprotocols [platform-console.v1, ticket.<ticket>] from createSiteConsoleTicket and a trusted Origin; never a ticket in the URL",
    tag: RUNTIME_TAG,
    parameters,
    ok: { description: "unused" },
  });
  const { "200": _ok, ...responses } = base.responses;
  return {
    ...base,
    responses: {
      "101": { description: "Switching to the console WebSocket" },
      ...responses,
      "401": jsonResponse("Missing, invalid, expired or used ticket", "Error"),
      "403": jsonResponse("Untrusted or missing Origin", "Error"),
      "429": jsonResponse("Too many open console sessions", "Error"),
    },
  };
}

function schedulerPaths(): PlatformOpenApiDocument["paths"] {
  const jobParameters = parametersOf("path", schedulerJobParamsSchema);
  const encodedId: OpenApiParameter = {
    name: "encodedId",
    in: "path",
    required: true,
    schema: { type: "string" },
  };
  const internalBearer = [{ bearerAuth: [] }];
  const internal = (
    input: Parameters<typeof operation>[0],
  ): OpenApiOperation => ({
    ...operation(input),
    security: internalBearer,
  });
  const unavailable = {
    "502": jsonResponse("Picron could not be reached", "Error"),
    "503": jsonResponse("The scheduler is not configured", "Error"),
  };
  return {
    "/scheduler/drift": {
      get: operation({
        operationId: "getSchedulerDrift",
        summary:
          "Compare picron's resolver jobs with the registry. Reports only; nothing is adopted or deleted",
        tag: SCHEDULER_TAG,
        parameters: [],
        ok: jsonResponse("The differences", "SchedulerDrift"),
        extraResponses: unavailable,
      }),
    },
    [`${JOB_PATH}/runs`]: {
      get: operation({
        operationId: "listJobRuns",
        summary: "Picron's run history of the job, newest first",
        tag: SCHEDULER_TAG,
        parameters: [
          ...jobParameters,
          ...parametersOf("query", schedulerRunsQuerySchema),
        ],
        ok: jsonResponse("Runs", "SchedulerRunList"),
        extraResponses: unavailable,
      }),
    },
    [`${JOB_PATH}/run`]: {
      post: operation({
        operationId: "runJob",
        summary:
          "Run the job now, outside its schedule. started is false, not an error, when concurrency is skip and a run is already in flight",
        tag: SCHEDULER_TAG,
        parameters: jobParameters,
        ok: jsonResponse("The run was triggered or skipped", "RunJobResponse"),
        extraResponses: {
          "409": jsonResponse("JOB_DISABLED", "Error"),
          ...unavailable,
        },
      }),
    },
    [`${SCHEDULER_INTERNAL_PREFIX}/jobs/{encodedId}/resolve`]: {
      post: internal({
        operationId: "resolveSchedulerJob",
        summary:
          "Picron only: what to send for this run. The bearer must be the scheduler service client; every other caller gets 403",
        tag: SCHEDULER_TAG,
        parameters: [encodedId],
        requestSchemaId: "SchedulerResolveRequest",
        ok: jsonResponse("The request to fire", "SchedulerResolveResponse"),
        extraResponses: {
          "409": jsonResponse("The job is disabled or deleted", "Error"),
          "424": jsonResponse(
            "target_unavailable: the site has no healthy deployment",
            "Error",
          ),
          "503": jsonResponse("The scheduler is not configured", "Error"),
        },
      }),
    },
    [`${SCHEDULER_INTERNAL_PREFIX}/jobs/{encodedId}/exec`]: {
      post: internal({
        operationId: "execSchedulerJob",
        summary:
          "Picron only: run the job's command in the slot's container. The bearer is the 60-second, single-use ticket from resolve. Non-zero exit answers 500",
        tag: SCHEDULER_TAG,
        parameters: [encodedId],
        ok: jsonResponse("The command exited 0", "SchedulerExecResponse"),
        extraResponses: {
          "500": jsonResponse(
            "The command exited non-zero; the body is the exec answer",
            "SchedulerExecResponse",
          ),
          "504": jsonResponse(
            "The command hit timeoutMs; the body is the exec answer",
            "SchedulerExecResponse",
          ),
        },
      }),
    },
  };
}

/**
 * Registered before the generic resource paths: `console/tickets` has the shape
 * of a child resource and must never be read as one.
 */
function consolePaths(): PlatformOpenApiDocument["paths"] {
  const siteParameters = parametersOf("path", resourceParamsSchema).filter(
    (parameter) => !["provider", "type"].includes(parameter.name),
  );
  const siteEnvironmentParameters = parametersOf(
    "path",
    siteEnvironmentParamsSchema,
  ).filter((parameter) => !["provider", "type"].includes(parameter.name));
  const deploymentParameters = parametersOf(
    "path",
    siteDeploymentParamsSchema,
  ).filter((parameter) => !["provider", "type"].includes(parameter.name));
  const unavailable = {
    "409": jsonResponse("The site has no running container", "Error"),
    "502": jsonResponse("The deploy agent could not be reached", "Error"),
  };
  return {
    [`${SITE_PATH}/console/tickets`]: {
      post: operation({
        operationId: "createSiteConsoleTicket",
        summary:
          "Mint a 30-second, single-use ticket for a shell in the site's running container. Open the returned wsUrl with subprotocols [platform-console.v1, ticket.<ticket>]; binary frames are terminal bytes, text frames are JSON control frames {t: resize|ping|pong|ready|exit|error}",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        requestSchemaId: "ConsoleTicketRequest",
        ok: jsonResponse("The ticket", "ConsoleTicket"),
        extraResponses: {
          "429": jsonResponse("Too many open console sessions", "Error"),
          ...unavailable,
        },
      }),
    },
    [`${SITE_PATH}/console`]: {
      get: consoleSocketOperation(siteParameters),
    },
    [`${SITE_PATH}/deploy`]: {
      post: operation({
        operationId: "deploySite",
        summary:
          "Queue a deployment of the head of a ref, the production branch by default; 409 TARGET_PAUSED while the site is paused",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        requestSchemaId: "DeploySiteRequest",
        ok: jsonResponse("The queued deployment", "DeploySiteResponse"),
        extraResponses: {
          "400": jsonResponse(
            "GIT_SHA_REQUIRED: the ref cannot be resolved",
            "Error",
          ),
          "409": jsonResponse("TARGET_PAUSED", "Error"),
          "502": jsonResponse("GITHUB_ERROR: GitHub refused the ref", "Error"),
          "503": jsonResponse("The deploy agent is not configured", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/environments/{environment}`]: {
      get: operation({
        operationId: "getSiteEnvironment",
        summary: "One environment of the site",
        tag: RUNTIME_TAG,
        parameters: siteEnvironmentParameters,
        ok: jsonResponse("The environment", "SiteEnvironment"),
      }),
      put: operation({
        operationId: "putSiteEnvironment",
        summary:
          "Create or change an isolated environment: it reads only settings and variables that name it",
        tag: RUNTIME_TAG,
        parameters: siteEnvironmentParameters,
        requestSchemaId: "PutSiteEnvironmentRequest",
        ok: jsonResponse("The environment", "SiteEnvironment"),
        extraResponses: {
          "409": jsonResponse(
            "ENVIRONMENT_NOT_ISOLATED: one of this name shares the site's settings",
            "Error",
          ),
          "503": jsonResponse("The deploy agent is not configured", "Error"),
        },
      }),
      delete: operation({
        operationId: "deleteSiteEnvironment",
        summary: "Stop and delete an isolated environment",
        tag: RUNTIME_TAG,
        parameters: siteEnvironmentParameters,
        ok: jsonResponse("The environment as it was", "SiteEnvironment"),
        extraResponses: {
          "409": jsonResponse("ENVIRONMENT_NOT_ISOLATED", "Error"),
          "503": jsonResponse("The deploy agent is not configured", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/settingsSource`]: {
      get: operation({
        operationId: "getSiteSettingsSource",
        summary: "What the site's environment is resolved from",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        ok: jsonResponse("The source", "SettingsSourceState"),
      }),
      put: operation({
        operationId: "setSiteSettingsSource",
        summary:
          "Switch the source; refused unless every difference is accepted",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        requestSchemaId: "SettingsSourceRequest",
        ok: jsonResponse("The comparison switched on", "SettingsSourceResult"),
        extraResponses: {
          "409": jsonResponse(
            "SETTINGS_SOURCE_DIFFERS, SETTINGS_SOURCE_UNRESOLVABLE, SETTINGS_SOURCE_CHANGED or a lock",
            "Error",
          ),
          "503": jsonResponse("The deploy agent is not configured", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/settingsSource/preview`]: {
      post: operation({
        operationId: "previewSiteSettingsSource",
        summary:
          "Compare what each source would give every environment, by key name",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        requestSchemaId: "SettingsSourcePreviewRequest",
        ok: jsonResponse("The comparison", "SettingsSourcePreview"),
        extraResponses: {
          "503": jsonResponse("The deploy agent is not configured", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/runtimeLogs`]: {
      get: operation({
        operationId: "streamSiteRuntimeLogs",
        summary:
          "Live stdout and stderr of the site's running container as server-sent events",
        tag: RUNTIME_TAG,
        parameters: [
          ...siteParameters,
          ...parametersOf("query", runtimeLogsQuerySchema),
        ],
        ok: eventStream("log events, then an end event"),
        extraResponses: unavailable,
      }),
    },
    [`${SITE_PATH}/screenshot`]: {
      get: operation({
        operationId: "getSiteScreenshot",
        summary:
          "The current production deployment's screenshot as image/webp, with an ETag and a short cache",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        ok: imageResponse("The screenshot"),
        extraResponses: { "304": { description: "Not modified" } },
      }),
    },
    [`${SITE_PATH}/deployments/{deploymentId}/screenshot`]: {
      get: operation({
        operationId: "getSiteDeploymentScreenshot",
        summary: "One deployment's screenshot as image/webp, immutable",
        tag: RUNTIME_TAG,
        parameters: deploymentParameters,
        ok: imageResponse("The screenshot"),
      }),
      post: operation({
        operationId: "captureSiteDeploymentScreenshot",
        summary:
          "Capture the deployment's public page again through apps/browser and replace the stored image. Only a ready deployment can be captured",
        tag: RUNTIME_TAG,
        parameters: deploymentParameters,
        ok: jsonResponse("The new screenshot", "DeploymentScreenshot"),
        extraResponses: {
          "409": jsonResponse("The deployment is not ready", "Error"),
          "502": jsonResponse(
            "The browser could not capture the page",
            "Error",
          ),
          "503": jsonResponse("Screenshots are not configured", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/icon`]: {
      get: operation({
        operationId: "getSiteIcon",
        summary:
          "The site's stored favicon in the content type it was fetched as, with an ETag and a one-hour private cache. 404 ICON_NOT_FOUND until one is stored",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        ok: imageResponse("The icon", "image/*"),
        extraResponses: { "304": { description: "Not modified" } },
      }),
      post: operation({
        operationId: "refreshSiteIcon",
        summary:
          "Fetch the icon from the site's public page again and replace the stored one. 502 ICON_FETCH_FAILED when the page links none that can be fetched",
        tag: RUNTIME_TAG,
        parameters: siteParameters,
        ok: jsonResponse("The stored icon", "SiteIcon"),
        extraResponses: {
          "409": jsonResponse(
            "The site has no hostname to fetch from",
            "Error",
          ),
          "502": jsonResponse("No icon could be fetched", "Error"),
          "503": jsonResponse("This host does not fetch site icons", "Error"),
        },
      }),
    },
    [`${SITE_PATH}/deployments/{deploymentId}/buildLogs`]: {
      get: operation({
        operationId: "streamSiteDeploymentBuildLogs",
        summary:
          "The build log of one deployment, replayed from its first line and tailed while it is open, as server-sent events",
        tag: RUNTIME_TAG,
        parameters: parametersOf("path", siteDeploymentParamsSchema).filter(
          (parameter) => !["provider", "type"].includes(parameter.name),
        ),
        ok: eventStream("line events, then an end event"),
        extraResponses: { "502": unavailable["502"] },
      }),
    },
  };
}

const GITHUB_TAG = "GitHub";
const REPOSITORY_PATH = "/github/repositories/{owner}/{repo}";

/** Registered before the generic paths; `github` is not a resource group. */
function githubPaths(): PlatformOpenApiDocument["paths"] {
  const repositoryParameters = parametersOf(
    "path",
    githubRepositoryParamsSchema,
  );
  const unavailable = {
    "503": jsonResponse(
      "GITHUB_NOT_CONFIGURED: the API has no GitHub App",
      "Error",
    ),
  };
  const upstream = {
    ...unavailable,
    "502": jsonResponse("GitHub answered with an error", "Error"),
  };
  return {
    "/github/connection": {
      get: operation({
        operationId: "getGithubConnection",
        summary:
          "The GitHub App's install link and the installations the API knows of",
        tag: GITHUB_TAG,
        parameters: [],
        ok: jsonResponse("The connection", "GithubConnection"),
      }),
    },
    "/github/installations/sync": {
      post: operation({
        operationId: "syncGithubInstallations",
        summary: "Rebuild the installation list from what GitHub reports",
        tag: GITHUB_TAG,
        parameters: [],
        ok: jsonResponse("The installations", "GithubInstallationList"),
        extraResponses: upstream,
      }),
    },
    "/github/repositories": {
      get: operation({
        operationId: "listGithubRepositories",
        summary:
          "Repositories every live installation exposes, newest push first, with the sites already built from each",
        tag: GITHUB_TAG,
        parameters: [],
        ok: jsonResponse("The repositories", "GithubRepositoryList"),
        extraResponses: unavailable,
      }),
    },
    [`${REPOSITORY_PATH}/branches`]: {
      get: operation({
        operationId: "listGithubBranches",
        summary: "Branches of a repository",
        tag: GITHUB_TAG,
        parameters: repositoryParameters,
        ok: jsonResponse("The branches", "GithubBranchList"),
        extraResponses: upstream,
      }),
    },
    [`${REPOSITORY_PATH}/tree`]: {
      get: operation({
        operationId: "getGithubTree",
        summary: "One directory of a repository, directories first",
        tag: GITHUB_TAG,
        parameters: [
          ...repositoryParameters,
          ...parametersOf("query", githubTreeQuerySchema),
        ],
        ok: jsonResponse("The entries", "GithubTree"),
        extraResponses: upstream,
      }),
    },
    [`${REPOSITORY_PATH}/detect`]: {
      get: operation({
        operationId: "detectGithubRepository",
        summary:
          "The build configuration detected for a directory of a repository, the framework presets and the workspace layout",
        tag: GITHUB_TAG,
        parameters: [
          ...repositoryParameters,
          ...parametersOf("query", githubDetectQuerySchema),
        ],
        ok: jsonResponse("The detection", "GithubDetect"),
        extraResponses: upstream,
      }),
    },
    "/github/badges": {
      post: operation({
        operationId: "getGithubBadges",
        summary:
          "Framework badges for the repositories on screen; one the App cannot see answers a null badge",
        tag: GITHUB_TAG,
        parameters: [],
        requestSchemaId: "GithubBadgesRequest",
        ok: jsonResponse("The badges", "GithubBadgeList"),
        extraResponses: unavailable,
      }),
    },
  };
}

function mergePaths(
  base: PlatformOpenApiDocument["paths"],
  extra: PlatformOpenApiDocument["paths"],
): PlatformOpenApiDocument["paths"] {
  const merged = { ...base };
  for (const [path, item] of Object.entries(extra)) {
    merged[path] = { ...merged[path], ...item };
  }
  return merged;
}

function lockPaths(
  parameters: OpenApiParameter[],
  levelParameters: OpenApiParameter[],
  suffix: string,
): { list: PathItem; item: PathItem } {
  return {
    list: {
      get: operation({
        operationId: `list${suffix}Locks`,
        summary: "Locks held directly on this scope",
        tag: LOCKS_TAG,
        parameters,
        ok: jsonResponse("Locks", "LockList"),
      }),
    },
    item: {
      put: operation({
        operationId: `put${suffix}Lock`,
        summary:
          "Hold a lock at this scope; repeating a level updates its notes",
        tag: LOCKS_TAG,
        parameters: levelParameters,
        requestSchemaId: "PutLockRequest",
        ok: jsonResponse("The lock", "Lock"),
        extraResponses: { "201": { description: "Created" } },
      }),
      delete: operation({
        operationId: `delete${suffix}Lock`,
        summary: "Remove a lock",
        tag: LOCKS_TAG,
        parameters: levelParameters,
        ok: { description: "Removed" },
        extraResponses: { "204": { description: "Removed" } },
      }),
    },
  };
}

const ACCESS_TOKENS_TAG = "Access tokens";
const NOTIFICATIONS_TAG = "Notifications";

function accessTokenPaths(): PlatformOpenApiDocument["paths"] {
  const humanOnly = {
    "403": jsonResponse(
      "Not a superuser, or the caller authenticated with a token: SESSION_REQUIRED",
      "Error",
    ),
  };
  return {
    "/accessTokens": {
      get: operation({
        operationId: "listAccessTokens",
        summary:
          "The signed-in owner's unrevoked personal access tokens; only the prefix of a secret is listed",
        tag: ACCESS_TOKENS_TAG,
        parameters: [],
        ok: jsonResponse("Access tokens", "AccessTokenList"),
        extraResponses: humanOnly,
      }),
      post: operation({
        operationId: "createAccessToken",
        summary:
          "Mint a dzp_ token. The secret is returned once, here; a read token can only make safe-method requests",
        tag: ACCESS_TOKENS_TAG,
        parameters: [],
        requestSchemaId: "CreateAccessTokenRequest",
        ok: jsonResponse("The token and its secret", "CreatedAccessToken"),
        extraResponses: {
          "201": jsonResponse("Created", "CreatedAccessToken"),
          ...humanOnly,
        },
      }),
    },
    "/accessTokens/{id}": {
      delete: operation({
        operationId: "revokeAccessToken",
        summary:
          "Revoke a token; 404 ACCESS_TOKEN_NOT_FOUND when unknown or already revoked",
        tag: ACCESS_TOKENS_TAG,
        parameters: parametersOf("path", accessTokenParamsSchema),
        ok: { description: "Revoked" },
        extraResponses: { "204": { description: "Revoked" }, ...humanOnly },
      }),
    },
  };
}

function notificationPaths(): PlatformOpenApiDocument["paths"] {
  return {
    "/notifications/channels": {
      get: operation({
        operationId: "listNotificationChannels",
        summary:
          "Each channel, whether it is configured and its redacted target",
        tag: NOTIFICATIONS_TAG,
        parameters: [],
        ok: jsonResponse("Channels", "NotificationChannelList"),
        extraResponses: {
          "503": jsonResponse("NOTIFICATIONS_NOT_CONFIGURED", "Error"),
        },
      }),
    },
    "/notifications/preferences": {
      get: operation({
        operationId: "getNotificationPreferences",
        summary:
          "Every notification type against every channel; a pair never set is enabled",
        tag: NOTIFICATIONS_TAG,
        parameters: [],
        ok: jsonResponse("The matrix", "NotificationPreferences"),
      }),
      put: operation({
        operationId: "putNotificationPreferences",
        summary:
          "Set the named type and channel pairs, leaving the rest as they are; answers the full matrix",
        tag: NOTIFICATIONS_TAG,
        parameters: [],
        requestSchemaId: "PutNotificationPreferencesRequest",
        ok: jsonResponse("The matrix", "NotificationPreferences"),
      }),
    },
    "/notifications/test": {
      post: operation({
        operationId: "testNotificationChannel",
        summary:
          "Send a test message to one channel, ignoring the matrix and the cooldown",
        tag: NOTIFICATIONS_TAG,
        parameters: [],
        requestSchemaId: "TestNotificationRequest",
        ok: jsonResponse("The delivery", "TestNotificationResult"),
        extraResponses: {
          "409": jsonResponse("CHANNEL_NOT_CONFIGURED", "Error"),
        },
      }),
    },
    "/notifications/history": {
      get: operation({
        operationId: "listNotificationHistory",
        summary: "Recent notification events, most recently seen first",
        tag: NOTIFICATIONS_TAG,
        parameters: parametersOf("query", notificationHistoryQuerySchema),
        ok: jsonResponse("Events", "NotificationHistory"),
      }),
    },
  };
}

function writePaths(): PlatformOpenApiDocument["paths"] {
  const groupParameters = parametersOf("path", groupParamsSchema);
  const topParameters = parametersOf("path", resourceParamsSchema);
  const childParameters = parametersOf("path", childResourceParamsSchema);
  const resourceOk = {
    ...jsonResponse("The resource", "Resource"),
    headers: { ETag: { schema: { type: "string" } } },
  };
  const accepted = {
    "202": {
      description:
        "Accepted: poll the Operation-Location header until the operation settles",
      headers: {
        "Operation-Location": { schema: { type: "string" } },
        "Retry-After": { schema: { type: "integer" } },
      },
      content: { "application/json": { schema: ref("AcceptedWrite") } },
    },
  };
  const writeErrors = {
    "400": jsonResponse(
      "Invalid body, property, caller or confirmation: INVALID_PROPERTIES, UNKNOWN_PROPERTY, READ_ONLY_PROPERTY, IMMUTABLE_PROPERTY, CONFIRMATION_REQUIRED, CONFIRMATION_MISMATCH, or WRITE_NOT_SUPPORTED for a type with no writable provider (Deniz.Web slots and deployments, Deniz.Search sources, and a settings document that is not default, production, preview or an environment of the site)",
      "Error",
    ),
    "409": jsonResponse(
      "ETAG_MISMATCH, RESOURCE_LOCKED, OPERATION_IN_PROGRESS, RESOURCE_EXISTS, PHYSICAL_NAME_TAKEN, RESOURCE_REFERENCED, RESOURCE_CONNECTED, DOMAIN_GENERATED or SETTINGS_IN_USE",
      "Error",
    ),
  };
  const confirm = parametersOf("query", confirmQuerySchema);

  const resourceWrites = (
    parameters: OpenApiParameter[],
    suffix: string,
  ): PathItem => ({
    put: operation({
      operationId: `put${suffix}`,
      summary:
        "Create or replace; Deniz.Data, Deniz.Search and site or domain creates and site deletes answer 202, other writes complete inline. A site create may carry settings, stored before its first deployment is queued; any other write carrying settings is refused with SETTINGS_ON_UPDATE or SETTINGS_NOT_SUPPORTED",
      tag: WRITES_TAG,
      parameters,
      requestSchemaId: "PutResourceRequest",
      ok: resourceOk,
      extraResponses: {
        "201": { description: "Created" },
        ...accepted,
        ...writeErrors,
      },
    }),
    patch: operation({
      operationId: `patch${suffix}`,
      summary: `Merge properties and replace tags; needs If-Match. ${IF_MATCH_NOTE}`,
      tag: WRITES_TAG,
      parameters,
      requestSchemaId: "PutResourceRequest",
      ok: resourceOk,
      extraResponses: { ...accepted, ...writeErrors },
    }),
    delete: operation({
      operationId: `delete${suffix}`,
      summary:
        "Delete; a data resource is soft-deleted for 14 days, a site or search key is deleted outright; each needs ?confirm=<name>. Buckets, domains and settings delete without confirmation",
      tag: WRITES_TAG,
      parameters: [...parameters, ...confirm],
      ok: { description: "Deleted" },
      extraResponses: {
        "204": { description: "Deleted" },
        ...accepted,
        ...writeErrors,
      },
    }),
  });

  const groupLocks = lockPaths(
    groupParameters,
    parametersOf("path", groupLockParamsSchema),
    "Group",
  );
  const resourceLocks = lockPaths(
    topParameters,
    parametersOf("path", resourceLockParamsSchema),
    "Resource",
  );
  const childLocks = lockPaths(
    childParameters,
    parametersOf("path", childResourceLockParamsSchema),
    "ChildResource",
  );
  const activityQuery = parametersOf("query", resourceActivityQuerySchema);

  return {
    [GROUP_PATH]: {
      put: operation({
        operationId: "putResourceGroup",
        summary: "Create a group or replace its tags",
        tag: WRITES_TAG,
        parameters: groupParameters,
        requestSchemaId: "PutGroupRequest",
        ok: jsonResponse("The group", "ResourceGroup"),
        extraResponses: { "201": { description: "Created" }, ...writeErrors },
      }),
      patch: operation({
        operationId: "patchResourceGroup",
        summary: `Replace tags; needs If-Match. ${IF_MATCH_NOTE}`,
        tag: WRITES_TAG,
        parameters: groupParameters,
        requestSchemaId: "PutGroupRequest",
        ok: jsonResponse("The group", "ResourceGroup"),
        extraResponses: writeErrors,
      }),
      delete: operation({
        operationId: "deleteResourceGroup",
        summary: "Delete an empty group (409 GROUP_NOT_EMPTY otherwise)",
        tag: WRITES_TAG,
        parameters: groupParameters,
        ok: { description: "Deleted" },
        extraResponses: { "204": { description: "Deleted" }, ...writeErrors },
      }),
    },
    [`${GROUP_PATH}/whatIf`]: {
      post: operation({
        operationId: "whatIfResourceGroup",
        summary: "Plan a set of writes without applying any of them",
        tag: WRITES_TAG,
        parameters: groupParameters,
        requestSchemaId: "WhatIfRequest",
        ok: jsonResponse("The planned changes", "WhatIfResult"),
      }),
    },
    [`${GROUP_PATH}/locks`]: groupLocks.list,
    [`${GROUP_PATH}/locks/{level}`]: groupLocks.item,
    [`${GROUP_PATH}/activity`]: {
      get: operation({
        operationId: "listGroupActivity",
        summary: "Every write in a group, newest first",
        tag: ACTIVITY_TAG,
        parameters: [
          ...groupParameters,
          ...parametersOf("query", groupActivityQuerySchema),
        ],
        ok: jsonResponse("Activity", "ActivityList"),
      }),
    },
    "/activity": {
      get: operation({
        operationId: "listActivity",
        summary: "Every write across all groups, newest first",
        tag: ACTIVITY_TAG,
        parameters: parametersOf("query", activityQuerySchema),
        ok: jsonResponse("Activity", "ActivityList"),
      }),
    },
    "/deployments": {
      get: operation({
        operationId: "listDeployments",
        summary: "Deploy runs of every site, newest first",
        tag: ACTIVITY_TAG,
        parameters: parametersOf("query", deploymentFeedQuerySchema),
        ok: jsonResponse("Deployments", "DeploymentFeed"),
      }),
    },
    "/deployments/{deploymentId}": {
      get: operation({
        operationId: "getDeployment",
        summary:
          "One deploy run as the feed lists it; 404 DEPLOYMENT_NOT_FOUND when it does not exist or its target has no site",
        tag: ACTIVITY_TAG,
        parameters: parametersOf("path", deploymentParamsSchema),
        ok: jsonResponse("Deployment", "DeploymentFeedItem"),
      }),
    },
    "/icons": {
      get: operation({
        operationId: "listIcons",
        summary:
          "Which sites and groups have an icon, so a client requests only icons that exist",
        tag: ACTIVITY_TAG,
        parameters: [],
        ok: jsonResponse("Icon index", "IconIndex"),
      }),
    },
    "/resourceGroups/{group}/icon": {
      get: operation({
        operationId: "getResourceGroupIcon",
        summary:
          "The group's icon: the site named like the group's product tag, else the site with the most recent ready production deployment that has one. 404 ICON_NOT_FOUND when none",
        tag: ACTIVITY_TAG,
        parameters: parametersOf("path", groupParamsSchema),
        ok: imageResponse("The icon", "image/*"),
        extraResponses: { "304": { description: "Not modified" } },
      }),
    },
    "/operations": {
      get: operation({
        operationId: "listOperations",
        summary: "Operations, newest first",
        tag: OPERATIONS_TAG,
        parameters: parametersOf("query", operationListQuerySchema),
        ok: jsonResponse("Operations", "OperationList"),
      }),
    },
    "/operations/{operationId}": {
      get: operation({
        operationId: "getOperation",
        summary:
          "Poll an operation: Accepted, Running, Succeeded, Failed or Canceled",
        tag: OPERATIONS_TAG,
        parameters: parametersOf("path", operationParamsSchema),
        ok: jsonResponse("The operation", "Operation"),
      }),
    },
    [`${RESOURCE_PATH}/locks`]: resourceLocks.list,
    [`${RESOURCE_PATH}/locks/{level}`]: resourceLocks.item,
    [`${RESOURCE_PATH}/{childType}/{childName}/locks`]: childLocks.list,
    [`${RESOURCE_PATH}/{childType}/{childName}/locks/{level}`]: childLocks.item,
    [`${RESOURCE_PATH}/activity`]: {
      get: operation({
        operationId: "listResourceActivity",
        summary: "Writes to a resource and everything beneath it",
        tag: ACTIVITY_TAG,
        parameters: [...topParameters, ...activityQuery],
        ok: jsonResponse("Activity", "ActivityList"),
      }),
    },
    [`${RESOURCE_PATH}/{childType}/{childName}/activity`]: {
      get: operation({
        operationId: "listChildResourceActivity",
        summary: "Writes to a child resource",
        tag: ACTIVITY_TAG,
        parameters: [...childParameters, ...activityQuery],
        ok: jsonResponse("Activity", "ActivityList"),
      }),
    },
    [`${RESOURCE_PATH}/recover`]: {
      post: operation({
        operationId: "recoverResource",
        summary: "Bring a soft-deleted resource back",
        tag: WRITES_TAG,
        parameters: topParameters,
        ok: resourceOk,
        extraResponses: writeErrors,
      }),
    },
    [`${RESOURCE_PATH}/purge`]: {
      post: operation({
        operationId: "purgeResource",
        summary:
          "Destroy a soft-deleted data resource; needs ?confirm=<name>. Answers 202",
        tag: WRITES_TAG,
        parameters: [...topParameters, ...confirm],
        ok: { description: "Purged" },
        extraResponses: { ...accepted, ...writeErrors },
      }),
    },
    [RESOURCE_PATH]: resourceWrites(topParameters, "Resource"),
    [`${RESOURCE_PATH}/{childType}/{childName}`]: resourceWrites(
      childParameters,
      "ChildResource",
    ),
  };
}

export function buildPlatformOpenApiDocument(
  version: string = PLATFORM_OPENAPI_VERSION,
): PlatformOpenApiDocument {
  const resourceParameters = parametersOf("path", resourceParamsSchema);
  const resourceOk = {
    ...jsonResponse("The resource", "Resource"),
    headers: { ETag: { schema: { type: "string" } } },
  };

  return {
    openapi: "3.1.0",
    info: { title: "Deniz Platform Resource Manager", version },
    servers: [{ url: PLATFORM_API_PREFIX }],
    security: [{ bearerAuth: [] }],
    paths: mergePaths(
      {
        "/resourceGroups": {
          get: operation({
            operationId: "listResourceGroups",
            summary: "List resource groups",
            parameters: parametersOf("query", listQuerySchema),
            ok: jsonResponse(
              "Resource groups ordered by name",
              "ResourceGroupList",
            ),
          }),
        },
        "/resourceGroups/{group}": {
          get: operation({
            operationId: "getResourceGroup",
            summary: "Get a resource group",
            parameters: parametersOf("path", groupParamsSchema),
            ok: jsonResponse("The group", "ResourceGroup"),
          }),
        },
        "/resources": {
          get: operation({
            operationId: "listAllResources",
            summary:
              "Resources across every group, most recently modified first",
            parameters: parametersOf("query", allResourcesQuerySchema),
            ok: jsonResponse("Resources", "ResourceList"),
          }),
        },
        "/resourceGroups/{group}/references": {
          get: operation({
            operationId: "listGroupReferences",
            summary:
              "Every reference edge with an end in the group, cross-group edges included",
            parameters: parametersOf("path", groupParamsSchema),
            ok: jsonResponse("References", "ResourceReferenceList"),
          }),
        },
        "/resourceGroups/{group}/resources": {
          get: operation({
            operationId: "listResources",
            summary: "List the resources in a group",
            parameters: [
              ...parametersOf("path", groupParamsSchema),
              ...parametersOf("query", resourceListQuerySchema),
            ],
            ok: jsonResponse("Resources ordered by id", "ResourceList"),
          }),
        },
        [RESOURCE_PATH]: {
          get: operation({
            operationId: "getResource",
            summary: "Get a top-level resource",
            parameters: resourceParameters,
            ok: resourceOk,
          }),
        },
        [`${RESOURCE_PATH}/{childType}/{childName}`]: {
          get: operation({
            operationId: "getChildResource",
            summary: "Get a child resource",
            parameters: parametersOf("path", childResourceParamsSchema),
            ok: resourceOk,
          }),
        },
        [`${RESOURCE_PATH}/references`]: {
          get: operation({
            operationId: "listResourceReferences",
            summary: "What uses this resource",
            parameters: [
              ...resourceParameters,
              ...parametersOf("query", referenceQuerySchema),
            ],
            ok: jsonResponse("References", "ResourceReferenceList"),
          }),
        },
        ...vaultPaths(),
        ...schedulerPaths(),
        ...consolePaths(),
        ...githubPaths(),
        ...accessTokenPaths(),
        ...notificationPaths(),
      },
      writePaths(),
    ),
    components: {
      schemas: componentSchemas(),
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
  };
}
