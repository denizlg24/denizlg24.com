import {
  type Query,
  SLOW_TIMEOUT_MS,
  sendRequest,
} from "@repo/cloud-ui/api-client";
import { isApiError } from "@repo/cloud-ui/api-error";
import {
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
} from "@repo/schemas/platform";
import type { z } from "zod";
import { sendWrite, type WriteResult } from "./platform";
import {
  type CreateSiteRequest,
  type DeploySiteResponse,
  type DetectBuildResponse,
  deploySiteResponseSchema,
  type GithubBranch,
  type GithubConnection,
  type GithubInstallation,
  type GithubRepository,
  type GithubTreeEntry,
  githubBadgeListSchema,
  githubBranchListSchema,
  githubConnectionSchema,
  githubDetectSchema,
  githubInstallationListSchema,
  githubRepositoryListSchema,
  githubTreeSchema,
  type RepoBadge,
} from "./product-schemas";

/**
 * The console's product API (plan 042): GitHub under `/platform/v1/github`,
 * create-with-settings, deploy-now and deployment screenshots. Every response
 * is parsed with the schemas in `product-schemas.ts`; nothing here is mocked.
 */

const CALLER_HEADERS = { [PLATFORM_CALLER_HEADER]: "portal" };
const GITHUB = `${PLATFORM_API_PREFIX}/github`;

/** The API has no GitHub App configured: every github route but `connection` answers this. */
export const GITHUB_NOT_CONFIGURED = "GITHUB_NOT_CONFIGURED";

export function isGithubNotConfigured(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.code === GITHUB_NOT_CONFIGURED || error.status === 503)
  );
}

async function request<T extends z.ZodType>(
  schema: T,
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: unknown;
    query?: Query;
    timeoutMs?: number;
  } = {},
): Promise<z.output<T>> {
  const response = await sendRequest(path, {
    ...options,
    headers: CALLER_HEADERS,
  });
  return schema.parse(await response.json());
}

const repoPath = (owner: string, repo: string) =>
  `${GITHUB}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

export const github = {
  connection: (): Promise<GithubConnection> =>
    request(githubConnectionSchema, `${GITHUB}/connection`),
  syncInstallations: (): Promise<GithubInstallation[]> =>
    request(
      githubInstallationListSchema,
      `${GITHUB}/installations/sync`,
      // One GitHub call for the list, then one per installation.
      { method: "POST", timeoutMs: SLOW_TIMEOUT_MS },
    ),
  /** Newest push first. */
  repositories: (): Promise<GithubRepository[]> =>
    request(githubRepositoryListSchema, `${GITHUB}/repositories`, {
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
  branches: (owner: string, repo: string): Promise<GithubBranch[]> =>
    request(githubBranchListSchema, `${repoPath(owner, repo)}/branches`),
  tree: (
    owner: string,
    repo: string,
    query: { path?: string; ref?: string },
  ): Promise<GithubTreeEntry[]> =>
    request(githubTreeSchema, `${repoPath(owner, repo)}/tree`, { query }),
  detect: (
    owner: string,
    repo: string,
    query: { ref?: string; dir?: string; framework?: string },
  ): Promise<DetectBuildResponse> =>
    request(githubDetectSchema, `${repoPath(owner, repo)}/detect`, {
      query,
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
  /** At most 30 per call; only for the rows on screen. */
  badges: (repos: { owner: string; name: string }[]): Promise<RepoBadge[]> =>
    request(githubBadgeListSchema, `${GITHUB}/badges`, {
      method: "POST",
      body: { repos },
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
};

export const sites = {
  /**
   * Creates a site with its first settings document (B1.3). `If-None-Match: *`
   * makes a name that was taken meanwhile fail instead of overwriting;
   * `replaceFailed` drops it to resume this caller's own failed create.
   */
  create: (
    siteId: string,
    body: CreateSiteRequest,
    options: { replaceFailed?: boolean } = {},
  ): Promise<WriteResult> =>
    sendWrite(
      "PUT",
      siteId,
      body,
      options.replaceFailed ? {} : { ifNoneMatch: "*" },
    ),
  /** Enqueues a production deployment of `ref` (default: the production branch). */
  deploy: (siteId: string, ref?: string): Promise<DeploySiteResponse> =>
    request(
      deploySiteResponseSchema,
      `${PLATFORM_API_PREFIX}${siteId}/deploy`,
      {
        method: "POST",
        body: ref === undefined ? {} : { ref },
      },
    ),
};

async function image(path: string, hash?: string): Promise<Blob> {
  const response = await sendRequest(path, {
    query: hash === undefined ? undefined : { hash },
    headers: CALLER_HEADERS,
  });
  return response.blob();
}

export const icons = {
  /** The group's icon; 404 when none of its sites has one. */
  group: (group: string, hash: string): Promise<Blob> =>
    image(`${PLATFORM_API_PREFIX}/resourceGroups/${group}/icon`, hash),
  site: (siteId: string, hash: string): Promise<Blob> =>
    image(`${PLATFORM_API_PREFIX}${siteId}/icon`, hash),
};

export const screenshots = {
  /** One deployment's capture; 404 until it exists. */
  deployment: (siteId: string, deploymentId: string): Promise<Blob> =>
    image(
      `${PLATFORM_API_PREFIX}${siteId}/deployments/${deploymentId}/screenshot`,
    ),
  /** The current production deployment's capture. */
  site: (siteId: string): Promise<Blob> =>
    image(`${PLATFORM_API_PREFIX}${siteId}/screenshot`),
  recapture: async (siteId: string, deploymentId: string): Promise<void> => {
    await sendRequest(
      `${PLATFORM_API_PREFIX}${siteId}/deployments/${deploymentId}/screenshot`,
      { method: "POST", headers: CALLER_HEADERS },
    );
  },
};
