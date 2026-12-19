"use client";

import { ArrowLeft } from "lucide-react";
import { hostOf } from "@/lib/format";
import { useReturnLink } from "@/lib/return-link";

/** "Back to {app}" over the page, when an app sent the visitor here. */
export function ReturnLinkBanner() {
  const link = useReturnLink();
  if (!link) return null;
  return (
    <div className="border-b bg-surface/40 dark:bg-surface/30">
      <a
        href={link.url}
        className="mx-auto flex h-9 w-full max-w-7xl items-center gap-2 px-4 text-[13px] text-muted-foreground transition-colors outline-none hover:text-accent-strong focus-visible:text-accent-strong md:px-8"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">
          Back to <span className="text-accent-strong">{link.name}</span>
        </span>
        <span className="hidden truncate font-mono text-[11px] sm:inline">
          {hostOf(link.url)}
        </span>
      </a>
    </div>
  );
}
