"use client";

import { Button } from "@repo/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@repo/ui/dialog";
import { type ReactNode, useId, useState } from "react";

/**
 * The one dialog the console allows: a destructive confirm that asks for the
 * name typed back. `children` is what the owner must see first (retention,
 * dependants, locks); `blocked` keeps the action off while something refuses
 * it, and the refusal is shown in the body rather than after a failed click.
 */
export function TypedConfirm({
  open,
  onOpenChange,
  title,
  keyword,
  actionLabel,
  blocked = false,
  error,
  pending = false,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  keyword: string;
  actionLabel: string;
  blocked?: boolean;
  error?: ReactNode;
  pending?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const inputId = useId();
  const [typed, setTyped] = useState("");
  const armed = typed === keyword && !blocked && !pending;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setTyped("");
        onOpenChange(next);
      }}
    >
      <DialogContent size="sm" className="gap-5">
        <DialogHeader>
          <DialogTitle className="font-calistoga text-xl font-normal text-accent-strong">
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Type {keyword} to confirm
          </DialogDescription>
        </DialogHeader>
        {children ? (
          <div className="flex flex-col gap-3 text-[13px]">{children}</div>
        ) : null}
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (armed) onConfirm();
          }}
        >
          <label htmlFor={inputId} className="text-xs text-muted-foreground">
            Type <span className="font-mono text-accent-strong">{keyword}</span>
          </label>
          <input
            id={inputId}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={blocked}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-accent-strong outline-none focus:border-ring/60 disabled:opacity-50"
          />
          {error ? (
            <div role="alert" className="text-xs text-status-critical">
              {error}
            </div>
          ) : null}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setTyped("");
                onOpenChange(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={!armed}>
              {actionLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
