import { z } from "zod";

import { type ResourceKind, resourceKindSchema } from "../cloud/resources";
import { groupNameSchema, resourceNameSchema, tagsSchema } from "./common";
import {
  isChildResourceType,
  type ResourceType,
  resourceTypeSchema,
} from "./resource-id";
import { resourcePropertySchemas } from "./resource-types";

/** Which registry type each legacy `resources.kind` becomes. */
export const RESOURCE_KIND_TYPES = {
  postgres: "Deniz.Data/postgresDatabases",
  mongodb: "Deniz.Data/mongoDatabases",
  redis: "Deniz.Data/redisCaches",
  s3: "Deniz.Storage/buckets",
  meilisearch: "Deniz.Search/meiliIndexes",
} as const satisfies Record<ResourceKind, ResourceType>;

const siteEntrySchema = z
  .union([
    z.string().min(1),
    z.object({
      target: z.string().min(1),
      /** Needed only when two projects both hold a target of this name. */
      project: z.string().min(1).optional(),
      as: resourceNameSchema.optional(),
    }),
  ])
  .transform((entry) =>
    typeof entry === "string"
      ? { target: entry, project: null, as: null }
      : {
          target: entry.target,
          project: entry.project ?? null,
          as: entry.as ?? null,
        },
  );

const resourceEntrySchema = z
  .object({
    kind: resourceKindSchema,
    name: z.string().min(1),
    as: resourceNameSchema.optional(),
  })
  .transform((entry) => ({
    kind: entry.kind,
    name: entry.name,
    as: entry.as ?? null,
  }));

/**
 * A resource with no legacy row to read: a host Redis instance, a relay. The
 * registry row is the only record of it, so its properties come from here.
 */
const declaredEntrySchema = z
  .object({
    type: resourceTypeSchema,
    name: resourceNameSchema,
    physicalName: z.string().min(1).optional(),
    tags: tagsSchema.optional(),
    properties: z.record(z.string(), z.unknown()),
  })
  .superRefine((entry, context) => {
    if (isChildResourceType(entry.type)) {
      context.addIssue({
        code: "custom",
        message: `${entry.type} is a child type and cannot be declared on its own`,
        path: ["type"],
      });
      return;
    }
    const result = resourcePropertySchemas[entry.type].safeParse(
      entry.properties,
    );
    if (!result.success) {
      context.addIssue({
        code: "custom",
        message: `Invalid ${entry.type} properties: ${result.error.message}`,
        path: ["properties"],
      });
    }
  })
  .transform((entry) => ({
    type: entry.type,
    name: entry.name,
    physicalName: entry.physicalName ?? null,
    tags: entry.tags ?? {},
    properties: entry.properties,
  }));

const groupEntrySchema = z.object({
  tags: tagsSchema.default({}),
  sites: z.array(siteEntrySchema).default([]),
  resources: z.array(resourceEntrySchema).default([]),
  declared: z.array(declaredEntrySchema).default([]),
});

export const expectedCountsSchema = z.object({
  projects: z.number().int().nonnegative(),
  databaseOnlyProjects: z.number().int().nonnegative(),
  targets: z.number().int().nonnegative(),
  pausedTargets: z.number().int().nonnegative(),
  resources: z.number().int().nonnegative(),
  activeDomains: z.number().int().nonnegative(),
});
export type ExpectedCounts = z.infer<typeof expectedCountsSchema>;

export const groupsManifestSchema = z
  .object({
    version: z.literal(1),
    expected: expectedCountsSchema,
    /** Group for a database-only project whose resources span several groups. */
    projects: z.record(z.string(), groupNameSchema).default({}),
    groups: z.record(groupNameSchema, groupEntrySchema),
  })
  .superRefine((manifest, context) => {
    for (const [group, entry] of Object.entries(manifest.groups)) {
      const seen = new Set<string>();
      const claim = (key: string, path: (string | number)[]) => {
        if (seen.has(key)) {
          context.addIssue({
            code: "custom",
            message: `Group ${group} names ${key} twice`,
            path: ["groups", group, ...path],
          });
        }
        seen.add(key);
      };
      entry.sites.forEach((site, index) => {
        claim(`Deniz.Web/sites/${site.as ?? site.target}`, ["sites", index]);
      });
      entry.resources.forEach((resource, index) => {
        const name = resource.as ?? resource.name;
        claim(`${RESOURCE_KIND_TYPES[resource.kind]}/${name}`, [
          "resources",
          index,
        ]);
      });
      entry.declared.forEach((declared, index) => {
        claim(`${declared.type}/${declared.name}`, ["declared", index]);
      });
    }
  });

export type GroupsManifest = z.infer<typeof groupsManifestSchema>;
export type ManifestSite = GroupsManifest["groups"][string]["sites"][number];
export type ManifestResource =
  GroupsManifest["groups"][string]["resources"][number];
export type ManifestDeclared =
  GroupsManifest["groups"][string]["declared"][number];
