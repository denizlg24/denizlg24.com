"use client";

import type { JsonValue } from "@repo/llm-core/schema";
import { cn } from "@repo/ui/utils";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

const LONG = 240;
const CHILDREN = 100;

function Text({ value }: { value: string }) {
  const [open, setOpen] = useState(false);
  const long = value.length > LONG;
  return (
    <span className="break-words whitespace-pre-wrap text-accent-strong">
      "{long && !open ? value.slice(0, LONG) : value}"
      {long ? (
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          className="ml-1.5 text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          {open ? "less" : `+${(value.length - LONG).toLocaleString("en-GB")}`}
        </button>
      ) : null}
    </span>
  );
}

function Node({
  name,
  value,
  depth,
  openTo,
}: {
  name: string | null;
  value: JsonValue;
  depth: number;
  openTo: number;
}) {
  const [open, setOpen] = useState(depth < openTo);
  const [limit, setLimit] = useState(CHILDREN);
  const label =
    name === null ? null : (
      <span className="text-muted-foreground">{name}: </span>
    );
  if (value === null || typeof value !== "object")
    return (
      <div className="pl-4">
        {label}
        {typeof value === "string" ? (
          <Text value={value} />
        ) : (
          <span className="text-status-info">{String(value)}</span>
        )}
      </div>
    );
  const array = Array.isArray(value);
  const entries: [string, JsonValue][] = array
    ? value.map((entry, index) => [String(index), entry])
    : Object.entries(value);
  if (entries.length === 0)
    return (
      <div className="pl-4">
        {label}
        <span className="text-muted-foreground">{array ? "[]" : "{}"}</span>
      </div>
    );
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center gap-0.5 rounded-sm text-left hover:bg-surface/60 focus-visible:bg-surface focus-visible:outline-none"
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span>
          {label}
          <span className="text-muted-foreground/70">
            {array ? `[${entries.length}]` : `{${entries.length}}`}
          </span>
        </span>
      </button>
      {open ? (
        <div className="ml-[7px] border-l border-border/60 pl-2">
          {entries.slice(0, limit).map(([key, entry]) => (
            <Node
              key={key}
              name={key}
              value={entry}
              depth={depth + 1}
              openTo={openTo}
            />
          ))}
          {entries.length > limit ? (
            <button
              type="button"
              onClick={() => setLimit((current) => current + CHILDREN)}
              className="pl-4 text-muted-foreground hover:text-accent-strong"
            >
              {entries.length - limit} more
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function JsonView({
  value,
  openTo = 2,
}: {
  value: JsonValue;
  openTo?: number;
}) {
  return (
    <div className="min-w-0 font-mono text-xs leading-6">
      <Node name={null} value={value} depth={0} openTo={openTo} />
    </div>
  );
}
