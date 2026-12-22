/** The fields repository filtering reads; `GithubRepository` satisfies it. */
export interface PickableRepository {
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  pushedAt: string | null;
  private: boolean;
  sites: readonly { group: string; name: string }[];
}

export const REPO_SORT_KEYS = ["pushed", "name"] as const;
export type RepoSortKey = (typeof REPO_SORT_KEYS)[number];

export const REPO_USAGE = ["new", "imported"] as const;
export type RepoUsage = (typeof REPO_USAGE)[number];

export interface RepoFilter {
  /** Case-insensitive substring of `owner/name` or the description. */
  query?: string;
  /** Owners to keep (case-insensitive); empty keeps every owner. */
  owners?: readonly string[];
  /** `new`: no site builds from it yet; `imported`: at least one does. */
  usage?: RepoUsage | null;
  visibility?: "public" | "private" | null;
}

function pushedTime(repo: PickableRepository): number {
  if (repo.pushedAt === null) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(repo.pushedAt);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

function byName(a: PickableRepository, b: PickableRepository): number {
  return a.fullName.toLowerCase().localeCompare(b.fullName.toLowerCase());
}

/** Newest push first, then by full name; repositories never pushed sort last. */
export function compareByPushed(
  a: PickableRepository,
  b: PickableRepository,
): number {
  const diff = pushedTime(b) - pushedTime(a);
  if (diff !== 0 && !Number.isNaN(diff)) return diff;
  return byName(a, b);
}

export function matchesRepository(
  repo: PickableRepository,
  filter: RepoFilter,
): boolean {
  const owners = (filter.owners ?? []).map((owner) => owner.toLowerCase());
  if (owners.length > 0 && !owners.includes(repo.owner.toLowerCase())) {
    return false;
  }
  if (filter.usage === "new" && repo.sites.length > 0) return false;
  if (filter.usage === "imported" && repo.sites.length === 0) return false;
  if (filter.visibility === "private" && !repo.private) return false;
  if (filter.visibility === "public" && repo.private) return false;
  const needle = filter.query?.trim().toLowerCase() ?? "";
  if (needle === "") return true;
  return (
    repo.fullName.toLowerCase().includes(needle) ||
    (repo.description?.toLowerCase().includes(needle) ?? false)
  );
}

/**
 * The picker's rows: filtered, then sorted. `pushed` descending is newest
 * first (the default) and ascending oldest first; `name` ascending is A→Z by
 * `owner/name`. Never mutates `repos`.
 */
export function filterRepositories<T extends PickableRepository>(
  repos: readonly T[],
  filter: RepoFilter,
  sort: { key: RepoSortKey; desc: boolean } = { key: "pushed", desc: true },
): T[] {
  const kept = repos.filter((repo) => matchesRepository(repo, filter));
  if (sort.key === "pushed") {
    return kept.sort((a, b) =>
      sort.desc ? compareByPushed(a, b) : compareByPushed(b, a),
    );
  }
  return kept.sort((a, b) => (sort.desc ? byName(b, a) : byName(a, b)));
}

/** Every owner with how many repositories it has, most first, then A→Z. */
export function repositoryOwners(
  repos: readonly PickableRepository[],
): { owner: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const repo of repos) {
    counts.set(repo.owner, (counts.get(repo.owner) ?? 0) + 1);
  }
  return [...counts]
    .map(([owner, count]) => ({ owner, count }))
    .sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));
}

/** The `limit` most recently pushed repositories, for the chooser's inline list. */
export function recentRepositories<T extends PickableRepository>(
  repos: readonly T[],
  limit = 5,
): T[] {
  return [...repos].sort(compareByPushed).slice(0, Math.max(0, limit));
}

/** `group/name` for every site built from the repository, in the API's order. */
export function importedAs(repo: PickableRepository): string[] {
  return repo.sites.map((site) => `${site.group}/${site.name}`);
}
