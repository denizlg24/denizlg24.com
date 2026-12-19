import {
  formatResourceId,
  groupNameSchema,
  type ParsedResourceId,
  parseResourceId,
  type ResourceType,
} from "@repo/schemas/platform";

export function groupHref(group: string): string {
  return `/g/${group}`;
}

/**
 * `/resourceGroups/g/providers/P/t/n[/ct/cn]` -> `/g/g/P/t/n[/ct/cn]`: the
 * console URL mirrors the id. Null for anything that is not a resource id.
 */
export function resourceHref(id: string): string | null {
  const parsed = parseResourceId(id);
  if (!parsed) return null;
  const [, , group, , provider, ...rest] = id.split("/");
  return `/g/${group}/${provider}/${rest.join("/")}`;
}

/** The inverse of `resourceHref` for the route's segments. */
export function resourceIdFromSegments(
  group: string,
  segments: readonly string[],
): ParsedResourceId | null {
  const [provider, ...rest] = segments;
  if (provider === undefined) return null;
  return parseResourceId(
    `/resourceGroups/${group}/providers/${provider}/${rest.join("/")}`,
  );
}

export const PLATFORM_TABS = [
  { href: "/", label: "Overview" },
  { href: "/groups", label: "Groups" },
  { href: "/resources", label: "Resources" },
  { href: "/deployments", label: "Deployments" },
  { href: "/operations", label: "Operations" },
  { href: "/activity", label: "Activity" },
] as const;

export type ConsoleScope =
  | { kind: "platform" }
  /** `/infra/*`: redirected to Forge by next.config; never rendered. */
  | { kind: "infra" }
  | { kind: "group"; group: string }
  | {
      kind: "resource";
      group: string;
      id: ParsedResourceId;
      /** Set on a site's deployment page, which sits under the site. */
      deploymentId?: string;
    }
  /** A `/g/...` path that names no valid group or resource. */
  | { kind: "unknown" };

/** Which scope a pathname sits in; drives the crumb and the tab row. */
export function scopeOf(pathname: string): ConsoleScope {
  const segments = pathname.split("/").filter(Boolean);
  const [first, group, ...rest] = segments;
  if (first === "infra") return { kind: "infra" };
  if (first !== "g") return { kind: "platform" };
  if (group === undefined || !groupNameSchema.safeParse(group).success) {
    return { kind: "unknown" };
  }
  const [provider] = rest;
  if (provider === undefined || !provider.startsWith("Deniz.")) {
    return { kind: "group", group };
  }
  const deployment = parseDeploymentPath(group, rest);
  if (deployment) {
    return {
      kind: "resource",
      group,
      id: deployment.siteId,
      deploymentId: deployment.deploymentId,
    };
  }
  const path = parseResourcePath(group, rest);
  return path ? { kind: "resource", group, id: path.id } : { kind: "unknown" };
}

/** The resource tab a pathname shows; null outside the resource scope. */
export function resourceTabOf(pathname: string): ResourceTab | null {
  const [first, group, ...rest] = pathname.split("/").filter(Boolean);
  if (first !== "g" || group === undefined) return null;
  if (parseDeploymentPath(group, rest)) return "deployments";
  return parseResourcePath(group, rest)?.tab ?? null;
}

