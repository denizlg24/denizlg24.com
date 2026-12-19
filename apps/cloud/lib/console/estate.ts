import {
  PLATFORM_GROUP,
  type ProvisioningState,
  type Resource,
  type ResourceGroup,
} from "@repo/schemas/platform";
import { KINDS, type Kind, kindOf } from "./kinds";

export type Health = "failed" | "busy" | "good" | "empty";

const HEALTH_RANK: Record<Health, number> = {
  failed: 3,
  busy: 2,
  good: 1,
  empty: 0,
};

export function stateHealth(state: ProvisioningState): Health {
  if (state === "Failed") return "failed";
  if (state === "Succeeded") return "good";
  return "busy";
}

/** The worst state among the resources; `empty` when there are none. */
export function worstHealth(resources: readonly Resource[]): Health {
  let worst: Health = "empty";
  for (const resource of resources) {
    const health = stateHealth(resource.provisioningState);
    if (HEALTH_RANK[health] > HEALTH_RANK[worst]) worst = health;
  }
  return worst;
}

export interface GroupSummary {
  group: ResourceGroup;
  product: string | null;
  stage: string | null;
  counts: Partial<Record<Kind, number>>;
  total: number;
  health: Health;
  /** The latest write to the group or any resource in it. */
  lastModifiedAt: string;
}

export function summarizeGroups(
  groups: readonly ResourceGroup[],
  resources: readonly Resource[],
): GroupSummary[] {
  const byGroup = new Map<string, Resource[]>();
  for (const resource of resources) {
    byGroup.set(resource.group, [
      ...(byGroup.get(resource.group) ?? []),
      resource,
    ]);
  }
  return groups.map((group) => {
    const members = byGroup.get(group.name) ?? [];
    const counts: Partial<Record<Kind, number>> = {};
    for (const resource of members) {
      const kind = kindOf(resource.type);
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    const lastModifiedAt = members.reduce(
      (latest, resource) =>
        resource.systemData.lastModifiedAt > latest
          ? resource.systemData.lastModifiedAt
          : latest,
      group.systemData.lastModifiedAt,
    );
    return {
      group,
      product: group.tags.product ?? null,
      stage: group.tags.stage ?? null,
      counts,
      total: members.length,
      health: worstHealth(members),
      lastModifiedAt,
    };
  });
}

/** Kinds present in a summary, in list order, with their counts. */
export function composition(
  counts: Partial<Record<Kind, number>>,
): [Kind, number][] {
  return KINDS.flatMap((kind): [Kind, number][] => {
    const count = counts[kind];
    return count ? [[kind, count]] : [];
  });
}

const STAGE_ORDER = ["prod", "staging", "dev"];

/** prod, staging, dev, then any other stage alphabetically. */
export function compareStages(a: string, b: string): number {
  const rankA = STAGE_ORDER.indexOf(a);
  const rankB = STAGE_ORDER.indexOf(b);
  if (rankA !== -1 || rankB !== -1) {
    if (rankA === -1) return 1;
    if (rankB === -1) return -1;
    return rankA - rankB;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface MatrixRow {
  product: string;
  /** The platform's own group, pinned first. */
  system: boolean;
  cells: Record<string, GroupSummary[]>;
  lastModifiedAt: string;
  health: Health;
}

export interface Matrix {
  stages: string[];
  rows: MatrixRow[];
  /** Groups without a product or stage tag. */
  other: GroupSummary[];
}

export type MatrixSort = "name" | "recent";

/**
 * Products as rows, stages as columns. Each cell holds the groups tagged with
 * that product and stage (normally one). `platform` is pinned first whatever
 * the sort; ties fall back to the product name.
 */
export function buildMatrix(
  summaries: readonly GroupSummary[],
  sort: MatrixSort = "name",
): Matrix {
  const rows = new Map<string, MatrixRow>();
  const other: GroupSummary[] = [];
  const stages = new Set<string>();

  for (const summary of summaries) {
    const { product, stage } = summary;
    if (product === null || stage === null) {
      other.push(summary);
      continue;
    }
    stages.add(stage);
    const row = rows.get(product) ?? {
      product,
      system: false,
      cells: {},
      lastModifiedAt: summary.lastModifiedAt,
      health: "empty",
    };
    row.cells[stage] = [...(row.cells[stage] ?? []), summary].sort((a, b) =>
      a.group.name < b.group.name ? -1 : 1,
    );
    if (summary.group.name === PLATFORM_GROUP) row.system = true;
    if (summary.lastModifiedAt > row.lastModifiedAt) {
      row.lastModifiedAt = summary.lastModifiedAt;
    }
    if (HEALTH_RANK[summary.health] > HEALTH_RANK[row.health]) {
      row.health = summary.health;
    }
    rows.set(product, row);
  }

  const ordered = [...rows.values()].sort((a, b) => {
    if (a.system !== b.system) return a.system ? -1 : 1;
    if (sort === "recent" && a.lastModifiedAt !== b.lastModifiedAt) {
      return a.lastModifiedAt > b.lastModifiedAt ? -1 : 1;
    }
    return a.product < b.product ? -1 : a.product > b.product ? 1 : 0;
  });

  return {
    stages: [...stages].sort(compareStages),
    rows: ordered,
    other: other.sort((a, b) => (a.group.name < b.group.name ? -1 : 1)),
  };
}

/** Secrets whose expiry is past or within `days`, soonest first. */
export function expiringSecrets(
  secrets: readonly Resource[],
  now: number,
  days = 14,
): { secret: Resource; expiresAt: string }[] {
  const horizon = now + days * 86_400_000;
  return secrets
    .flatMap((secret) => {
      if (secret.type !== "Deniz.KeyVault/vaults/secrets") return [];
      const { expiresAt, enabled } = secret.properties;
      if (!enabled || expiresAt === null) return [];
      return Date.parse(expiresAt) <= horizon ? [{ secret, expiresAt }] : [];
    })
    .sort((a, b) => (a.expiresAt < b.expiresAt ? -1 : 1));
}
