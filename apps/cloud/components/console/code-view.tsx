"use client";

import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/**
 * Read-only code on the surface fill, copyable as a whole. `label` names what
 * it is (a file, a request line) and sits on the copy row.
 */
export function CodeView({
  code,
  label,
  className,
  maxHeight = "max-h-[32rem]",
}: {
  code: string;
  label?: ReactNode;
  className?: string;
  maxHeight?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-md bg-surface/70 dark:bg-surface",
        className,
      )}
    >
      <div className="flex min-h-8 items-center gap-2 pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
          {label}
        </span>
        <CopyButton
          value={code}
          label="Copy"
          className="size-6 shrink-0 text-muted-foreground"
        />
      </div>
      <pre
        className={cn(
          "overflow-auto px-3 pb-3 font-mono text-xs leading-5 text-accent-strong",
          maxHeight,
        )}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
