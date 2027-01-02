"use client";

import { cn } from "@repo/ui/utils";
import type { FrameProps } from "@repo/vivado-ui/host";

/** Tabs that live in the page's state rather than being routes. */
export function StateTabs({
  tabs,
  className,
}: {
  tabs: NonNullable<FrameProps["tabs"]>;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label="Sections"
      className={cn(
        "flex h-10 shrink-0 items-stretch gap-5 overflow-x-auto border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {tabs.items.map((tab) => {
        const active = tab.value === tabs.value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => tabs.onChange(tab.value)}
            className={cn(
              "relative flex shrink-0 items-center gap-1.5 text-[13px] transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 focus-visible:text-accent-strong focus-visible:underline focus-visible:outline-none",
              active
                ? "font-medium text-accent-strong after:bg-accent-strong"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {tab.label}
            {tab.count !== undefined ? (
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {tab.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
