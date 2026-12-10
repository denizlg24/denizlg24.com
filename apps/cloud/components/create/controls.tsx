"use client";

import { cn } from "@repo/ui/utils";
import { Check, ChevronDown, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Combobox, type ComboboxOption } from "@/components/console/combobox";

export const INPUT =
  "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2.5 text-[13px] text-accent-strong outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-ring/60 aria-invalid:border-status-critical/70";

/**
 * One labelled form row: label on the left from `sm`, stacked above below it,
 * the control, then its issue (critical) or note (muted) underneath.
 */
export function FieldRow({
  label,
  htmlFor,
  issue,
  note,
  children,
}: {
  label: string;
  htmlFor?: string;
  issue?: string | null;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
      <label
        htmlFor={htmlFor}
        className="text-[13px] text-muted-foreground sm:pt-1.5"
      >
        {label}
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        {children}
        {issue ? (
          <p role="alert" className="text-xs text-status-critical">
            {issue}
          </p>
        ) : note ? (
          <p className="text-xs text-muted-foreground">{note}</p>
        ) : null}
      </div>
    </div>
  );
}

export function TextInput({
  invalid = false,
  className,
  ...props
}: ComponentProps<"input"> & { invalid?: boolean }) {
  return (
    <input
      autoComplete="off"
      spellCheck={false}
      aria-invalid={invalid || undefined}
      className={cn(INPUT, className)}
      {...props}
    />
  );
}

/** A select over known options that looks like the inputs beside it. */
export function ChoiceInput({
  id,
  value,
  options,
  onChange,
  placeholder = "Choose",
  searchPlaceholder,
  icon,
  className,
  invalid = false,
  disabled = false,
}: {
  id?: string;
  disabled?: boolean;
  value: string;
  options: readonly ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  icon?: ReactNode;
  className?: string;
  invalid?: boolean;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <Combobox
      options={options}
      value={value === "" && !selected ? [] : [value]}
      onChange={(next) => {
        const [first] = next;
        if (first !== undefined) onChange(first);
      }}
      placeholder={searchPlaceholder}
      contentClassName="w-[var(--radix-popover-trigger-width)] min-w-56"
      trigger={
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          className={cn(
            INPUT,
            "flex items-center gap-2 text-left focus-visible:border-ring/60 disabled:opacity-60",
            className,
          )}
        >
          {(icon ?? selected?.icon) ? (
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
              {icon ?? selected?.icon}
            </span>
          ) : null}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              !selected && "text-muted-foreground/70",
            )}
          >
            {selected?.label ?? (value || placeholder)}
          </span>
          {selected?.hint ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {selected.hint}
            </span>
          ) : null}
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      }
    />
  );
}

/** ✓ or ✗ with a word, for live checks beside a field. */
export function CheckMark({
  ok,
  children,
}: {
  ok: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs",
        ok ? "text-status-good" : "text-status-critical",
      )}
    >
      {ok ? (
        <Check aria-hidden className="size-3" />
      ) : (
        <X aria-hidden className="size-3" />
      )}
      {children}
    </span>
  );
}
