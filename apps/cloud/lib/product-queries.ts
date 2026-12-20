import { z } from "zod";
import { createQuery } from "./platform-store";
import { github } from "./product-api";
import type {
  DetectBuildResponse,
  GithubBranch,
  GithubConnection,
  GithubRepository,
  GithubTreeEntry,
  RepoBadge,
} from "./product-schemas";

export const githubConnectionQuery = createQuery<GithubConnection>(() =>
  github.connection(),
);

export const githubRepositoriesQuery = createQuery<GithubRepository[]>(() =>
  github.repositories(),
);

/** Key: `owner/repo`. */
export const githubBranchesQuery = createQuery<GithubBranch[]>((key) => {
  const [owner = "", repo = ""] = key.split("/");
  return github.branches(owner, repo);
});

const keyFields = z.array(z.string());

function encodeKey(fields: readonly string[]): string {
  return JSON.stringify(fields);
}

function decodeKey(key: string): string[] {
  return keyFields.parse(JSON.parse(key));
}

export function treeKey(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): string {
  return encodeKey([owner, repo, ref, path]);
}

export const githubTreeQuery = createQuery<GithubTreeEntry[]>((key) => {
  const [owner = "", repo = "", ref = "", path = ""] = decodeKey(key);
  return github.tree(owner, repo, {
    ref: ref || undefined,
    path: path || undefined,
  });
});

export function detectKey(
  owner: string,
  repo: string,
  ref: string,
  dir: string,
  framework: string | null,
): string {
  return encodeKey([owner, repo, ref, dir, framework ?? ""]);
}

export const githubDetectQuery = createQuery<DetectBuildResponse>((key) => {
  const [owner = "", repo = "", ref = "", dir = "", framework = ""] =
    decodeKey(key);
  return github.detect(owner, repo, {
    ref: ref || undefined,
    dir: dir || undefined,
    framework: framework || undefined,
  });
});

const BADGE_BATCH = 30;
const pending = new Map<
  string,
  { resolve: (badge: RepoBadge | null) => void; reject: (e: unknown) => void }[]
>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

async function flushBadges(): Promise<void> {
  flushTimer = null;
  const keys = [...pending.keys()];
  const waiting = new Map(pending);
  pending.clear();
  for (let start = 0; start < keys.length; start += BADGE_BATCH) {
    const batch = keys.slice(start, start + BADGE_BATCH);
    const repos = batch.map((key) => {
      const [owner = "", name = ""] = key.split("/");
      return { owner, name };
    });
    try {
      const badges = await github.badges(repos);
      const byKey = new Map(
        badges.map((badge) => [
          `${badge.owner}/${badge.name}`.toLowerCase(),
          badge,
        ]),
      );
      for (const key of batch) {
        const badge = byKey.get(key.toLowerCase()) ?? null;
        for (const waiter of waiting.get(key) ?? []) waiter.resolve(badge);
      }
    } catch (error) {
      for (const key of batch) {
        for (const waiter of waiting.get(key) ?? []) waiter.reject(error);
      }
    }
  }
}

/**
 * One repository's framework badge, key `owner/name`. Rows that mount in the
 * same tick share one `POST /github/badges` (30 per call), so only the
 * repositories on screen are ever peeked at.
 */
export const repoBadgeQuery = createQuery<RepoBadge | null>(
  (key) =>
    new Promise((resolve, reject) => {
      pending.set(key, [...(pending.get(key) ?? []), { resolve, reject }]);
      flushTimer ??= setTimeout(() => void flushBadges(), 30);
    }),
);
