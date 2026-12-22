"use client";

import { ThemeToggle } from "@repo/cloud-ui/theme";
import { formatResourceId, type Resource } from "@repo/schemas/platform";
import { CommandItem } from "@repo/ui/command";
import { Kbd } from "@repo/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  Boxes,
  ChevronsUpDown,
  History,
  House,
  LayoutGrid,
  LogOut,
  type LucideIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rocket,
  Search,
  Settings,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { useSession } from "@/components/session-provider";
import {
  compareStages,
  type GroupSummary,
  summarizeGroups,
} from "@/lib/console/estate";
import { KINDS, kindOf, TYPE_LABEL, topLevelOf } from "@/lib/console/kinds";
import {
  type ConsoleScope,
  groupHref,
  isTabActive,
  PLATFORM_TABS,
  resourceHref,
  scopeOf,
} from "@/lib/console/routes";
import {
  ALL,
  estateQuery,
  groupContentsQuery,
  groupsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ComboboxList, type ComboboxOption } from "./combobox";
import { HealthDot, LogoMark, StateDot } from "./glyphs";
import { GroupIcon, SiteFavicon } from "./group-icon";
import { OperationsIndicator } from "./operations-indicator";

const NAV_ICON: Record<(typeof PLATFORM_TABS)[number]["href"], LucideIcon> = {
  "/": House,
  "/groups": LayoutGrid,
  "/resources": Boxes,
  "/deployments": Rocket,
  "/operations": Workflow,
  "/activity": History,
};

/** Square, full-bleed rows: the sidebar's one item shape. */
const ITEM =
  "relative flex h-8 w-full items-center gap-2.5 px-4 text-[13px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:bg-surface focus-visible:text-accent-strong focus-visible:outline-none";
const ITEM_ACTIVE =
  "bg-surface font-medium text-accent-strong before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-strong";
const RAIL_ITEM = "justify-center px-0";

const ALL_GROUPS = "__all";
const NEW_GROUP = "__new";

function switcherOptions(summaries: GroupSummary[]): ComboboxOption[] {
  const sorted = [...summaries].sort(
    (a, b) =>
      (a.product ?? "~").localeCompare(b.product ?? "~") ||
      compareStages(a.stage ?? "", b.stage ?? "") ||
      a.group.name.localeCompare(b.group.name),
  );
  return [
    {
      value: ALL_GROUPS,
      label: "All groups",
      icon: <LayoutGrid className="size-3.5" />,
      hint: summaries.length,
    },
    ...sorted.map((summary) => ({
      value: summary.group.name,
      label: summary.group.name,
      group: summary.product ?? "Other",
      keywords: Object.values(summary.group.tags),
      icon: (
        <span className="relative">
          <GroupIcon name={summary.group.name} size="sm" />
          <HealthDot
            health={summary.health}
            className="absolute -right-0.5 -bottom-0.5 size-1.5 ring-2 ring-popover"
          />
        </span>
      ),
      hint: summary.stage ?? undefined,
    })),
  ];
}

