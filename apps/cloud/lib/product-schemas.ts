import {
  detectBuildResponseSchema,
  githubBranchSchema,
  githubTreeEntrySchema,
  repoBadgeSchema,
} from "@repo/schemas/cloud";
import {
  groupNameSchema,
  resourceNameSchema,
  settingValueSchema,
  siteCreateProperties,
  tagsSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

/**
 * Wire shapes of the console product API (plan 042 B1/B3) that
 * `@repo/schemas/platform` does not carry yet. When B1 lands its schemas
 * there, these become re-exports.
 */

export const githubInstallationSchema = z.object({
  installationId: z.number().int(),
  accountLogin: z.string(),
  accountType: z.string().nullable(),
  repositorySelection: z.string().nullable(),
  suspended: z.boolean(),
});
export type GithubInstallation = z.infer<typeof githubInstallationSchema>;

/** `configured` is false when the API has no GitHub App env. */
export const githubConnectionSchema = z.object({
  installUrl: z.string().nullable(),
  configured: z.boolean(),
  installations: z.array(githubInstallationSchema),
});
export type GithubConnection = z.infer<typeof githubConnectionSchema>;

export const githubRepositorySchema = z.object({
  owner: z.string(),
  name: z.string(),
  fullName: z.string(),
  private: z.boolean(),
  defaultBranch: z.string(),
  pushedAt: z.string().nullable(),
  description: z.string().nullable(),
  installationId: z.number().int(),
  /** Platform sites already built from this repository. */
  sites: z.array(
    z.object({ group: groupNameSchema, name: resourceNameSchema }),
  ),
});
export type GithubRepository = z.infer<typeof githubRepositorySchema>;

export const githubBranchListSchema = z.array(githubBranchSchema);
export type GithubBranch = z.infer<typeof githubBranchSchema>;

export const githubTreeSchema = z.array(githubTreeEntrySchema);
export type GithubTreeEntry = z.infer<typeof githubTreeEntrySchema>;

export type { DetectBuildResponse } from "@repo/schemas/cloud";
export { detectBuildResponseSchema };

export const repoBadgeListSchema = z.array(repoBadgeSchema);
export type { RepoBadge } from "@repo/schemas/cloud";

/** B1.1: the build overrides a site carries; null means the preset decides. */
export const siteBuildOverrides = z.object({
  installCommand: z.string().nullable().default(null),
  buildCommand: z.string().nullable().default(null),
  startCommand: z.string().nullable().default(null),
  dockerfilePath: z.string().nullable().default(null),
});
export type SiteBuildOverrides = z.infer<typeof siteBuildOverrides>;

/** What a site create accepts once B1 lands: today's create plus the overrides. */
export const siteImportProperties = siteCreateProperties.extend(
  siteBuildOverrides.shape,
);
export type SiteImportPropertiesInput = z.input<typeof siteImportProperties>;

/**
 * B1.3: the site PUT on create, with the first settings document written in
 * the same operation, before the first deployment is queued.
 */
export const createSiteRequestSchema = z.object({
  tags: tagsSchema.optional(),
  properties: siteImportProperties,
  settings: z
    .object({ values: z.record(z.string(), settingValueSchema) })
    .optional(),
});
export type CreateSiteRequest = z.input<typeof createSiteRequestSchema>;

/** B1.4: `POST …/sites/{name}/deploy`. */
export const deploySiteRequestSchema = z.object({
  ref: z.string().min(1).optional(),
});
export type DeploySiteRequest = z.infer<typeof deploySiteRequestSchema>;

export const deploySiteResponseSchema = z.object({ deploymentId: z.uuid() });
export type DeploySiteResponse = z.infer<typeof deploySiteResponseSchema>;
