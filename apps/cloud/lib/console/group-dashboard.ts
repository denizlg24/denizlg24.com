import type {
  DeploymentFeedItem,
  Resource,
  SiteResource,
} from "@repo/schemas/platform";
import { KINDS, kindOf } from "./kinds";
import { type SiteSummary, summarizeSite } from "./site-summary";

export interface SiteCard {
  site: SiteResource;
  summary: SiteSummary;
}

function isSite(resource: Resource): resource is SiteResource {
  return resource.type === "Deniz.Web/sites";
}

function ownedBy(siteId: string) {
  return (item: { id: string }) => item.id.startsWith(`${siteId}/`);
}

/**
 * One card per site in the group, each summarised from its own deployments
 * (matched on `siteId`) and domains (children of the site id). Ordered by
 * the most recent deployment, newest first; sites never deployed go last,
 * by name.
 */
export function siteCards(
  resources: readonly Resource[],
  deployments: readonly DeploymentFeedItem[],
  domains: readonly Resource[],
): SiteCard[] {
  const cards = resources.filter(isSite).map((site) => ({
    site,
    summary: summarizeSite(
      deployments.filter((item) => item.siteId === site.id),
      domains.filter(ownedBy(site.id)),
    ),
  }));
  const latestAt = (card: SiteCard) =>
    card.summary.latest ? Date.parse(card.summary.latest.createdAt) : null;
  return cards.sort((a, b) => {
    const x = latestAt(a);
    const y = latestAt(b);
    if (x !== null && y !== null && x !== y) return y - x;
    if (x === null && y !== null) return 1;
    if (x !== null && y === null) return -1;
    return a.site.name.localeCompare(b.site.name);
  });
}

/** Every non-site resource, in the group page's kind order, then by name. */
export function serviceResources(resources: readonly Resource[]): Resource[] {
  return resources
    .filter((resource) => !isSite(resource))
    .sort(
      (a, b) =>
        KINDS.indexOf(kindOf(a.type)) - KINDS.indexOf(kindOf(b.type)) ||
        a.name.localeCompare(b.name),
    );
}
