"use client";

import { cn } from "@repo/ui/utils";
import { useId, useState } from "react";
import { rank } from "@/lib/promql";

/**
 * A free-text input that suggests real values as you type: arrows move,
 * Enter or Tab accepts, Escape closes. Suggestions never restrict what can be
 * typed (a regex matcher value is free text).
 */
export function SuggestInput({
  value,
  onChange,
  options,
  label,
  placeholder,
  invalid = false,
  className,
  mono = true,
}: {
  value: string;
  onChange: (value: string) => void;
  options: readonly string[];
  label: string;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
  mono?: boolean;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const matches = open
    ? rank([options.map((option) => ({ label: option }))], value, 8).map(
        (entry) => entry.label,
      )
    : [];
  const current = Math.min(active, Math.max(0, matches.length - 1));

  const accept = (choice: string) => {
    onChange(choice);
    setOpen(false);
  };

  return (
    <div className={cn("relative min-w-0", className)}>
      <input
        value={value}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-autocomplete="list"
        aria-controls={matches.length > 0 ? listId : undefined}
        aria-expanded={matches.length > 0}
        role="combobox"
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(event) => {
          if (matches.length === 0) {
            if (event.key === "ArrowDown") setOpen(true);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((current + 1) % matches.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current - 1 + matches.length) % matches.length);
          } else if (
            (event.key === "Enter" ||
              (event.key === "Tab" && !event.shiftKey)) &&
            matches[current] !== undefined &&
            matches[current] !== value
          ) {
            event.preventDefault();
            accept(matches[current] ?? value);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          }
        }}
        className={cn(
          "h-8 w-full rounded-md border bg-surface/40 px-2.5 text-[13px] text-accent-strong outline-none transition-colors placeholder:text-muted-foreground dark:bg-surface/30",
          mono && "font-mono",
          invalid
            ? "border-status-critical/50 focus:border-status-critical/70"
            : "border-border focus:border-ring/50",
        )}
      />
      {matches.length > 0 ? (
        <div
          id={listId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute top-full left-0 z-20 mt-1 max-h-64 w-full min-w-48 overflow-y-auto rounded-md border bg-popover py-1 shadow-md"
        >
          {matches.map((match, index) => (
            <button
              key={match}
              type="button"
              role="option"
              aria-selected={index === current}
              onMouseDown={(event) => {
                event.preventDefault();
                accept(match);
              }}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex h-7 w-full items-center px-2 text-left font-mono text-[13px]",
                index === current
                  ? "bg-surface text-accent-strong"
                  : "text-muted-foreground",
              )}
            >
              <span className="truncate">{match}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
