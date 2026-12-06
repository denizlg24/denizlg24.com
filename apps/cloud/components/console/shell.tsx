"use client";

import { ThemeToggle } from "@repo/cloud-ui/theme";
import { UnreachableBanner } from "@repo/cloud-ui/unreachable";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { Button } from "@repo/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { Kbd } from "@repo/ui/kbd";
import { cn } from "@repo/ui/utils";
import { ChevronDown, LogOut, SearchIcon, Server } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useSession } from "@/components/session-provider";
import { api } from "@/lib/api";
import {
  type ConsoleScope,
  groupHref,
  INFRA_PAGES,
  isTabActive,
  PLATFORM_TABS,
  RESOURCE_TAB_LABEL,
  resourceTabHref,
  scopeOf,
  tabsForType,
} from "@/lib/console/routes";
import { CommandPalette } from "./command-palette";
import { Crumbs } from "./crumbs";
import { OperationsIndicator } from "./operations-indicator";

interface Tab {
  href: string;
  label: string;
}

function tabsFor(scope: ConsoleScope): { tabs: Tab[]; roots: string[] } {
  switch (scope.kind) {
    case "infra":
      return { tabs: [...INFRA_PAGES], roots: ["/infra"] };
    case "group": {
      const base = groupHref(scope.group);
      return {
        tabs: [
          { href: base, label: "Resources" },
          { href: `${base}/activity`, label: "Activity" },
          { href: `${base}/settings`, label: "Settings" },
        ],
        roots: [base],
      };
    }
    case "resource": {
      const tabs = tabsForType(scope.id.type).flatMap((tab) => {
        const href = resourceTabHref(scope.id, tab);
        return href ? [{ href, label: RESOURCE_TAB_LABEL[tab] }] : [];
      });
      return { tabs, roots: tabs.slice(0, 1).map((tab) => tab.href) };
    }
    default:
      return { tabs: [...PLATFORM_TABS], roots: ["/"] };
  }
}

function ScopeTabs({
  scope,
  pathname,
}: {
  scope: ConsoleScope;
  pathname: string;
}) {
  const { tabs, roots } = tabsFor(scope);
  return (
    <nav
      aria-label="Sections"
      className="-mb-px mx-auto flex h-10 w-full max-w-7xl items-stretch gap-5 overflow-x-auto px-4 [scrollbar-width:none] md:px-8 [&::-webkit-scrollbar]:hidden"
    >
      {tabs.map((tab) => {
        const active = isTabActive(pathname, tab.href, roots);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex shrink-0 items-center text-[13px] transition-colors",
              "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full",
              active
                ? "font-medium text-accent-strong after:bg-accent-strong"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

function InfraMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Infrastructure"
          className="gap-1 px-2 text-muted-foreground"
        >
          <Server />
          <span className="hidden lg:inline">Infrastructure</span>
          <ChevronDown className="hidden size-3 opacity-60 lg:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {INFRA_PAGES.map((page) => (
          <DropdownMenuItem key={page.href} asChild>
            <Link href={page.href}>{page.label}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ConsoleShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const scope = scopeOf(pathname);
  const { signOut } = useSession();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The Pi can reboot under a UI served from Forge; one cheap probe tells
  // every screen at once.
  const { unreachable, loading, reload } = usePoll(api.healthz, 30_000);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b bg-background">
        <div className="mx-auto flex h-12 w-full max-w-7xl items-center gap-2 px-4 md:px-8">
          <Crumbs scope={scope} pathname={pathname} />
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search (⌘K)"
              className="mr-1 hidden h-7 w-56 items-center gap-2 rounded-md bg-surface/70 px-2 text-[13px] text-muted-foreground transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 md:flex dark:bg-surface"
            >
              <SearchIcon className="size-3.5" />
              <span className="flex-1 text-left">Search</span>
              <Kbd className="h-4 bg-background/70 text-[10px] dark:bg-background/40">
                ⌘K
              </Kbd>
            </button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Search"
              className="text-muted-foreground md:hidden"
              onClick={() => setPaletteOpen(true)}
            >
              <SearchIcon />
            </Button>
            <OperationsIndicator />
            <InfraMenu />
            <ThemeToggle className="text-muted-foreground" />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sign out"
              className="text-muted-foreground"
              onClick={() => void signOut()}
            >
              <LogOut />
            </Button>
          </div>
        </div>
        <ScopeTabs scope={scope} pathname={pathname} />
        {unreachable ? (
          <UnreachableBanner retrying={loading} onRetry={() => void reload()} />
        ) : null}
      </header>
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onSignOut={() => void signOut()}
      />
    </div>
  );
}