function GroupSwitcher({
  group,
  collapsed,
}: {
  group: string | null;
  collapsed: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const summaries = summarizeGroups(groups.data ?? [], estate.data ?? []);
  const current = group
    ? summaries.find((summary) => summary.group.name === group)
    : undefined;
  const secondary = group
    ? [current?.product, current?.stage].filter(Boolean).join(" · ") || "Group"
    : groups.data
      ? `${summaries.length} groups`
      : "Platform";
  const label = group ?? "All groups";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Switch group, current ${label}`}
          title={collapsed ? label : undefined}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md text-left transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none data-[state=open]:bg-surface",
            collapsed ? "size-9 justify-center" : "h-11 px-2",
          )}
        >
          <span className="relative">
            <GroupIcon name={group} />
            {current ? (
              <HealthDot
                health={current.health}
                className="absolute -right-0.5 -bottom-0.5 size-2 ring-2 ring-background"
              />
            ) : null}
          </span>
          {collapsed ? null : (
            <>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-medium text-accent-strong">
                  {label}
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {secondary}
                </span>
              </span>
              <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={collapsed ? "right" : "bottom"}
        align="start"
        sideOffset={6}
        className="w-72 p-0"
      >
        <ComboboxList
          options={switcherOptions(summaries)}
          selected={[group ?? ALL_GROUPS]}
          placeholder="Find group"
          emptyLabel={groups.loading ? "Loading" : "No matches"}
          onSelect={(value) => {
            setOpen(false);
            router.push(value === ALL_GROUPS ? "/groups" : groupHref(value));
          }}
          footer={
            <CommandItem
              value={NEW_GROUP}
              keywords={["new", "create", "group"]}
              onSelect={() => {
                setOpen(false);
                router.push("/new?type=group");
              }}
              className="h-8 gap-2 py-0 text-[13px] text-muted-foreground"
            >
              <Plus className="size-3.5" />
              New group
            </CommandItem>
          }
        />
      </PopoverContent>
    </Popover>
  );
}

function byKindThenName(a: Resource, b: Resource): number {
  return (
    KINDS.indexOf(kindOf(a.type)) - KINDS.indexOf(kindOf(b.type)) ||
    a.name.localeCompare(b.name)
  );
}

function GroupResources({
  group,
  currentId,
}: {
  group: string;
  currentId: string | null;
}) {
  const contents = useQuery(groupContentsQuery, group);
  const resources = [...(contents.data?.resources ?? [])].sort(byKindThenName);

  return (
    <section aria-label={`${group} resources`} className="flex flex-col">
      <h2 className="flex items-center gap-2 px-4 pb-1.5 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
        <Link
          href={groupHref(group)}
          className="min-w-0 truncate font-mono normal-case tracking-normal transition-colors hover:text-accent-strong"
        >
          {group}
        </Link>
        <span className="tabular-nums text-muted-foreground/70">
          {contents.data ? resources.length : null}
        </span>
        <span className="h-px flex-1 bg-border" />
      </h2>
      {contents.data ? (
        resources.length === 0 ? (
          <p className="px-4 py-1 text-xs text-muted-foreground">—</p>
        ) : (
          <ul className="flex flex-col">
            {resources.map((resource) => {
              const href = resourceHref(resource.id);
              const active = resource.id === currentId;
              if (!href) return null;
              return (
                <li key={resource.id}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    title={`${resource.name} · ${TYPE_LABEL[resource.type]}`}
                    className={cn(ITEM, "h-7", active && ITEM_ACTIVE)}
                  >
                    <ResourceMark
                      type={resource.type}
                      framework={frameworkOf(resource)}
                      size="sm"
                      className={
                        active ? "text-accent-strong" : "text-muted-foreground"
                      }
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {resource.name}
                    </span>
                    {resource.type === "Deniz.Web/sites" ? (
                      <SiteFavicon
                        group={group}
                        siteId={resource.id}
                        name={resource.name}
                        className="size-3.5"
                      />
                    ) : null}
                    <StateDot state={resource.provisioningState} />
                  </Link>
                </li>
              );
            })}
          </ul>
        )
      ) : contents.error ? (
        <p className="px-4 py-1 text-xs text-status-critical">
          {contents.error}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5 px-4 py-1.5">
          {[70, 55, 80, 45].map((width) => (
            <Skeleton
              key={width}
              className="h-3"
              style={{ width: `${width}%` }}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function scopeGroup(scope: ConsoleScope): string | null {
  return scope.kind === "group" || scope.kind === "resource"
    ? scope.group
    : null;
}

export function SidebarContent({
  collapsed = false,
  onSearch,
  onToggleCollapsed,
}: {
  collapsed?: boolean;
  onSearch: () => void;
  /** Absent in the mobile drawer, which has no rail. */
  onToggleCollapsed?: () => void;
}) {
  const pathname = usePathname();
  const scope = scopeOf(pathname);
  const group = scopeGroup(scope);
  const { user, signOut } = useSession();
  const currentId =
    scope.kind === "resource" ? formatResourceId(topLevelOf(scope.id)) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex h-14 shrink-0 items-center",
          collapsed ? "justify-center" : "px-4",
        )}
      >
        <Link
          href="/"
          aria-label="deniz cloud"
          className="flex items-center gap-2 text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <LogoMark className="size-[18px]" />
          {collapsed ? null : (
            <span className="font-calistoga text-[17px] leading-none tracking-[-0.01em]">
              deniz <span className="text-accent">cloud</span>
            </span>
          )}
        </Link>
      </div>

      <div
        className={cn(
          "shrink-0 pb-3",
          collapsed ? "flex justify-center" : "px-2",
        )}
      >
        <GroupSwitcher group={group} collapsed={collapsed} />
      </div>

      <nav aria-label="Console" className="shrink-0">
        <ul className="flex flex-col">
          {PLATFORM_TABS.map((tab) => {
            const Icon = NAV_ICON[tab.href];
            const active =
              isTabActive(pathname, tab.href, ["/"]) ||
              (tab.href === "/groups" && group !== null);
            return (
              <li key={tab.href}>
                <Link
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  aria-label={collapsed ? tab.label : undefined}
                  title={collapsed ? tab.label : undefined}
                  className={cn(
                    ITEM,
                    collapsed && RAIL_ITEM,
                    active && ITEM_ACTIVE,
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  {collapsed ? null : tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto pt-6 pb-4 [scrollbar-width:thin]">
        {group && !collapsed ? (
          <GroupResources group={group} currentId={currentId} />
        ) : null}
      </div>

      <div className="flex shrink-0 flex-col border-t border-border/70 py-2">
        <div className={cn("pb-1", collapsed ? "flex justify-center" : "px-3")}>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search (⌘K)"
            title={collapsed ? "Search ⌘K" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-md text-[13px] text-muted-foreground transition-colors hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              collapsed
                ? "size-8 justify-center hover:bg-surface"
                : "h-8 w-full border border-border/80 bg-background/70 px-2.5 hover:border-border hover:bg-background dark:bg-background/40",
            )}
          >
            <Search className="size-3.5 shrink-0" />
            {collapsed ? null : (
              <>
                <span className="flex-1 text-left">Search</span>
                <Kbd className="h-4 bg-surface text-[10px]">⌘K</Kbd>
              </>
            )}
          </button>
        </div>
        <OperationsIndicator
          collapsed={collapsed}
          className={cn(
            ITEM,
            collapsed && RAIL_ITEM,
            "data-[state=open]:bg-surface",
          )}
        />
        <Link
          href="/settings"
          aria-current={pathname.startsWith("/settings") ? "page" : undefined}
          aria-label={collapsed ? "Settings" : undefined}
          title={collapsed ? "Settings" : undefined}
          className={cn(
            ITEM,
            collapsed && RAIL_ITEM,
            pathname.startsWith("/settings") && ITEM_ACTIVE,
          )}
        >
          <Settings className="size-4 shrink-0" />
          {collapsed ? null : "Settings"}
        </Link>
        {onToggleCollapsed ? (
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={
              collapsed ? "Expand sidebar (⌘B)" : "Collapse sidebar (⌘B)"
            }
            title={collapsed ? "Expand ⌘B" : undefined}
            className={cn(ITEM, collapsed && RAIL_ITEM)}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4 shrink-0" />
            ) : (
              <PanelLeftClose className="size-4 shrink-0" />
            )}
            {collapsed ? null : "Collapse"}
          </button>
        ) : null}
        <div
          className={cn(
            "mt-1 flex items-center gap-2 border-t border-border/70 pt-2",
            collapsed ? "flex-col px-0" : "px-4",
          )}
        >
          <span
            aria-hidden
            title={collapsed ? user.username : undefined}
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-strong text-[11px] font-medium text-background uppercase"
          >
            {user.username.charAt(0)}
          </span>
          {collapsed ? null : (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] text-accent-strong">
                {user.username}
              </span>
              {user.email ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {user.email}
                </span>
              ) : null}
            </span>
          )}
          <ThemeToggle className="text-muted-foreground" />
          <button
            type="button"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => void signOut()}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <LogOut className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
