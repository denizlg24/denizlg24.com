import { type Database, NotFoundError } from "@repo/cloud-core";
import {
  type DeployGithubInstallationRow,
  deployGithubInstallations,
} from "@repo/cloud-core/db/schema";
import {
  DEPLOY_PRESETS,
  detectBuildConfig,
  detectWorkspaceContext,
  type GithubAppClient,
  type GithubBranch,
  type GithubRepository,
  type GithubTreeEntry,
  resolveBuildConfig,
  syncGithubInstallations,
} from "@repo/cloud-core/deploy";
import type {
  DetectBuildResponse,
  RepoBadgeRequest,
} from "@repo/schemas/cloud";

/**
 * Every browse route needs one. Throwing rather than answering an empty list
 * is deliberate: a repository picker that renders "no repositories" when the
 * App is simply not configured sends you looking at GitHub for a problem that
 * is in the environment file.
 */
export class GithubAppUnavailableError extends Error {
  constructor() {
    super("GitHub App is not configured");
    this.name = "GithubAppUnavailableError";
  }
}

export interface GithubBrowseOptions {
  db: Database;
  github: { client: GithubAppClient } | null;
  /** Only for the install link. Null hides the connect button, nothing else. */
  appSlug: string | null;
}

export interface BrowsedInstallation {
  installationId: number;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  suspended: boolean;
}

export interface BrowsedConnection {
  installUrl: string | null;
  configured: boolean;
  installations: BrowsedInstallation[];
}

export interface BrowsedRepository extends GithubRepository {
  installationId: number;
}

export interface RepoBadge {
  owner: string;
  name: string;
  framework: string | null;
  frameworkLabel: string | null;
  isTurbo: boolean;
}

function toInstallation(row: DeployGithubInstallationRow): BrowsedInstallation {
  return {
    installationId: row.installationId,
    accountLogin: row.accountLogin,
    accountType: row.accountType,
    repositorySelection: row.repositorySelection,
    suspended: row.suspendedAt !== null,
  };
}

/**
 * What the Forge routes and the platform API both read GitHub through: one
 * implementation of "which installation can see this repository" and of every
 * browse call, so the two surfaces cannot disagree.
 */
