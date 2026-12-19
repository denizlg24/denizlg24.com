"use client";

import { Button } from "@repo/ui/button";
import { Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

const ARM_MS = 4_000;

/**
 * A destructive action without a dialog: the first click arms it, a second
 * within a few seconds runs it, and it disarms itself otherwise.
 */
export function ArmedButton({
  label,
  armedLabel,
  icon,
  onConfirm,
  disabled = false,
  compact = false,
  className,
}: {
  label: string;
  armedLabel: string;
  icon: ReactNode;
  onConfirm: () => Promise<void>;
  disabled?: boolean;
  /** Icon-only until armed, for rows and tabs. */
  compact?: boolean;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const click = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setPending(true);
    try {
      await onConfirm();
    } finally {
      setPending(false);
    }
  };

  const content = pending ? <Loader2 className="animate-spin" /> : icon;
  if (compact && !armed) {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        title={label}
        disabled={disabled || pending}
        onClick={() => void click()}
        className={className}
      >
        {content}
      </Button>
    );
  }
  return (
    <Button
      variant={armed ? "destructive" : "ghost"}
      size="sm"
      disabled={disabled || pending}
      onClick={() => void click()}
      onBlur={() => setArmed(false)}
      className={className}
    >
      {content}
      {armed ? armedLabel : label}
    </Button>
  );
}
