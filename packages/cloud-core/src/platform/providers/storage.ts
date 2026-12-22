import type { ResourceKind } from "@repo/schemas/cloud";
import { bucketProperties, type ResourceType } from "@repo/schemas/platform";
import { and, count, eq, isNull } from "drizzle-orm";

import { rmReferences } from "../../db/platform-schema";
import { projects, resourceConnections, resources } from "../../db/schema";
import { ConflictError, NotFoundError, ValidationError } from "../../errors";
import {
  deprovisionResource,
  provisionResource,
  type ResourceProvisionDeps,
} from "../../resources";
import { availableResourceName } from "../../resources/resources";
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
  isCreate,
  nameOf,
  parseProperties,
  rejectUnknownKeys,
} from "./shared";

const BACKING_TYPE = "resource";

/** What a registry row of a project-addressed legacy resource needs to refuse. */
export async function assertDeletable(
  executor: Executor,
  current: ProviderRequest["current"],
  noun: string,
): Promise<void> {
  if (!current) return;
  const [inbound] = await executor
    .select({ total: count() })
    .from(rmReferences)
    .where(eq(rmReferences.toResourceId, current.rowId));
  if ((inbound?.total ?? 0) > 0) {
    throw new ConflictError(
      `Something still references this ${noun}`,
      "RESOURCE_REFERENCED",
    );
  }
  if (current.backing) {
    const [connections] = await executor
      .select({ total: count() })
      .from(resourceConnections)
      .where(eq(resourceConnections.resourceId, current.backing.id));
    if ((connections?.total ?? 0) > 0) {
      throw new ConflictError(
        `Disconnect that ${noun} from every project before deleting it`,
        "RESOURCE_CONNECTED",
      );
    }
  }
}

export async function requireProjectBySlug(
  executor: Executor,
  slug: string,
): Promise<{ id: string; slug: string }> {
  const [project] = await executor
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(eq(projects.slug, slug))
    .limit(1);
  if (!project) {
    throw new NotFoundError(`Project ${slug} not found`, "PROJECT_NOT_FOUND");
  }
  return project;
}

export async function assertResourceNameFree(
  executor: Executor,
  kind: ResourceKind,
  name: string,
): Promise<void> {
  if ((await availableResourceName(executor, kind, name)) !== name) {
    throw new ConflictError(
      `A ${kind} resource named ${name} already exists outside the registry`,
      "PHYSICAL_NAME_TAKEN",
    );
  }
}

const TYPE: ResourceType = "Deniz.Storage/buckets";

/**
 * S3 buckets, applied through the same provisioning as the Cloud UI. A bucket
 * is addressed by its project's slug, so a create names an existing project in
 * `bucket` and the bucket itself comes into being on the first `CreateBucket`.
 * Deleting drops the registration only: the directory and its objects survive,
 * which is why it needs no confirmation.
 */
export function createStorageProvider(
  deps: ResourceProvisionDeps,
): PlatformProvider {
  return {
    namespace: "Deniz.Storage",
    types: [TYPE],

    validate(request: ProviderRequest): ProviderState | null {
      if (request.verb === "delete" || request.verb === "purge") return null;
      const provided = request.properties ?? {};
      rejectUnknownKeys(provided, ["bucket"]);
      const { current } = request;
      if (current === null || isCreate(current)) {
        return {
          properties: parseProperties(bucketProperties, provided),
          tags: request.tags ?? {},
        };
      }
      if (changedKeys(provided, current.properties).length > 0) {
        throw new ValidationError(
          "bucket cannot be changed after creation",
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
        await assertDeletable(executor, current, "bucket");
        return { execution: "sync", confirmation: false, retentionDays: null };
      }
      if (isCreate(current) && desired) {
        const { bucket } = bucketProperties.parse(desired.properties);
        await requireProjectBySlug(executor, bucket);
        const [taken] = await executor
          .select({ id: resources.id })
          .from(resources)
          .where(
            and(
              eq(resources.kind, "s3"),
              eq(resources.bucket, bucket),
              isNull(resources.deletedAt),
            ),
          )
          .limit(1);
        if (taken) {
          throw new ConflictError(
            `Bucket ${bucket} already has a resource outside the registry`,
            "PHYSICAL_NAME_TAKEN",
          );
        }
        await assertResourceNameFree(executor, "s3", nameOf(request.id));
      }
      return { execution: "sync", confirmation: false, retentionDays: null };
    },

    async apply(
      context: ProviderContext,
      step: ApplyStep,
    ): Promise<ApplyResult> {
      if (step.action === "create" && step.desired) {
        const { bucket } = bucketProperties.parse(step.desired.properties);
        const project = await requireProjectBySlug(context.db, bucket);
        const { resource } = await provisionResource(context.db, deps, {
          kind: "s3",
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
      if (!row || row.bucket === null) return null;
      return {
        properties: bucketProperties.parse({ bucket: row.bucket }),
        physicalName: row.bucket,
      };
    },
  };
}
