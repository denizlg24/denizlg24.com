"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  type ConsoleScope,
  groupHref,
  isTabActive,
  RESOURCE_TAB_LABEL,
  resourceTabHref,
  scopeOf,
  tabsForType,
} from "@/lib/console/routes";

interface Tab {
  href: string;
  label: string;
}

function tabsFor(scope: ConsoleScope): { tabs: Tab[]; roots: string[] } {
  switch (scope.kind) {
    case "group": {
      const base = groupHref(scope.group);
      return {
        tabs: [
          { href: base, label: "Overview" },
          { href: `${base}/resources`, label: "Resources" },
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
      return { tabs: [], roots: [] };
  }
}

/** The group's or resource's tabs, under its title. Tabs are routes. */
export function ScopeTabs({ className }: { className?: string }) {
  const pathname = usePathname();
  const { tabs, roots } = tabsFor(scopeOf(pathname));
  if (tabs.length === 0) return null;
  return (
    <nav
      aria-label="Sections"
      className={cn(
        "flex h-10 items-stretch gap-5 overflow-x-auto border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = isTabActive(pathname, tab.href, roots);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative -mb-px flex shrink-0 items-center text-[13px] transition-colors",
              "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5",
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
