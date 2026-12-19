"use client";

import { Kbd } from "@repo/ui/kbd";
import { Sheet, SheetContent, SheetTitle } from "@repo/ui/sheet";
import { cn } from "@repo/ui/utils";
import {
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SearchIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { CommandPalette } from "./command-palette";
import {
  isNavActive,
  type NavItem,
  type NavSection,
  type PaletteCommand,
} from "./nav";

/** Square, full-bleed rows: the sidebar's one item shape. */
export const NAV_ITEM =
  "relative flex h-8 w-full items-center gap-2.5 px-4 text-[13px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:bg-surface focus-visible:text-accent-strong focus-visible:outline-none";
export const NAV_ITEM_ACTIVE =
  "bg-surface font-medium text-accent-strong before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-strong";
const RAIL_ITEM = "justify-center px-0";

export interface ConsoleBrand {
  /** "deniz" */
  name: string;
  /** "auth", "status": set lighter, in the accent. */
  product: string;
  href: string;
  mark: ReactNode;
}

export interface ConsoleUser {
  name: string;
  detail?: string | null;
}

interface SidebarProps {
  brand: ConsoleBrand;
  nav: readonly NavSection[];
  footerNav: readonly NavItem[];
  switcher?: (collapsed: boolean) => ReactNode;
  aside?: ReactNode;
  user: ConsoleUser;
  onSignOut: () => void;
  themeToggle?: ReactNode;
  collapsed?: boolean;
  onSearch: () => void;
  onToggleCollapsed?: () => void;
}

function NavLink({
  item,
  collapsed,
  pathname,
}: {
  item: NavItem;
  collapsed: boolean;
  pathname: string;
}) {
  const active = isNavActive(pathname, item);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? item.label : undefined}
      title={collapsed ? item.label : undefined}
      className={cn(
        NAV_ITEM,
        collapsed && RAIL_ITEM,
        active && NAV_ITEM_ACTIVE,
      )}
    >
      <Icon className="size-4 shrink-0" />
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.badge !== undefined && item.badge !== null ? (
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {item.badge}
            </span>
          ) : null}
        </>
      )}
    </Link>
  );
}

