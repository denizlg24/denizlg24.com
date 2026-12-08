import { and, eq, isNull } from "drizzle-orm";

import type { Database } from "../db";
import { rmResourceGroups, rmResources } from "../db/platform-schema";

export interface RepositorySite {
  group: string;
  name: string;
}

function repositoryKey(owner: string, name: string): string {
  return `${owner.toLowerCase()}/${name.toLowerCase()}`;
}

/** Live registry sites by the repository they build, keyed `owner/name` in lower case. */
export async function listSitesByRepository(
  db: Database,
): Promise<Map<string, RepositorySite[]>> {
  const rows = await db
    .select({
      group: rmResourceGroups.name,
      name: rmResources.name,
      properties: rmResources.properties,
    })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResourceGroups.id, rmResources.groupId))
    .where(
      and(
        eq(rmResources.type, "Deniz.Web/sites"),
        isNull(rmResources.parentId),
        isNull(rmResources.deletedAt),
      ),
    );
  const byRepository = new Map<string, RepositorySite[]>();
  for (const row of rows) {
    const repository = repositoryOf(row.properties);
    if (!repository) continue;
    const key = repositoryKey(repository.owner, repository.name);
    const sites = byRepository.get(key) ?? [];
    sites.push({ group: row.group, name: row.name });
    byRepository.set(key, sites);
  }
  return byRepository;
}

export function sitesForRepository(
  sites: ReadonlyMap<string, RepositorySite[]>,
  owner: string,
  name: string,
): RepositorySite[] {
  return sites.get(repositoryKey(owner, name)) ?? [];
}

function repositoryOf(
  properties: Record<string, unknown>,
): { owner: string; name: string } | null {
  const { repository } = properties;
  if (typeof repository !== "object" || repository === null) return null;
  const owner = "owner" in repository ? repository.owner : null;
  const name = "name" in repository ? repository.name : null;
  return typeof owner === "string" && typeof name === "string"
    ? { owner, name }
    : null;
}
