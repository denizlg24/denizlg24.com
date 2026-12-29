"use client";

import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useAction } from "./marks";

const ARM_MS = 4_000;

/**
 * A destructive action without a dialog: the first click arms it, a second
 * within a few seconds runs it, and it disarms itself otherwise.
 */
export function ArmedButton({
  label,
  armedLabel = label,
  icon,
  onConfirm,
  disabled = false,
  compact = false,
  className,
}: {
  label: string;
  armedLabel?: string;
  icon: ReactNode;
  onConfirm: () => Promise<void>;
  disabled?: boolean;
  /** Icon-only until armed, for rows, tabs and headers. */
  compact?: boolean;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  const { pending, run } = useAction();
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const iconOnly = compact && !armed;
  return (
    <Button
      type="button"
      variant={armed ? "destructive" : "ghost"}
      size={iconOnly ? "icon-sm" : "sm"}
      aria-label={
        armed ? `Confirm: ${armedLabel}` : iconOnly ? label : undefined
      }
      title={iconOnly ? label : undefined}
      disabled={disabled || pending}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        void run(onConfirm);
      }}
      className={cn(!armed && "text-muted-foreground", className)}
    >
      {pending ? <Loader2 className="animate-spin" /> : icon}
      {iconOnly ? null : armed ? armedLabel : label}
    </Button>
  );
}
