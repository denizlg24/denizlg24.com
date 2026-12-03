import type { DbType } from "@repo/schemas/cloud";
import {
  type DataServer,
  dataPlacementSchema,
  dataServerSchema,
  type ParsedResourceId,
  type ResourceType,
  resourcePropertySchemas,
  SOFT_DELETE_RETENTION_DAYS,
} from "@repo/schemas/platform";
import { and, count, eq, isNull } from "drizzle-orm";
import { rmReferences } from "../../db/platform-schema";
import { resourceConnections, resources } from "../../db/schema";
import { ConflictError, ValidationError } from "../../errors";
import { identifierForSlug } from "../../projects/provisioning";
import {
  deprovisionResource,
  provisionResource,
  type ResourceProvisionDeps,
} from "../../resources";
import { availableResourceName } from "../../resources/resources";
import { stableJson } from "../backfill-diff";
import type { Executor } from "../executor";
import type {
  ApplyResult,
  ApplyStep,
  ObservedState,
  PlatformProvider,
  ProviderContext,
  ProviderCurrent,
  ProviderPlan,
  ProviderRequest,
  ProviderState,
} from "../provider";

const DATA_TYPES = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
] as const satisfies readonly ResourceType[];
type DataType = (typeof DATA_TYPES)[number];

const KINDS: Record<DataType, DbType> = {
  "Deniz.Data/postgresDatabases": "postgres",
  "Deniz.Data/mongoDatabases": "mongodb",
  "Deniz.Data/redisCaches": "redis",
};

/** The legacy `resources` row a registry row is backed by. */
const BACKING_TYPE = "resource";

interface CreateInput {
  server: DataServer;
  placement: "platform" | "host";
}

function dataTypeOf(type: ResourceType): DataType {
  const found = DATA_TYPES.find((candidate) => candidate === type);
  if (!found) throw new Error(`${type} is not a Deniz.Data type`);
  return found;
}

function nameOf(id: ParsedResourceId): string {
  return id.names[0] ?? "";
}

/** A Failed row that never provisioned anything is retried as a create. */
function isCreate(current: ProviderCurrent | null): boolean {
  return (
    current === null ||
    (current.provisioningState === "Failed" && current.backing === null)
  );
}

/**
 * The physical name is derived from the resource name, so the expected state
 * is known before anything exists; `readBack` replaces it with what does.
 */
function expectedProperties(
  type: DataType,
  name: string,
  input: CreateInput,
): Record<string, unknown> {
  const identifier = identifierForSlug(name);
  const base = {
    server: input.server,
    placement: input.placement,
    username: identifier,
  };
  return type === "Deniz.Data/redisCaches"
    ? resourcePropertySchemas[type].parse({ ...base, keyPrefix: identifier })
    : resourcePropertySchemas[type].parse({ ...base, database: identifier });
}

function validateCreate(
  type: DataType,
  id: ParsedResourceId,
  provided: Record<string, unknown>,
  tags: ProviderState["tags"],
): ProviderState {
  const { server, placement, ...rest } = provided;
  const input: CreateInput = {
    server: dataServerSchema.parse(server ?? "shared"),
    placement: dataPlacementSchema.parse(placement ?? "platform"),
  };
  if (input.server !== "shared") {
    throw new ValidationError(
      "Only the shared engine is provisioned; dedicated instances are not",
      "UNSUPPORTED_SERVER",
    );
  }
  const properties = expectedProperties(type, nameOf(id), input);
  const foreign = Object.keys(rest).filter(
    (key) => stableJson(rest[key]) !== stableJson(properties[key]),
  );
  if (foreign.length > 0) {
    throw new ValidationError(
      `${foreign.join(", ")} are set by the platform`,
      "READ_ONLY_PROPERTY",
    );
  }
  return { properties, tags };
}

async function countConnections(
  executor: Executor,
  backingId: string,
): Promise<number> {
  const [row] = await executor
    .select({ total: count() })
    .from(resourceConnections)
    .where(eq(resourceConnections.resourceId, backingId));
  return row?.total ?? 0;
}

