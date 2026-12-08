import {
  type githubBranchListSchema,
  type githubTreeSchema,
  type PutResourceRequest,
  siteCreateProperties,
} from "@repo/schemas/platform";
import type { z } from "zod";

export type { DetectBuildResponse, RepoBadge } from "@repo/schemas/cloud";
/**
 * The console product API's wire shapes (plan 042 B1/B3) as the console uses
 * them. They live in `@repo/schemas/platform`; this module only names what
 * the import flow reads.
 */
export {
  type DeploySiteRequest,
  type DeploySiteResponse,
  deploySiteResponseSchema,
  type GithubConnection,
  type GithubInstallation,
  type GithubRepository,
  githubBadgeListSchema,
  githubBranchListSchema,
  githubConnectionSchema,
  githubDetectSchema,
  githubInstallationListSchema,
  githubRepositoryListSchema,
  githubTreeSchema,
} from "@repo/schemas/platform";

export type GithubBranch = z.infer<typeof githubBranchListSchema>[number];
export type GithubTreeEntry = z.infer<typeof githubTreeSchema>[number];

/** A site create's properties, build overrides included (B1.1). */
export const siteImportProperties = siteCreateProperties;
export type SiteImportPropertiesInput = z.input<typeof siteCreateProperties>;

/** The site PUT on create: properties plus the write-only first settings (B1.3). */
export type CreateSiteRequest = PutResourceRequest;
