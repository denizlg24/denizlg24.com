import { meiliIndexProperties } from "@repo/schemas/platform";
import { and, eq, isNull } from "drizzle-orm";

import { projects, resources } from "../../db/schema";
import { ConflictError, ValidationError } from "../../errors";
import {
  deprovisionResource,
  provisionResource,
  type ResourceProvisionDeps,
} from "../../resources";
import type { Executor } from "../executor";
import type {
  ApplyResult,
  ApplyStep,
  ObservedState,
  PlatformProvider,
  ProviderContext,
  ProviderPlan,
  ProviderRequest,
  ProviderState,
} from "../provider";
import {
  changedKeys,
  dispatchProvider,
  isCreate,
  nameOf,
  parseProperties,
  rejectUnknownKeys,
  type TypeHandler,
} from "./shared";
import {
  assertDeletable,
  assertResourceNameFree,
  requireProjectBySlug,
} from "./storage";

const BACKING_TYPE = "resource";

const indexHandler = (deps: ResourceProvisionDeps): TypeHandler => ({
  validate(request: ProviderRequest): ProviderState | null {
    if (request.verb === "delete" || request.verb === "purge") return null;
    const provided = request.properties ?? {};
    rejectUnknownKeys(provided, ["indexPrefix", "keyUid"]);
    const { current } = request;
    if (current === null || isCreate(current)) {
      if (provided.keyUid !== undefined && provided.keyUid !== null) {
        throw new ValidationError(
          "keyUid is issued by the search daemon",
          "READ_ONLY_PROPERTY",
        );
      }
      return {
        properties: parseProperties(meiliIndexProperties, {
          indexPrefix: provided.indexPrefix,
          keyUid: null,
        }),
        tags: request.tags ?? {},
      };
    }
    const changed = changedKeys(provided, current.properties);
    if (changed.includes("keyUid")) {
      throw new ValidationError(
        "keyUid is issued by the search daemon",
        "READ_ONLY_PROPERTY",
      );
    }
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
    desired: ProviderState | null,
  ): Promise<ProviderPlan> {
    const { current } = request;
    if (request.verb === "delete" || request.verb === "purge") {
      await assertDeletable(executor, current, "search key");
      return { execution: "async", confirmation: true, retentionDays: null };
    }
    if (!isCreate(current)) {
      return { execution: "sync", confirmation: false, retentionDays: null };
    }
    if (desired) {
      const { indexPrefix } = meiliIndexProperties.parse(desired.properties);
      const project = await requireProjectBySlug(executor, indexPrefix);
      const [taken] = await executor
        .select({ id: resources.id })
        .from(resources)
        .where(
          and(
            eq(resources.kind, "meilisearch"),
            eq(resources.namespaceId, project.id),
            isNull(resources.deletedAt),
          ),
        )
        .limit(1);
      if (taken) {
        throw new ConflictError(
          `Project ${indexPrefix} already has a search key outside the registry`,
          "PHYSICAL_NAME_TAKEN",
        );
      }
      await assertResourceNameFree(executor, "meilisearch", nameOf(request.id));
    }
    return { execution: "async", confirmation: false, retentionDays: null };
  },

  async apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult> {
    if (step.action === "create" && step.desired) {
      const { indexPrefix } = meiliIndexProperties.parse(
        step.desired.properties,
      );
      const project = await requireProjectBySlug(context.db, indexPrefix);
      const { resource } = await provisionResource(context.db, deps, {
        kind: "meilisearch",
        name: nameOf(step.id),
        projectId: project.id,
      });
      return { backing: { type: BACKING_TYPE, id: resource.id } };
    }
    if (
      (step.action === "delete" || step.action === "purge") &&
      step.current?.backing
    ) {
      await deprovisionResource(context.db, deps, step.current.backing.id);
    }
    return { backing: null };
  },

  async readBack(context, step): Promise<ObservedState | null> {
    if (!step.backing) return null;
    const row = await context.db.query.resources.findFirst({
      where: and(
        eq(resources.id, step.backing.id),
        isNull(resources.deletedAt),
      ),
    });
    if (!row) return null;
    const [namespace] = row.namespaceId
      ? await context.db
          .select({ slug: projects.slug })
          .from(projects)
          .where(eq(projects.id, row.namespaceId))
          .limit(1)
      : [];
    const indexPrefix = namespace?.slug ?? row.name;
    return {
      properties: meiliIndexProperties.parse({
        indexPrefix,
        keyUid: row.meiliApiKeyUid,
      }),
      physicalName: indexPrefix,
    };
  },
});

/**
 * Meilisearch indexes are the per-project search key and its index prefix,
 * issued through the same provisioning the Cloud UI uses. Sources are
 * collection sync definitions that need a database, a collection and a field
 * mapping, none of which the resource carries, so they stay read-only.
 */
export function createSearchProvider(
  deps: ResourceProvisionDeps,
): PlatformProvider {
  return dispatchProvider(
    "Deniz.Search",
    { "Deniz.Search/meiliIndexes": indexHandler(deps) },
    {
      "Deniz.Search/meiliIndexes/sources":
        "a source needs a database, collection and field mapping the resource does not carry; use the project collections routes",
    },
  );
}
