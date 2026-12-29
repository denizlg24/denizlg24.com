"use client";

import { ConsolePage, ConsoleTitle, Crumbs } from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import {
  type FrameProps,
  type VivadoHost,
  VivadoHostProvider,
} from "@repo/vivado-ui/host";
import type { ReactNode } from "react";
import { vivadoClient, vivadoRoutes } from "@/lib/vivado";

function Tabs({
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

/** Fills what is left of the window, whatever banner sits above it. */
function BleedFrame({
  title,
  icon,
  crumbs = [],
  actions,
  tabs,
  children,
}: FrameProps) {
  return (
    <div className="relative min-h-96 flex-1">
      <div className="absolute inset-0 flex flex-col">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b px-4 md:px-6">
          <Crumbs crumbs={crumbs} className="hidden shrink-0 sm:block" />
          <span aria-hidden className="hidden text-xs text-border sm:inline">
            /
          </span>
          <span className="flex shrink-0 text-muted-foreground [&_svg]:size-4">
            {icon}
          </span>
          <h1 className="min-w-0 flex-1 truncate font-calistoga text-lg text-accent-strong">
            {title}
          </h1>
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        </header>
        {tabs ? <Tabs tabs={tabs} className="px-4 md:px-6" /> : null}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  );
}

function VivadoFrame(props: FrameProps) {
  const { title, crumbs, meta, actions, tabs, width, children } = props;
  if (props.bleed) return <BleedFrame {...props} />;
  return (
    <ConsolePage width={width === "narrow" ? "narrow" : "default"}>
      <ConsoleTitle
        title={title}
        crumbs={crumbs}
        meta={
          meta ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
              {meta}
            </div>
          ) : null
        }
        actions={actions}
      />
      {tabs ? <Tabs tabs={tabs} className="-mt-4" /> : null}
      {children}
    </ConsolePage>
  );
}

const HOST: VivadoHost = {
  client: vivadoClient,
  routes: vivadoRoutes,
  Frame: VivadoFrame,
  copyText: (text) => navigator.clipboard.writeText(text),
  downloadFile: async (filename, data) => {
    const href = URL.createObjectURL(data);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1_000);
  },
  openExternal: (url) => {
    window.open(url, "_blank", "noopener,noreferrer");
  },
};

export function VivadoForgeHost({ children }: { children: ReactNode }) {
  return <VivadoHostProvider host={HOST}>{children}</VivadoHostProvider>;
}
