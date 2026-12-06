import {
  groupNameSchema,
  type ParsedResourceId,
  parseResourceId,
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
] as const;

export const INFRA_PAGES = [
  { href: "/infra", label: "Host" },
  { href: "/infra/engines", label: "Engines" },
  { href: "/infra/disks", label: "Disks" },
  { href: "/infra/storage", label: "Storage" },
  { href: "/infra/tasks", label: "Tasks" },
  { href: "/infra/terminal", label: "Terminal" },
  { href: "/infra/users", label: "Users" },
  { href: "/infra/activity", label: "Activity" },
  { href: "/infra/settings", label: "Settings" },
] as const;

export type ConsoleScope =
  | { kind: "platform" }
  | { kind: "infra" }
  | { kind: "group"; group: string }
  | { kind: "resource"; group: string; id: ParsedResourceId }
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
  const id = resourceIdFromSegments(group, rest);
  return id ? { kind: "resource", group, id } : { kind: "unknown" };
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
