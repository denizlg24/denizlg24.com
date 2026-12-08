import type { AuthVariables, Database } from "@repo/cloud-core";
import { GithubApiError } from "@repo/cloud-core/deploy";
import {
  listSitesByRepository,
  sitesForRepository,
} from "@repo/cloud-core/platform";
import {
  githubBadgesRequestSchema,
  githubDetectQuerySchema,
  githubRepositoryParamsSchema,
  githubTreeQuerySchema,
} from "@repo/schemas/platform";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  GithubAppUnavailableError,
  type GithubBrowser,
} from "../deploy/github-browse";
import { jsonBody } from "./http";

export interface GithubRouteOptions {
  db: Database;
  /** Null when the process has no GitHub wiring at all; every route then says unconfigured. */
  github: GithubBrowser | null;
}

/**
 * GitHub's own 403, 404 and 429 describe the request and pass through; any
 * other failure is an upstream fault, which a 500 would misreport as a bug
 * here.
 */
function upstreamStatus(error: GithubApiError): 403 | 404 | 429 | 502 {
  return error.status === 403 || error.status === 404 || error.status === 429
    ? error.status
    : 502;
}

/** Maps the two GitHub failures to the wire; anything else reaches the app's handler. */
export function guarded(
  handler: (context: Context) => Promise<Response>,
): (context: Context) => Promise<Response> {
  return async (context) => {
    try {
      return await handler(context);
    } catch (error) {
      if (error instanceof GithubAppUnavailableError) {
        return context.json(
          { error: { code: "GITHUB_NOT_CONFIGURED", message: error.message } },
          503,
        );
      }
      if (error instanceof GithubApiError) {
        return context.json(
          { error: { code: "GITHUB_ERROR", message: error.message } },
          upstreamStatus(error),
        );
      }
      throw error;
    }
  };
}

/**
 * The repository picker's data under `/platform/v1/github`, read through the
 * same browser the Forge routes use. Registered before the generic resource
 * routes, whose `/resourceGroups/...` paths these never overlap but whose
 * catch-alls they must not be read as.
 */
export function githubRoutes(options: GithubRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  function configured(): GithubBrowser {
    if (!options.github?.configured) throw new GithubAppUnavailableError();
    return options.github;
  }

  function repositoryOf(context: Context) {
    return githubRepositoryParamsSchema.parse(context.req.param());
  }

  app.get(
    "/github/connection",
    guarded(async (context) =>
      context.json(
        // Installations stored by an earlier sync are stale once the App is
        // gone from the environment; listing them beside `configured: false`
        // would offer repositories nothing can read.
        options.github?.configured
          ? await options.github.connection()
          : { installUrl: null, configured: false, installations: [] },
      ),
    ),
  );

  app.post(
    "/github/installations/sync",
    guarded(async (context) =>
      context.json(await configured().syncInstallations()),
    ),
  );

  app.get(
    "/github/repositories",
    guarded(async (context) => {
      const github = configured();
      const [repositories, sites] = await Promise.all([
        github.listRepositories(),
        listSitesByRepository(db),
      ]);
      return context.json(
        repositories.map((repository) => ({
          owner: repository.owner,
          name: repository.name,
          fullName: repository.fullName,
          private: repository.private,
          defaultBranch: repository.defaultBranch,
          pushedAt: repository.pushedAt,
          description: repository.description,
          installationId: repository.installationId,
          sites: sitesForRepository(sites, repository.owner, repository.name),
        })),
      );
    }),
  );

  app.get(
    "/github/repositories/:owner/:repo/branches",
    guarded(async (context) => {
      const github = configured();
      const { owner, repo } = repositoryOf(context);
      return context.json(await github.listBranches(owner, repo));
    }),
  );

  app.get(
    "/github/repositories/:owner/:repo/tree",
    guarded(async (context) => {
      const github = configured();
      const { owner, repo } = repositoryOf(context);
      const query = githubTreeQuerySchema.parse(context.req.query());
      return context.json(
        await github.listTree(owner, repo, {
          path: query.path,
          ref: query.ref,
        }),
      );
    }),
  );

  app.get(
    "/github/repositories/:owner/:repo/detect",
    guarded(async (context) => {
      const github = configured();
      const { owner, repo } = repositoryOf(context);
      const query = githubDetectQuerySchema.parse(context.req.query());
      return context.json(await github.detect(owner, repo, query));
    }),
  );

  app.post(
    "/github/badges",
    guarded(async (context) => {
      const github = configured();
      const body = githubBadgesRequestSchema.parse(await jsonBody(context));
      return context.json(await github.badges(body.repos));
    }),
  );

  return app;
}
