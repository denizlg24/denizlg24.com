"use client";

import { UnreachableBanner } from "@repo/cloud-ui/unreachable";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { Sheet, SheetContent, SheetTitle } from "@repo/ui/sheet";
import { cn } from "@repo/ui/utils";
import { Menu, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useSession } from "@/components/session-provider";
import { readAppearance } from "@/components/settings/use-appearance";
import { api } from "@/lib/api";
import {
  initialSidebarCollapsed,
  SIDEBAR_COLLAPSED_KEY,
} from "@/lib/console/appearance";
import { PLATFORM_TABS, scopeOf } from "@/lib/console/routes";
import { CommandPalette } from "./command-palette";
import { Crumbs } from "./crumbs";
import { LogoMark } from "./glyphs";
import { SidebarContent } from "./sidebar";

function readCollapsed(): boolean {
  let last: string | null = null;
  try {
    last = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
  } catch {}
  return initialSidebarCollapsed(readAppearance(), last);
}

/** Platform pages have no title of their own; the nav label is it. */
function platformTitle(pathname: string): string | null {
  return PLATFORM_TABS.find((tab) => tab.href === pathname)?.label ?? null;
}

export function ConsoleShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const scope = scopeOf(pathname);
  const { signOut } = useSession();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Holds the pathname the drawer was opened on, so navigating closes it.
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const drawerOpen = drawerPath === pathname;
  const setDrawerOpen = (open: boolean) =>
    setDrawerPath(open ? pathname : null);
  // The shell only mounts after the session resolves on the client, so the
  // stored preference is readable on the first render.
  const [collapsed, setCollapsed] = useState(readCollapsed);
  // The Pi can reboot under a UI served from Forge; one cheap probe tells
  // every screen at once.
  const { unreachable, loading, reload } = usePoll(api.healthz, 30_000);
  const title = platformTitle(pathname);
  const toggleCollapsed = () => setCollapsed((current) => !current);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {}
  }, [collapsed]);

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

  return (
    <div className="flex min-h-dvh w-full">
      <aside
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 border-r bg-surface/40 transition-[width] duration-200 ease-out motion-reduce:transition-none md:block dark:bg-surface/30",
          collapsed ? "w-14" : "w-60",
        )}
      >
        <SidebarContent
          collapsed={collapsed}
          onSearch={() => setPaletteOpen(true)}
          onToggleCollapsed={toggleCollapsed}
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
            href="/"
            className="flex items-center gap-2 font-calistoga text-base text-accent-strong"
          >
            <LogoMark />
            deniz <span className="-ml-1 text-accent">cloud</span>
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
        {unreachable ? (
          <UnreachableBanner retrying={loading} onRetry={() => void reload()} />
        ) : null}
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="mx-auto w-full max-w-7xl px-4 pt-6 md:px-8 md:pt-8">
            {title ? (
              <h1 className="font-calistoga text-3xl leading-tight text-accent-strong">
                {title}
              </h1>
            ) : (
              <Crumbs scope={scope} />
            )}
          </div>
          {children}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onSignOut={() => void signOut()}
      />
    </div>
  );
}