/**
 * Postgres, Mongo and Redis databases, applied through the same provisioning
 * the Cloud UI uses. Only the shared engine can be created, a database's
 * identity is immutable, and the password stays in the legacy credentials
 * store (revealed through the existing credentials call), never on the wire.
 * Delete is a soft delete; the engine keeps the data until an explicit purge.
 */
export function createDataProvider(
  deps: ResourceProvisionDeps,
): PlatformProvider {
  return {
    namespace: "Deniz.Data",
    types: DATA_TYPES,

    validate(request: ProviderRequest): ProviderState | null {
      if (request.verb === "delete" || request.verb === "purge") return null;
      const type = dataTypeOf(request.id.type);
      const provided = request.properties ?? {};
      const { current } = request;
      if (current === null || isCreate(current)) {
        return validateCreate(type, request.id, provided, request.tags ?? {});
      }
      const changed = Object.keys(provided).filter(
        (key) =>
          stableJson(provided[key]) !== stableJson(current.properties[key]),
      );
      if (changed.length > 0) {
        throw new ValidationError(
          `${changed.join(", ")} cannot be changed after creation`,
          "IMMUTABLE_PROPERTY",
        );
      }
      return {
        properties: current.properties,
        tags: request.tags ?? current.tags,
      };
    },

    async plan(
      executor: Executor,
      request: ProviderRequest,
    ): Promise<ProviderPlan> {
      const { current } = request;
      if (request.verb === "put" || request.verb === "patch") {
        if (!isCreate(current)) {
          return {
            execution: "sync",
            confirmation: false,
            retentionDays: null,
          };
        }
        const kind = KINDS[dataTypeOf(request.id.type)];
        const name = nameOf(request.id);
        if ((await availableResourceName(executor, kind, name)) !== name) {
          throw new ConflictError(
            `A ${kind} database named ${name} already exists outside the registry`,
            "PHYSICAL_NAME_TAKEN",
          );
        }
        return { execution: "async", confirmation: false, retentionDays: null };
      }

      if (request.verb === "delete") {
        if (current) {
          const [inbound] = await executor
            .select({ total: count() })
            .from(rmReferences)
            .where(eq(rmReferences.toResourceId, current.rowId));
          if ((inbound?.total ?? 0) > 0) {
            throw new ConflictError(
              "Something still references this database",
              "RESOURCE_REFERENCED",
            );
          }
        }
        return {
          execution: "sync",
          confirmation: true,
          retentionDays: SOFT_DELETE_RETENTION_DAYS,
        };
      }

      if (
        current?.backing &&
        (await countConnections(executor, current.backing.id)) > 0
      ) {
        throw new ConflictError(
          "Disconnect that database from every project before purging it",
          "RESOURCE_CONNECTED",
        );
      }
      return { execution: "async", confirmation: true, retentionDays: null };
    },

    async apply(
      context: ProviderContext,
      step: ApplyStep,
    ): Promise<ApplyResult> {
      if (step.action === "create") {
        const { resource } = await provisionResource(context.db, deps, {
          kind: KINDS[dataTypeOf(step.id.type)],
          name: nameOf(step.id),
        });
        return { backing: { type: BACKING_TYPE, id: resource.id } };
      }
      if (step.action === "purge" && step.current?.backing) {
        await deprovisionResource(context.db, deps, step.current.backing.id);
      }
      return { backing: null };
    },

    async readBack(context, step): Promise<ObservedState | null> {
      if (!step.backing || !step.current) return null;
      const row = await context.db.query.resources.findFirst({
        where: and(
          eq(resources.id, step.backing.id),
          isNull(resources.deletedAt),
        ),
      });
      if (!row || row.dbName === null) return null;
      const type = dataTypeOf(step.id.type);
      const properties =
        type === "Deniz.Data/redisCaches"
          ? resourcePropertySchemas[type].parse({
              ...step.current.properties,
              keyPrefix: row.dbName,
              username: row.username,
            })
          : resourcePropertySchemas[type].parse({
              ...step.current.properties,
              database: row.dbName,
              username: row.username,
            });
      return { properties, physicalName: row.dbName };
    },
  };
}
