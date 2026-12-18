"use client";

import { cn } from "@repo/ui/utils";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1_200);
        });
      }}
      className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-accent-strong focus-visible:opacity-100"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  );
}

/**
 * Query results: sticky header, monospace cells clipped to one line (the full
 * value on hover), nulls drawn as a muted ∅, copy a row as JSON.
 */
export function ResultGrid({
  columns,
  rows,
  className,
}: {
  columns: readonly string[];
  rows: readonly Record<string, unknown>[];
  className?: string;
}) {
  if (columns.length === 0) return null;
  return (
    <div
      className={cn(
        "max-h-[32rem] overflow-auto rounded-md border border-border/70 [scrollbar-width:thin]",
        className,
      )}
    >
      <table className="w-max min-w-full border-collapse font-mono text-xs">
        <thead className="sticky top-0 z-10 bg-surface/95 backdrop-blur-sm">
          <tr>
            <th className="w-8 border-b border-border/70 px-2 py-1.5 text-right font-normal text-muted-foreground">
              #
            </th>
            {columns.map((column) => (
              <th
                key={column}
                className="border-b border-border/70 px-3 py-1.5 text-left font-medium whitespace-nowrap text-accent-strong"
              >
                {column}
              </th>
            ))}
            <th className="w-8 border-b border-border/70" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={index}
              className="group/row border-b border-border/40 last:border-b-0 hover:bg-surface/50"
            >
              <td className="px-2 py-1 text-right tabular-nums text-muted-foreground/70">
                {index + 1}
              </td>
              {columns.map((column) => {
                const value = row[column];
                const text = cellText(value);
                return (
                  <td
                    key={column}
                    title={text.length > 60 ? text : undefined}
                    className="max-w-[28rem] truncate px-3 py-1 text-accent-strong"
                  >
                    {value === null || value === undefined ? (
                      <span className="text-muted-foreground/50">∅</span>
                    ) : (
                      text
                    )}
                  </td>
                );
              })}
              <td className="px-1">
                <CopyButton
                  text={JSON.stringify(row, null, 2)}
                  label={`Copy row ${index + 1} as JSON`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