export function createGithubBrowser(options: GithubBrowseOptions) {
  const { db } = options;

  function requireGithub(): { client: GithubAppClient } {
    if (!options.github) throw new GithubAppUnavailableError();
    return options.github;
  }

  /**
   * The installation that can actually see this repository. Resolved from what
   * the webhooks recorded rather than trusted from the query string — an
   * installation id is a bearer of repository access, and accepting one the
   * caller supplied would let a mistyped id read a repository through an
   * installation that happens to hold it.
   */
  async function installationFor(
    repoOwner: string,
    repoName: string,
  ): Promise<number> {
    const rows = await db.select().from(deployGithubInstallations);
    const match = rows.find(
      (row) =>
        row.suspendedAt === null &&
        row.repositories.some(
          (repository) =>
            repository.owner.toLowerCase() === repoOwner.toLowerCase() &&
            repository.name.toLowerCase() === repoName.toLowerCase(),
        ),
    );
    if (match) return match.installationId;
    // An `all repositories` installation carries no explicit list for anything
    // created after it was granted, so owner match is the fallback.
    const byOwner = rows.find(
      (row) =>
        row.suspendedAt === null &&
        row.accountLogin.toLowerCase() === repoOwner.toLowerCase(),
    );
    if (byOwner) return byOwner.installationId;
    throw new NotFoundError(
      `No GitHub installation can see ${repoOwner}/${repoName}`,
      "INSTALLATION_NOT_FOUND",
    );
  }

  /** The Contents API view of one repository, for detection to read through. */
  function inspectorFor(
    installationId: number,
    repoOwner: string,
    repoName: string,
    ref: string | undefined,
  ) {
    const { client } = requireGithub();
    return {
      readFile: (path: string) =>
        client.readFile({
          installationId,
          owner: repoOwner,
          repo: repoName,
          path,
          ref,
        }),
      listDirectory: (path: string) =>
        client.listDirectory({
          installationId,
          owner: repoOwner,
          repo: repoName,
          path,
          ref,
        }),
    };
  }

  return {
    configured: options.github !== null,
    /** The installation that sees the repository, or null when none does. */
    async findInstallationId(
      repoOwner: string,
      repoName: string,
    ): Promise<number | null> {
      return installationFor(repoOwner, repoName).catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      });
    },
    inspectorFor,

    async connection(): Promise<BrowsedConnection> {
      const slug = options.appSlug;
      const rows = await db.select().from(deployGithubInstallations);
      return {
        installUrl: slug
          ? `https://github.com/apps/${slug}/installations/new`
          : null,
        configured: options.github !== null,
        installations: rows.map(toInstallation),
      };
    },

    async syncInstallations(): Promise<BrowsedInstallation[]> {
      const { client } = requireGithub();
      const rows = await syncGithubInstallations(db, {
        listInstallations: () => client.listInstallations(),
        listRepositories: (installationId) =>
          client.listRepositories(installationId),
      });
      return rows.map(toInstallation);
    },

    /** Newest push first. */
    async listRepositories(): Promise<BrowsedRepository[]> {
      const { client } = requireGithub();
      const rows = await db.select().from(deployGithubInstallations);
      const live = await Promise.all(
        rows
          .filter((row) => row.suspendedAt === null)
          .map(async (row) => {
            const repositories = await client
              .listRepositories(row.installationId)
              // One suspended or revoked installation must not empty the whole
              // picker; the others still list.
              .catch(() => []);
            return repositories.map((repository) => ({
              ...repository,
              installationId: row.installationId,
            }));
          }),
      );
      return live.flat().sort((a, b) => {
        const left = a.pushedAt ?? "";
        const right = b.pushedAt ?? "";
        if (left === right) return a.fullName.localeCompare(b.fullName);
        return left < right ? 1 : -1;
      });
    },

    async listBranches(
      repoOwner: string,
      repoName: string,
    ): Promise<GithubBranch[]> {
      const { client } = requireGithub();
      const installationId = await installationFor(repoOwner, repoName);
      return client.listBranches({
        installationId,
        owner: repoOwner,
        repo: repoName,
      });
    },

    /** Directories first, then by name. */
    async listTree(
      repoOwner: string,
      repoName: string,
      query: { path: string; ref: string | undefined },
    ): Promise<GithubTreeEntry[]> {
      const { client } = requireGithub();
      const installationId = await installationFor(repoOwner, repoName);
      const entries = await client.listDirectory({
        installationId,
        owner: repoOwner,
        repo: repoName,
        path: query.path,
        ref: query.ref,
      });
      if (!entries) {
        throw new NotFoundError("Directory not found", "DIRECTORY_NOT_FOUND");
      }
      return entries.sort((a, b) =>
        a.type === b.type
          ? a.name.localeCompare(b.name)
          : a.type === "dir"
            ? -1
            : 1,
      );
    },

    async detect(
      repoOwner: string,
      repoName: string,
      query: {
        ref?: string | undefined;
        dir?: string | undefined;
        framework?: string | undefined;
      },
    ): Promise<DetectBuildResponse> {
      const installationId = await installationFor(repoOwner, repoName);
      const inspector = inspectorFor(
        installationId,
        repoOwner,
        repoName,
        query.ref,
      );
      const workspace = await detectWorkspaceContext(inspector);
      // Resolved with no overrides: this is the form's placeholder set, which
      // is what the build runs when every override is off. The same function
      // resolves the real thing at enqueue, so the two cannot disagree.
      const resolved = await resolveBuildConfig(inspector, {
        rootDirectory: query.dir ?? "",
        framework: query.framework ?? null,
        workspace,
      });
      return { resolved, presets: DEPLOY_PRESETS, workspace };
    },

    /**
     * Badges for the repositories the picker is showing, not every repository
     * the installation exposes: this is one Contents call per repository
     * against the installation's rate limit, for a badge nobody is looking at
     * until they scroll to it.
     */
    async badges(repos: RepoBadgeRequest["repos"]): Promise<RepoBadge[]> {
      return Promise.all(
        repos.map(async (repo) => {
          // One repository the App cannot see must not fail the whole list — the
          // picker would then show no badges at all rather than the ones it has.
          try {
            const installationId = await installationFor(repo.owner, repo.name);
            const inspector = inspectorFor(
              installationId,
              repo.owner,
              repo.name,
              undefined,
            );
            const workspace = await detectWorkspaceContext(inspector);
            const detected = await detectBuildConfig(inspector, "", {
              workspace,
            });
            return {
              owner: repo.owner,
              name: repo.name,
              framework:
                detected.framework === "unknown" ? null : detected.framework,
              frameworkLabel:
                detected.framework === "unknown"
                  ? null
                  : detected.frameworkLabel,
              isTurbo: workspace.isTurbo,
            };
          } catch {
            return {
              owner: repo.owner,
              name: repo.name,
              framework: null,
              frameworkLabel: null,
              isTurbo: false,
            };
          }
        }),
      );
    },
  };
}

export type GithubBrowser = ReturnType<typeof createGithubBrowser>;
