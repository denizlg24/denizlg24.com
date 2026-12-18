"use client";

import { cn } from "@repo/ui/utils";
import {
  Braces,
  Clock,
  FunctionSquare,
  Hash,
  type LucideIcon,
  Tag,
  Type,
} from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { applyCompletion, type Completion } from "@/lib/promql";

const ICON: Record<Completion["kind"], LucideIcon> = {
  metric: Hash,
  function: FunctionSquare,
  label: Tag,
  value: Braces,
  keyword: Type,
  duration: Clock,
};

/**
 * A query textarea with caret-aware completion, the SQL console's model: the
 * list follows the caret, arrows move, Tab (or Enter while the list is open)
 * accepts, Escape dismisses. Enter otherwise runs; Shift+Enter breaks a line.
 */
export function QueryEditor({
  value,
  onChange,
  complete,
  onCaret,
  onRun,
  label,
  invalid = false,
}: {
  value: string;
  onChange: (value: string) => void;
  complete: (text: string, caret: number) => Completion[];
  onCaret?: (caret: number) => void;
  onRun: () => void;
  label: string;
  invalid?: boolean;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaretState] = useState(value.length);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const setCaret = (next: number) => {
    setCaretState(next);
    onCaret?.(next);
  };

  const suggestions =
    focused && dismissedAt !== caret ? complete(value, caret) : [];
  const current = Math.min(active, Math.max(0, suggestions.length - 1));

  const accept = (completion: Completion) => {
    const next = applyCompletion(value, completion);
    onChange(next.text);
    setCaret(next.caret);
    setActive(0);
    setDismissedAt(null);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const open = suggestions.length > 0;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onRun();
      return;
    }
    if (open && event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current + 1) % suggestions.length);
    } else if (open && event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current - 1 + suggestions.length) % suggestions.length);
    } else if (
      open &&
      (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))
    ) {
      const choice = suggestions[current];
      if (choice) {
        event.preventDefault();
        accept(choice);
      }
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      setDismissedAt(caret);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onRun();
    }
  };

  const syncCaret = () => {
    const area = editor.current;
    if (!area) return;
    setCaret(area.selectionStart);
    setActive(0);
  };

  return (
    <div className="relative">
      <textarea
        ref={editor}
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-autocomplete="list"
        aria-controls={suggestions.length > 0 ? listId : undefined}
        aria-expanded={suggestions.length > 0}
        role="combobox"
        onChange={(event) => {
          onChange(event.target.value);
          setCaret(event.target.selectionStart);
          setActive(0);
          setDismissedAt(null);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            syncCaret();
          }
        }}
        onClick={syncCaret}
        onFocus={() => {
          setFocused(true);
          syncCaret();
        }}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        rows={Math.min(12, Math.max(2, value.split("\n").length + 1))}
        className={cn(
          "w-full resize-y rounded-md border bg-surface/40 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-accent-strong outline-none transition-colors dark:bg-surface/30",
          invalid
            ? "border-status-critical/50 focus:border-status-critical/70"
            : "border-border focus:border-ring/50",
        )}
      />
      {suggestions.length > 0 ? (
        <div
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          className="absolute top-full left-0 z-20 mt-1 w-full max-w-sm overflow-hidden rounded-md border bg-popover py-1 shadow-md"
        >
          {suggestions.map((suggestion, index) => {
            const Icon = ICON[suggestion.kind];
            return (
              <button
                key={`${suggestion.kind}:${suggestion.label}`}
                type="button"
                role="option"
                aria-selected={index === current}
                onMouseDown={(event) => {
                  event.preventDefault();
                  accept(suggestion);
                }}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  "flex h-7 w-full items-center gap-2 px-2 text-left text-[13px]",
                  index === current
                    ? "bg-surface text-accent-strong"
                    : "text-muted-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {suggestion.label}
                </span>
                {suggestion.detail ? (
                  <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">
                    {suggestion.detail}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
