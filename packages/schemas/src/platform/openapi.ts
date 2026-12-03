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

/** Bump when a change to the wire contract lands; clients pin against it. */
export const PLATFORM_OPENAPI_VERSION = "1.0.0";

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
  responses: Record<string, unknown>;
  security: Record<string, string[]>[];
}

export interface PlatformOpenApiDocument {
  openapi: "3.1.0";
  info: { title: string; version: string };
  servers: { url: string }[];
  security: Record<string, string[]>[];
  paths: Record<string, Record<"get", OpenApiOperation>>;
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
  },
): OpenApiOperation {
  return {
    operationId: input.operationId,
    summary: input.summary,
    tags: ["Resource Manager"],
    parameters: input.parameters,
    responses: { "200": input.ok, ...errorResponses },
    security: [{ bearerAuth: [] }],
  };
}

const RESOURCE_PATH =
  "/resourceGroups/{group}/providers/{provider}/{type}/{name}";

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
    },
    components: {
      schemas: componentSchemas(),
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
  };
}
