"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";

/**
 * A row action that asks once, in place: the button turns into the question
 * with Confirm and Cancel beside it. For reversible or one-record removals;
 * anything that cannot be undone at scale goes through `TypedConfirm`.
 */
export function InlineConfirm({
  label,
  prompt,
  confirmLabel = label,
  onConfirm,
  disabled = false,
  variant = "ghost",
  className,
  icon,
}: {
  label: string;
  prompt?: ReactNode;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  disabled?: boolean;
  variant?: "ghost" | "outline";
  className?: string;
  icon?: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (!armed) {
    return (
      <Button
        type="button"
        size="sm"
        variant={variant}
        disabled={disabled}
        className={className}
        onClick={() => {
          setFailure(null);
          setArmed(true);
        }}
      >
        {icon}
        {label}
      </Button>
    );
  }

  const confirm = async () => {
    setPending(true);
    setFailure(null);
    try {
      await onConfirm();
      setArmed(false);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <span
      className={cn("inline-flex flex-wrap items-center gap-1.5", className)}
    >
      {failure ? (
        <span role="alert" className="text-xs text-status-critical">
          {failure}
        </span>
      ) : prompt ? (
        <span className="text-xs text-muted-foreground">{prompt}</span>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={pending}
        autoFocus
        onClick={() => void confirm()}
        onKeyDown={(event) => {
          if (event.key === "Escape") setArmed(false);
        }}
      >
        {pending ? <Loader2 className="animate-spin" /> : null}
        {confirmLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => setArmed(false)}
      >
        Cancel
      </Button>
    </span>
  );
}