function SidebarContent({
  brand,
  nav,
  footerNav,
  switcher,
  aside,
  user,
  onSignOut,
  themeToggle,
  collapsed = false,
  onSearch,
  onToggleCollapsed,
}: SidebarProps) {
  const pathname = usePathname();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex h-14 shrink-0 items-center",
          collapsed ? "justify-center" : "px-4",
        )}
      >
        <Link
          href={brand.href}
          aria-label={`${brand.name} ${brand.product}`}
          className="flex items-center gap-2 text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <span className="flex size-[18px] items-center justify-center">
            {brand.mark}
          </span>
          {collapsed ? null : (
            <span className="font-calistoga text-[17px] leading-none tracking-[-0.01em]">
              {brand.name} <span className="text-accent">{brand.product}</span>
            </span>
          )}
        </Link>
      </div>

      {switcher ? (
        <div
          className={cn(
            "shrink-0 pb-3",
            collapsed ? "flex justify-center" : "px-2",
          )}
        >
          {switcher(collapsed)}
        </div>
      ) : null}

      <nav
        aria-label="Console"
        className="min-h-0 flex-1 overflow-y-auto pb-4 [scrollbar-width:thin]"
      >
        {nav.map((section, index) => (
          <div
            key={section.label ?? index}
            className={cn("flex flex-col", index > 0 && "pt-5")}
          >
            {section.label && !collapsed ? (
              <h2 className="flex items-center gap-2 px-4 pb-1.5 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                {section.label}
                <span className="h-px flex-1 bg-border" />
              </h2>
            ) : null}
            {section.label && collapsed && index > 0 ? (
              <span aria-hidden className="mx-3 mb-2 h-px bg-border" />
            ) : null}
            <ul className="flex flex-col">
              {section.items.map((item) => (
                <li key={item.href}>
                  <NavLink
                    item={item}
                    collapsed={collapsed}
                    pathname={pathname}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
        {aside && !collapsed ? <div className="pt-6">{aside}</div> : null}
      </nav>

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
        {footerNav.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            collapsed={collapsed}
            pathname={pathname}
          />
        ))}
        {onToggleCollapsed ? (
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={
              collapsed ? "Expand sidebar (⌘B)" : "Collapse sidebar (⌘B)"
            }
            title={collapsed ? "Expand ⌘B" : undefined}
            className={cn(NAV_ITEM, collapsed && RAIL_ITEM)}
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
            title={collapsed ? user.name : undefined}
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-strong text-[11px] font-medium text-background uppercase"
          >
            {user.name.charAt(0)}
          </span>
          {collapsed ? null : (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] text-accent-strong">
                {user.name}
              </span>
              {user.detail ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {user.detail}
                </span>
              ) : null}
            </span>
          )}
          {themeToggle}
          <button
            type="button"
            aria-label="Sign out"
            title="Sign out"
            onClick={onSignOut}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <LogOut className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

function readCollapsed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/**
 * The cloud console's frame: a collapsible sidebar (a drawer on phones), ⌘K
 * over every page and record the app passes, ⌘B to collapse.
 */
export function ConsoleShell({
  brand,
  nav,
  footerNav = [],
  switcher,
  aside,
  user,
  onSignOut,
  themeToggle,
  commands = [],
  banner,
  storageKey,
  children,
}: {
  brand: ConsoleBrand;
  nav: readonly NavSection[];
  footerNav?: readonly NavItem[];
  switcher?: (collapsed: boolean) => ReactNode;
  /** Under the nav: the records of the section on screen. */
  aside?: ReactNode;
  user: ConsoleUser;
  onSignOut: () => void;
  themeToggle?: ReactNode;
  /** Records and actions for ⌘K; every nav item is added automatically. */
  commands?: readonly PaletteCommand[];
  banner?: ReactNode;
  /** localStorage key for the collapsed rail. */
  storageKey: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const drawerOpen = drawerPath === pathname;
  const setDrawerOpen = (open: boolean) =>
    setDrawerPath(open ? pathname : null);
  const [collapsed, setCollapsed] = useState(false);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setCollapsed(readCollapsed(storageKey));
    setRestored(true);
  }, [storageKey]);

  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(storageKey, collapsed ? "1" : "0");
    } catch {}
  }, [collapsed, restored, storageKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (key === "b") {
        event.preventDefault();
        setCollapsed((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const pages: PaletteCommand[] = [
    ...nav.flatMap((s) => s.items),
    ...footerNav,
  ].map((item) => {
    const Icon = item.icon;
    return {
      id: `page:${item.href}`,
      label: item.label,
      group: "Go to",
      icon: <Icon />,
      keywords: item.keywords,
      href: item.href,
    };
  });

  const sidebar = {
    brand,
    nav,
    footerNav,
    switcher,
    aside,
    user,
    onSignOut,
    themeToggle,
  };

  return (
    <div className="flex min-h-dvh w-full">
      <aside
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 border-r bg-surface/40 transition-[width] duration-200 ease-out motion-reduce:transition-none md:block dark:bg-surface/30",
          collapsed ? "w-14" : "w-60",
        )}
      >
        <SidebarContent
          {...sidebar}
          collapsed={collapsed}
          onSearch={() => setPaletteOpen(true)}
          onToggleCollapsed={() => setCollapsed((current) => !current)}
        />
      </aside>

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent
          side="left"
          className="w-72 max-w-[85vw] gap-0 bg-background p-0 sm:max-w-72"
        >
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="h-full bg-surface/40 dark:bg-surface/30">
            <SidebarContent
              {...sidebar}
              onSearch={() => {
                setDrawerOpen(false);
                setPaletteOpen(true);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-40 flex h-12 shrink-0 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur-sm md:hidden">
          <button
            type="button"
            aria-label="Open navigation"
            onClick={() => setDrawerOpen(true)}
            className="flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-surface hover:text-accent-strong"
          >
            <Menu className="size-4" />
          </button>
          <Link
            href={brand.href}
            className="flex items-center gap-2 font-calistoga text-base text-accent-strong"
          >
            <span className="flex size-4 items-center justify-center">
              {brand.mark}
            </span>
            {brand.name}{" "}
            <span className="-ml-1 text-accent">{brand.product}</span>
          </Link>
          <button
            type="button"
            aria-label="Search"
            onClick={() => setPaletteOpen(true)}
            className="ml-auto flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-surface hover:text-accent-strong"
          >
            <SearchIcon className="size-4" />
          </button>
        </div>
        {banner}
        <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        commands={[...commands, ...pages]}
      />
    </div>
  );
}
