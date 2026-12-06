"use client";

import { parseResourceId, type Resource } from "@repo/schemas/platform";
import { TYPE_LABEL } from "@/lib/console/kinds";
import type { ReferenceCatalog } from "@/lib/console/reference-complete";
import type { ReferenceTargets } from "@/lib/console/settings-model";
import { ALL, estateQuery, secretsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const DATA_TYPES = new Set<string>([
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
]);

export function isDataResource(resource: Resource): boolean {
  return DATA_TYPES.has(resource.type);
}

/**
 * What a setting's references can point at, from the estate and every
 * secret: resolution (✓/✗) and the `@vault(` / `@resource(` completions.
 * `group` is the site's group; its vaults and data resources come first.
 */
export function useReferenceCatalog(group: string) {
  const estate = useQuery(estateQuery, ALL);
  const secrets = useQuery(secretsQuery, ALL);

  const secretEntries = (secrets.data ?? []).flatMap((secret) => {
    const parsed = parseResourceId(secret.id);
    const [vault, name] = parsed?.names ?? [];
    return vault !== undefined && name !== undefined
      ? [{ vault, secret: name, id: secret.id, group: secret.group }]
      : [];
  });
  const data = (estate.data ?? []).filter(isDataResource);

  const targets: ReferenceTargets = {
    secrets: secretEntries,
    resources: data.map((resource) => ({
      name: resource.name,
      group: resource.group,
      id: resource.id,
    })),
  };

  const vaults = (estate.data ?? [])
    .filter((resource) => resource.type === "Deniz.KeyVault/vaults")
    .sort(
      (a, b) =>
        Number(b.group === group) - Number(a.group === group) ||
        a.name.localeCompare(b.name),
    );

  const catalog: ReferenceCatalog = {
    vaults: vaults.map((vault) => ({
      name: vault.name,
      secrets: secretEntries
        .filter((entry) => entry.vault === vault.name)
        .map((entry) => entry.secret)
        .sort(),
    })),
    resources: data
      .filter((resource) => resource.group === group)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((resource) => ({
        name: resource.name,
        detail: TYPE_LABEL[resource.type],
      })),
  };

  return {
    targets,
    catalog,
    loading: estate.loading || secrets.loading,
  };
}
