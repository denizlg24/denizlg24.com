"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Check, Loader2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Completion } from "@/lib/console/reference-complete";
import { SuggestInput } from "./suggest-input";

const NO_COMPLETION = (): Completion | null => null;

/**
 * A value that edits in place: click (or Enter) turns it into an input,
 * validated on every keystroke, Enter commits, Escape restores. A rejected
 * commit keeps the draft and shows the reason beside it.
 *
 * Without `preview`, leaving the field commits a valid change and drops an
 * untouched one. With `preview` (a what-if of the draft), the edit is a write
 * that must be seen before it applies: leaving keeps the draft open with
 * Apply and Cancel, and Enter applies only once `ready`.
 */
export function InlineEdit({
  value,
  onCommit,
  label,
  validate,
  complete = NO_COMPLETION,
  placeholder,
  mono = false,
  display,
  className,
  onDraftChange,
  preview,
  ready = true,
  inputMode,
}: {
  value: string;
  onCommit: (next: string) => Promise<void>;
  /** Accessible name of the field. */
  label: string;
  /** A message for an invalid draft, null when valid; runs as you type. */
  validate?: (draft: string) => string | null;
  complete?: (text: string, caret: number) => Completion | null;
  placeholder?: string;
  mono?: boolean;
  /** How the value reads when not editing; defaults to the raw text. */
  display?: ReactNode;
  className?: string;
  /** The open draft on every keystroke, null once the editor closes. */
  onDraftChange?: (draft: string | null) => void;
  /** Shown under the input while a changed draft is open. */
  preview?: ReactNode;
  /** With `preview`: whether the draft may be applied yet. */
  ready?: boolean;
  inputMode?: "text" | "decimal" | "numeric";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const issue = editing ? (validate?.(draft) ?? null) : null;
  const previewed = preview !== undefined;
  const changed = draft !== value;
  const report = useRef(onDraftChange);
  useEffect(() => {
    report.current = onDraftChange;
  });

  useEffect(() => {
    report.current?.(editing ? draft : null);
  }, [editing, draft]);

  const start = () => {
    setDraft(value);
    setFailure(null);
    setEditing(true);
  };

  const close = () => {
    setEditing(false);
    setFailure(null);
  };

  const commit = async () => {
    if (!changed) {
      close();
      return;
    }
    if (issue || (previewed && !ready)) return;
    setPending(true);
    setFailure(null);
    try {
      await onCommit(draft);
      setEditing(false);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Edit ${label}`}
        onClick={start}
        className={cn(
          "-mx-1.5 min-h-7 min-w-0 max-w-full truncate rounded-md px-1.5 text-left text-[13px] text-accent-strong transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none",
          mono && "font-mono text-xs",
          className,
        )}
      >
        {display ?? (value || <span className="text-muted-foreground">—</span>)}
      </button>
    );
  }

  const message = issue ?? failure;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5 py-1", className)}>
      <div className="flex min-w-0 items-center gap-1">
        <SuggestInput
          aria-label={label}
          autoFocus
          value={draft}
          onValueChange={setDraft}
          complete={complete}
          invalid={message !== null}
          placeholder={placeholder}
          disabled={pending}
          inputMode={inputMode}
          className={cn(mono && "font-mono text-xs")}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void commit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
          onBlur={() => {
            if (pending) return;
            if (!changed) close();
            else if (!previewed) void commit();
          }}
        />
        <span className="flex size-5 shrink-0 items-center justify-center">
          {pending ? (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          ) : message ? (
            <X aria-hidden className="size-3.5 text-status-critical" />
          ) : changed ? (
            <Check aria-hidden className="size-3.5 text-status-good" />
          ) : null}
        </span>
      </div>
      {message ? (
        <p role="alert" className="text-xs text-status-critical">
          {message}
        </p>
      ) : null}
      {previewed && changed && !issue ? (
        <div className="flex min-w-0 flex-col gap-1.5 border-l-2 border-border pl-2.5">
          {preview}
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              disabled={!ready || pending}
              // Keep focus off the input's blur path: a mousedown would blur first.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void commit()}
            >
              Apply
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={close}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
