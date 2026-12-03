import { z } from "zod";

import {
  listQuerySchema,
  listResponseSchema,
  PLATFORM_API_PREFIX,
  platformErrorResponseSchema,
} from "./common";
import {
  activityEntrySchema,
  lockSchema,
  operationSchema,
  resourceGroupSchema,
  roleAssignmentSchema,
} from "./groups";
import { referenceQuerySchema, resourceReferenceSchema } from "./references";
import {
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
  keySchema,
  managedIdentitySchema,
  meiliIndexSchema,
  meiliSourceSchema,
  mongoDatabaseSchema,
  postgresDatabaseSchema,
  redisCacheSchema,
  resourceSchema,
  secretSchema,
  servicePrincipalSchema,
  settingsSchema,
  siteSchema,
  slotSchema,
  vaultSchema,
} from "./resource-types";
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

/** Bump when a change to the wire contract lands; clients pin against it. */
export const PLATFORM_OPENAPI_VERSION = "1.1.0";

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
    paths: {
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
    },
    components: {
      schemas: componentSchemas(),
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
  };
}
