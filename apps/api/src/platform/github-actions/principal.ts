import { githubTokenProfileSchema } from "@repo/schemas/platform";
import { z } from "zod";

export const GITHUB_SESSION_PREFIX = "gha:";

export const githubPrincipalSchema = z.object({
  profile: githubTokenProfileSchema,
  workspace: z.string(),
  repository: z.string(),
  workflow: z.string(),
  runId: z.string(),
  runAttempt: z.string(),
  actor: z.string(),
  ref: z.string(),
  sha: z.string(),
  /** Set when a release approval, not a per-workspace environment, let it apply. */
  approvedCommit: z.string().optional(),
  expiresAt: z.number(),
});
export type GithubPrincipal = z.infer<typeof githubPrincipalSchema>;

declare module "hono" {
  interface ContextVariableMap {
    /** Set only for a request authenticated by a GitHub Actions token. */
    githubActions: GithubPrincipal | undefined;
    /** Preconditions the guard imposes on a CI write, over the caller's own. */
    pinnedWrite: { ifMatch?: string; ifNoneMatch?: string } | undefined;
  }
}
