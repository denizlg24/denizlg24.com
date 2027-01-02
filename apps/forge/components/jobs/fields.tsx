"use client";

import { Input } from "@repo/ui/input";
import { cn } from "@repo/ui/utils";
import { type ReactNode, useId } from "react";

/** A labelled text input; `hint` is a fact beside the label, not advice. */
export function TextField({
  label,
  value,
  onChange,
  issue,
  hint,
  unit,
  mono = false,
  placeholder,
  inputMode,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  issue?: string;
  hint?: ReactNode;
  unit?: string;
  mono?: boolean;
  placeholder?: string;
  inputMode?: "text" | "numeric" | "decimal";
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        {hint ? <span className="truncate tabular-nums">{hint}</span> : null}
      </span>
      <span className="relative flex items-center">
        <Input
          id={id}
          value={value}
          aria-invalid={issue ? true : undefined}
          aria-describedby={issue ? `${id}-issue` : undefined}
          placeholder={placeholder}
          inputMode={inputMode}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
          className={cn(
            "text-accent-strong tabular-nums md:text-[13px]",
            mono && "font-mono",
            unit && "pr-10",
          )}
        />
        {unit ? (
          <span className="pointer-events-none absolute right-2.5 text-xs text-muted-foreground">
            {unit}
          </span>
        ) : null}
      </span>
      {issue ? (
        <p
          id={`${id}-issue`}
          role="alert"
          className="text-xs text-status-critical"
        >
          {issue}
        </p>
      ) : null}
    </div>
  );
}
