"use client";

import { cn } from "@repo/ui/utils";
import { Check, ChevronRight, Copy } from "lucide-react";
import { useState } from "react";

function preview(document: Record<string, unknown>): string {
  return Object.entries(document)
    .slice(0, 6)
    .map(([key, value]) => {
      const text =
        value === null
          ? "null"
          : typeof value === "object"
            ? Array.isArray(value)
              ? `[${value.length}]`
              : "{…}"
            : String(value);
      return `${key}: ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`;
    })
    .join("  ");
}

/** One document per row: a one-line preview that opens into indented JSON. */
export function DocumentList({
  documents,
}: {
  documents: readonly Record<string, unknown>[];
}) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [copied, setCopied] = useState<number | null>(null);
  return (
    <ul className="flex flex-col divide-y divide-border/60 border-y border-border/60">
      {documents.map((document, index) => {
        const expanded = open.has(index);
        const json = JSON.stringify(document, null, 2);
        return (
          <li key={index} className="group/doc flex flex-col">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() =>
                  setOpen((current) => {
                    const next = new Set(current);
                    if (next.has(index)) next.delete(index);
                    else next.add(index);
                    return next;
                  })
                }
                className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left transition-colors hover:bg-surface/60"
              >
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    expanded && "rotate-90",
                  )}
                />
                <span className="truncate font-mono text-xs text-accent-strong">
                  {preview(document)}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Copy document ${index + 1}`}
                onClick={() => {
                  void navigator.clipboard.writeText(json).then(() => {
                    setCopied(index);
                    setTimeout(() => setCopied(null), 1_200);
                  });
                }}
                className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/doc:opacity-100 hover:text-accent-strong focus-visible:opacity-100"
              >
                {copied === index ? (
                  <Check className="size-3" />
                ) : (
                  <Copy className="size-3" />
                )}
              </button>
            </div>
            {expanded ? (
              <pre className="mb-2 ml-5 max-h-96 overflow-auto rounded-md bg-surface/50 px-3 py-2 font-mono text-xs leading-relaxed text-accent-strong [scrollbar-width:thin]">
                {json}
              </pre>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
