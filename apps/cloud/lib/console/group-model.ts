import {
  parseResourceId,
  type Resource,
  type ResourceReference,
  type ResourceType,
} from "@repo/schemas/platform";
import { expiringSecrets } from "./estate";
import {
  KINDS,
  type Kind,
  kindOf,
  LANE_OF_KIND,
  LANES,
  topLevelId,
  topLevelOf,
} from "./kinds";
import type { LaneEdgeInput, LaneNodeInput } from "./lanes";

export interface GroupRow {
  resource: Resource;
  /** Slots under a site; empty for everything else. */
  children: Resource[];
  /** Vaults only. */
  secretCount: number;
  expiringCount: number;
  /** Distinct top-level resources that read this one. */
  usedBy: number;
  /** Distinct top-level resources this one reads. */
  uses: number;
}

export interface MapNodeMeta {
  id: string;
  name: string;
  type: ResourceType;
  kind: Kind;
  group: string;
  /** In another group: drawn dashed, labelled with its group. */
  ghost: boolean;
  resource: Resource | null;
}

export interface GroupModel {
  sections: { kind: Kind; rows: GroupRow[] }[];
  nodes: LaneNodeInput[];
  edges: LaneEdgeInput[];
  meta: Map<string, MapNodeMeta>;
}

/** Ghost nodes sort after the group's own in every lane. */
export const GHOST_BLOCK = 9;

/** Within the first lane, sites come before external consumers. */
function blockOf(kind: Kind): number {
  return kind === "external" ? 1 : 0;
}

/**
 * The group page's data in one pass: list sections in fixed kind order, and
 * the lanes map's nodes and edges with every reference collapsed onto the
 * top-level resources at its ends (a site reading three secrets of a vault is
 * one site→vault edge). References that leave the group end in ghost nodes.
 */
export function buildGroupModel(input: {
  group: string;
  resources: readonly Resource[];
  slots: readonly Resource[];
  secrets: readonly Resource[];
  references: readonly ResourceReference[];
  now: number;
}): GroupModel {
  const own = new Map(
    input.resources.map((resource) => [resource.id, resource]),
  );

  const edgeKeys = new Set<string>();
  const edges: LaneEdgeInput[] = [];
  const meta = new Map<string, MapNodeMeta>();

  for (const resource of input.resources) {
    meta.set(resource.id, {
      id: resource.id,
      name: resource.name,
      type: resource.type,
      kind: kindOf(resource.type),
      group: resource.group,
      ghost: false,
      resource,
    });
  }

  for (const reference of input.references) {
    const from = topLevelId(reference.from);
    const to = topLevelId(reference.to);
    if (from === null || to === null || from === to) continue;
    for (const id of [from, to]) {
      if (meta.has(id)) continue;
      const parsed = parseResourceId(id);
      if (!parsed) continue;
      const top = topLevelOf(parsed);
      meta.set(id, {
        id,
        name: top.names[0] ?? id,
        type: top.type,
        kind: kindOf(top.type),
        group: top.group,
        ghost: top.group !== input.group || !own.has(id),
        resource: own.get(id) ?? null,
      });
    }
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ from, to });
  }

  const usedBy = new Map<string, number>();
  const uses = new Map<string, number>();
  for (const edge of edges) {
    usedBy.set(edge.to, (usedBy.get(edge.to) ?? 0) + 1);
    uses.set(edge.from, (uses.get(edge.from) ?? 0) + 1);
  }

  const secretsByVault = new Map<string, Resource[]>();
  for (const secret of input.secrets) {
    const vault = topLevelId(secret.id);
    if (vault)
      secretsByVault.set(vault, [...(secretsByVault.get(vault) ?? []), secret]);
  }
  const slotsBySite = new Map<string, Resource[]>();
  for (const slot of input.slots) {
    const site = topLevelId(slot.id);
    if (site) slotsBySite.set(site, [...(slotsBySite.get(site) ?? []), slot]);
  }

  const sections = KINDS.map((kind) => ({
    kind,
    rows: input.resources
      .filter((resource) => kindOf(resource.type) === kind)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((resource): GroupRow => {
        const secrets = secretsByVault.get(resource.id) ?? [];
        return {
          resource,
          children: (slotsBySite.get(resource.id) ?? []).sort((a, b) =>
            a.name < b.name ? -1 : 1,
          ),
          secretCount: secrets.length,
          expiringCount: expiringSecrets(secrets, input.now).length,
          usedBy: usedBy.get(resource.id) ?? 0,
          uses: uses.get(resource.id) ?? 0,
        };
      }),
  })).filter((section) => section.rows.length > 0);

  const nodes: LaneNodeInput[] = [...meta.values()].map((node) => ({
    id: node.id,
    lane: LANES.indexOf(LANE_OF_KIND[node.kind]),
    block: node.ghost ? GHOST_BLOCK : blockOf(node.kind),
    sortKey: `${KINDS.indexOf(node.kind)}:${node.name}`,
  }));

  return { sections, nodes, edges, meta };
}
