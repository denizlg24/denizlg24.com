"use client";

import { cn } from "@repo/ui/utils";
import {
  type ComponentProps,
  type KeyboardEvent,
  useId,
  useRef,
  useState,
} from "react";
import type { Completion } from "@/lib/console/reference-complete";

/**
 * A text input with completions at the caret. `complete` decides what to
 * offer for the text before the caret (reference completion, tag values, …);
 * arrows move, Enter or Tab accepts, Escape closes. After accepting, it asks
 * again, so `@vault(` → vault → secret chains without leaving the keyboard.
 */
export function SuggestInput({
  value,
  onValueChange,
  complete,
  invalid = false,
  openOnFocus = false,
  className,
  onKeyDown,
  onBlur,
  onFocus,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  complete: (text: string, caret: number) => Completion | null;
  invalid?: boolean;
  /** Offer completions as soon as the field is focused, before any typing. */
  openOnFocus?: boolean;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [active, setActive] = useState(0);
  const items = completion?.items ?? [];
  const open = items.length > 0;

  const refresh = (text: string, caret: number) => {
    setCompletion(complete(text, caret));
    setActive(0);
  };

  const accept = (index: number) => {
    const item = items[index];
    if (!completion || !item) return;
    const next =
      value.slice(0, completion.from) +
      item.insert +
      value.slice(completion.to);
    const caret = completion.from + item.insert.length;
    onValueChange(next);
    refresh(next, caret);
    requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(caret, caret);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((current) => (current + step + items.length) % items.length);
        return;
      }
      if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
        event.preventDefault();
        accept(active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCompletion(null);
        return;
      }
    }
    onKeyDown?.(event);
  };

  return (
    <div className="relative min-w-0 flex-1">
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value);
          refresh(
            event.target.value,
            event.target.selectionStart ?? event.target.value.length,
          );
        }}
        onKeyDown={handleKeyDown}
        onFocus={(event) => {
          if (openOnFocus) {
            refresh(
              event.target.value,
              event.target.selectionStart ?? event.target.value.length,
            );
          }
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setCompletion(null);
          onBlur?.(event);
        }}
        className={cn(
          "h-7 w-full rounded-md border border-border bg-background px-2 text-[13px] text-accent-strong outline-none transition-colors placeholder:text-muted-foreground focus:border-ring/50 aria-invalid:border-status-critical/70",
          className,
        )}
        {...props}
      />
      {open ? (
        <div
          id={listId}
          role="listbox"
          className="absolute top-full left-0 z-50 mt-1 max-h-60 min-w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-xl shadow-black/8"
        >
          {items.map((item, index) => (
            <div
              key={`${item.insert}-${index}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              // Keep focus in the input: a mousedown would blur it first.
              onMouseDown={(event) => {
                event.preventDefault();
                accept(index);
              }}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex h-7 cursor-default items-center gap-3 rounded-sm px-2 font-mono text-xs text-foreground",
                index === active && "bg-surface text-accent-strong",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.detail ? (
                <span className="shrink-0 font-sans text-muted-foreground">
                  {item.detail}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
