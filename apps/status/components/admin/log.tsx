import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/** Raw output on a quiet surface: evidence, backup output. */
export function LogBlock({
  label,
  meta,
  children,
  className,
}: {
  label: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-sm bg-surface/70 dark:bg-surface/80",
        className,
      )}
    >
      <div className="flex items-center gap-3 border-b border-border/60 px-3 py-1.5">
        <span className="font-mono text-[11px] text-accent-strong">
          {label}
        </span>
        {meta ? (
          <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
            {meta}
          </span>
        ) : null}
      </div>
      <div className="max-h-96 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
        {children}
      </div>
    </section>
  );
}