/** Whether a tab's route is the current one: exact for roots, prefix below. */
export function isTabActive(
  pathname: string,
  href: string,
  roots: readonly string[],
): boolean {
  if (roots.includes(href)) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export const RESOURCE_TABS = [
  "overview",
  "deployments",
  "logs",
  "console",
  "settings",
  "domains",
  "slots",
  "connection",
  "secrets",
  "keys",
  "versions",
  "runs",
  "references",
  "activity",
  "access",
  "json",
] as const;
export type ResourceTab = (typeof RESOURCE_TABS)[number];

export const RESOURCE_TAB_LABEL: Record<ResourceTab, string> = {
  overview: "Overview",
  deployments: "Deployments",
  logs: "Logs",
  console: "Console",
  settings: "Settings",
  domains: "Domains",
  slots: "Slots",
  connection: "Connection",
  secrets: "Secrets",
  keys: "Keys",
  versions: "Versions",
  runs: "Runs",
  references: "References",
  activity: "Activity",
  access: "Access",
  json: "JSON",
};

const DATA_TABS: readonly ResourceTab[] = ["connection"];

const TYPE_TABS: Partial<Record<ResourceType, readonly ResourceTab[]>> = {
  "Deniz.Web/sites": [
    "deployments",
    "logs",
    "console",
    "settings",
    "domains",
    "slots",
  ],
  "Deniz.Data/postgresDatabases": DATA_TABS,
  "Deniz.Data/mongoDatabases": DATA_TABS,
  "Deniz.Data/redisCaches": DATA_TABS,
  "Deniz.KeyVault/vaults": ["secrets", "keys"],
  "Deniz.KeyVault/vaults/secrets": ["versions"],
  "Deniz.Scheduler/jobs": ["runs"],
};

/**
 * Overview, the type's own tabs, Settings (every type has one: at least
 * General, Advanced and, where deletable, Danger zone), then the tabs every
 * resource has.
 */
export function tabsForType(type: ResourceType): ResourceTab[] {
  const own = TYPE_TABS[type] ?? [];
  return [
    "overview",
    ...own,
    ...(own.includes("settings") ? [] : (["settings"] as const)),
    "references",
    "activity",
    "access",
    "json",
  ];
}

function isResourceTab(value: string): value is ResourceTab {
  return RESOURCE_TABS.some((tab) => tab === value);
}

export interface ResourcePath {
  id: ParsedResourceId;
  tab: ResourceTab;
}

/**
 * The route's segments after the group: `[Provider, type, name, …]`. A
 * resource id always has an even number of segments after the provider, so an
 * odd trailing segment is the tab (`…/sites/api/settings`), and a child id
 * (`…/sites/api/domains/x.com`) never reads as one. Null when the id is
 * malformed or the tab does not exist for the type.
 */
export function parseResourcePath(
  group: string,
  segments: readonly string[],
): ResourcePath | null {
  const [, ...rest] = segments;
  const hasTab = rest.length % 2 === 1;
  const tabSegment = hasTab ? segments.at(-1) : undefined;
  const idSegments = hasTab ? segments.slice(0, -1) : segments;
  const id = resourceIdFromSegments(group, idSegments);
  if (!id) return null;
  if (tabSegment === undefined) return { id, tab: "overview" };
  if (
    !isResourceTab(tabSegment) ||
    tabSegment === "overview" ||
    !tabsForType(id.type).includes(tabSegment)
  ) {
    return null;
  }
  return { id, tab: tabSegment };
}

/** The console URL of a resource's tab; Overview is the bare resource URL. */
export function resourceTabHref(
  id: ParsedResourceId | string,
  tab: ResourceTab,
): string | null {
  const href = resourceHref(typeof id === "string" ? id : formatResourceId(id));
  if (href === null) return null;
  return tab === "overview" ? href : `${href}/${tab}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeploymentPath {
  siteId: ParsedResourceId;
  deploymentId: string;
}

/**
 * `[Deniz.Web, sites, {site}, deployments, {uuid}]`: a site's deployment
 * page. Checked before the resource parse, whose child shape it also fits.
 * Null for anything else, including a non-uuid last segment.
 */
export function parseDeploymentPath(
  group: string,
  segments: readonly string[],
): DeploymentPath | null {
  if (segments.length !== 5) return null;
  const [provider, type, site, tab, deploymentId] = segments;
  if (provider !== "Deniz.Web" || type !== "sites" || tab !== "deployments") {
    return null;
  }
  if (site === undefined || deploymentId === undefined) return null;
  if (!UUID.test(deploymentId)) return null;
  const siteId = resourceIdFromSegments(group, [provider, type, site]);
  return siteId ? { siteId, deploymentId: deploymentId.toLowerCase() } : null;
}

/** A deployment's page under its site; null when `siteId` is not a site id. */
export function deploymentHref(
  siteId: ParsedResourceId | string,
  deploymentId: string,
): string | null {
  const parsed = typeof siteId === "string" ? parseResourceId(siteId) : siteId;
  if (parsed?.type !== "Deniz.Web/sites") return null;
  const base = resourceTabHref(parsed, "deployments");
  return base ? `${base}/${deploymentId}` : null;
}

function withGroup(path: string, group: string | null | undefined): string {
  return group
    ? `${path}${path.includes("?") ? "&" : "?"}group=${encodeURIComponent(group)}`
    : path;
}

/** The schema-driven create form for a type: `/new?type=…[&group=…]`. */
export function createFormHref(type: string, group?: string | null): string {
  return withGroup(`/new?type=${encodeURIComponent(type)}`, group);
}

/** Where "new <type>" goes: sites import from Git, everything else is the form. */
export function newResourceHref(type: string, group?: string | null): string {
  return type === "Deniz.Web/sites"
    ? withGroup("/new/site", group)
    : createFormHref(type, group);
}

/** The import configure page for one repository. */
export function importRepoHref(
  owner: string,
  repo: string,
  group?: string | null,
): string {
  return withGroup(
    `/new/site/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    group,
  );
}
