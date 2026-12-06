"use client";

import type { PlatformErrorDetail } from "@repo/schemas/platform";
import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/**
 * Anything code-shaped: JSON, HCL, a shell command, a reference, a secret, an
 * error. Monospace on the surface fill, scrolls inside its own max height,
 * copyable as a whole. `children` replaces the rendered text when it needs
 * colour; `code` is always what gets copied.
 */
export function CodeBlock({
  code,
  label,
  language,
  prompt,
  maxHeight = "max-h-80",
  wrap = false,
  copyLabel = "Copy",
  className,
  children,
}: {
  code: string;
  /** A file name or request line, left of the header. */
  label?: ReactNode;
  /** A short tag on the header's right: json, hcl, shell. */
  language?: string;
  /** Shown before the first line, never copied: `$` for commands. */
  prompt?: string;
  maxHeight?: string;
  /** Errors and prose-like values wrap; code scrolls sideways. */
  wrap?: boolean;
  copyLabel?: string;
  className?: string;
  children?: ReactNode;
}) {
  const header = label !== undefined || language !== undefined;
  const copy = (
    <CopyButton
      value={code}
      label={copyLabel}
      className="size-6 text-muted-foreground"
    />
  );
  return (
    <div
      className={cn(
        "relative flex min-w-0 flex-col rounded-sm bg-surface/70 dark:bg-surface/80",
        className,
      )}
    >
      {header ? (
        <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border/60 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
            {label}
          </span>
          {language ? (
            <span className="shrink-0 text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">
              {language}
            </span>
          ) : null}
          {copy}
        </div>
      ) : (
        <div className="absolute top-1 right-1 z-10">{copy}</div>
      )}
      <pre
        className={cn(
          "overflow-auto py-2.5 pl-3 font-mono text-xs leading-5 tabular-nums text-accent-strong [scrollbar-width:thin]",
          header ? "pr-3" : "pr-10",
          wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre",
          maxHeight,
        )}
      >
        <code>
          {prompt ? (
            <span
              aria-hidden
              className="mr-2 text-muted-foreground select-none"
            >
              {prompt}
            </span>
          ) : null}
          {children ?? code}
        </code>
      </pre>
    </div>
  );
}

function errorText(error: PlatformErrorDetail): string {
  const lines = [`${error.code} ${error.message}`];
  for (const detail of error.details ?? []) {
    lines.push(`  ${detail.code} ${detail.message}`);
  }
  return lines.join("\n");
}

/** A structured platform error: code and message, then any details. */
export function ErrorBlock({
  error,
  className,
}: {
  error: PlatformErrorDetail;
  className?: string;
}) {
  return (
    <div role="alert" className={cn("min-w-0", className)}>
      <CodeBlock
        code={errorText(error)}
        copyLabel="Copy error"
        maxHeight="max-h-48"
        wrap
      >
        <span className="text-status-critical">{error.code}</span>{" "}
        {error.message}
        {error.details?.map((detail) => (
          <span
            key={`${detail.code}-${detail.message}`}
            className="block pl-4 text-muted-foreground"
          >
            <span className="text-foreground">{detail.code}</span>{" "}
            {detail.message}
          </span>
        ))}
      </CodeBlock>
    </div>
  );
}

/**
 * A short id or reference inline in text, with a copy button that appears on
 * hover or focus.
 */
export function CopyInline({
  value,
  children,
  label = "Copy",
  className,
}: {
  value: string;
  children?: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "group/copy inline-flex max-w-full min-w-0 items-center gap-0.5",
        className,
      )}
    >
      <span className="min-w-0 truncate">{children ?? value}</span>
      <CopyButton
        value={value}
        label={label}
        className="-my-1 size-5 text-muted-foreground opacity-0 transition-opacity group-hover/copy:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 [&_svg]:size-3"
      />
    </span>
  );
}
