import { z } from "zod";

import {
  detectBuildResponseSchema,
  repoBadgeRequestSchema,
  repoBadgeSchema,
} from "../cloud/deploy";
import { groupNameSchema, resourceNameSchema } from "./common";

export const githubInstallationSchema = z.object({
  installationId: z.number().int(),
  accountLogin: z.string(),
  accountType: z.string(),
  repositorySelection: z.string(),
  suspended: z.boolean(),
});
export type GithubInstallation = z.infer<typeof githubInstallationSchema>;

export const githubInstallationListSchema = z.array(githubInstallationSchema);

export const githubConnectionSchema = z.object({
  /** Null when the API has no GitHub App slug to link to. */
  installUrl: z.string().nullable(),
  /** False when the API has no GitHub App; every other route then answers 503. */
  configured: z.boolean(),
  installations: githubInstallationListSchema,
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

export const githubRepositoryListSchema = z.array(githubRepositorySchema);

export const githubRepositoryParamsSchema = z.object({
  owner: z.string().min(1).max(128),
  repo: z.string().min(1).max(128),
});

export const githubBranchSchema = z.object({
  name: z.string(),
  sha: z.string(),
});
export const githubBranchListSchema = z.array(githubBranchSchema);

export const githubTreeQuerySchema = z.object({
  path: z.string().max(1_024).default(""),
  ref: z.string().min(1).max(255).optional(),
});
export type GithubTreeQuery = z.infer<typeof githubTreeQuerySchema>;

export const githubTreeEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  type: z.enum(["file", "dir"]),
});
export const githubTreeSchema = z.array(githubTreeEntrySchema);

export const githubDetectQuerySchema = z.object({
  ref: z.string().min(1).max(255).optional(),
  dir: z.string().max(1_024).optional(),
  framework: z.string().min(1).max(64).optional(),
});
export type GithubDetectQuery = z.infer<typeof githubDetectQuerySchema>;

export const githubDetectSchema = detectBuildResponseSchema;

export const githubBadgesRequestSchema = repoBadgeRequestSchema;
export const githubBadgeListSchema = z.array(repoBadgeSchema);
