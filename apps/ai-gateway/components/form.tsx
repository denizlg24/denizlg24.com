"use client";

import {
  Combobox,
  ComboboxList,
  type ComboboxOption,
} from "@repo/console/combobox";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { ChevronDown } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";

export const INPUT =
  "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2.5 text-[13px] text-accent-strong outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-ring/60 aria-invalid:border-status-critical/70 disabled:opacity-60";

/** One labelled row: label left from `sm`, the control, then its issue. */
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
    <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[10rem_minmax(0,1fr)]">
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
  mono = false,
  className,
  ...props
}: ComponentProps<"input"> & { invalid?: boolean; mono?: boolean }) {
  return (
    <input
      autoComplete="off"
      spellCheck={false}
      aria-invalid={invalid || undefined}
      className={cn(INPUT, mono && "font-mono text-xs", className)}
      {...props}
    />
  );
}

export function TextArea({
  invalid = false,
  mono = false,
  className,
  ...props
}: ComponentProps<"textarea"> & { invalid?: boolean; mono?: boolean }) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cn(
        INPUT,
        "field-sizing-content h-auto min-h-16 resize-y py-1.5 leading-relaxed",
        mono && "font-mono text-xs",
        className,
      )}
      {...props}
    />
  );
}

export function Trigger({
  label,
  placeholder,
  icon,
  invalid,
  className,
  ...props
}: ComponentProps<"button"> & {
  label: ReactNode;
  placeholder: boolean;
  icon?: ReactNode;
  invalid?: boolean;
}) {
  return (
    <button
      type="button"
      aria-invalid={invalid || undefined}
      className={cn(
        INPUT,
        "flex items-center gap-2 text-left focus-visible:border-ring/60",
        className,
      )}
      {...props}
    >
      {icon}
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          placeholder && "text-muted-foreground/70",
        )}
      >
        {label}
      </span>
      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

const CONTENT = "w-[var(--radix-popover-trigger-width)] min-w-60";

export function ChoiceInput({
  id,
  label,
  value,
  options,
  onChange,
  placeholder = "Choose",
  invalid = false,
  disabled = false,
  clearable = false,
  className,
}: {
  id?: string;
  /** Accessible name when no visible label points at it. */
  label?: string;
  value: string;
  options: readonly ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Choosing the chosen one again empties it. */
  clearable?: boolean;
  className?: string;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <Combobox
      options={options}
      value={selected ? [value] : []}
      onChange={(next) => {
        const [first] = next;
        if (first !== undefined) onChange(first);
        else if (clearable) onChange("");
      }}
      contentClassName={CONTENT}
      trigger={
        <Trigger
          id={id}
          aria-label={
            label ? `${label}: ${selected?.label ?? placeholder}` : undefined
          }
          disabled={disabled}
          invalid={invalid}
          className={className}
          placeholder={!selected && !value}
          label={selected?.label ?? (value || placeholder)}
        />
      }
    />
  );
}

export function MultiChoiceInput({
  id,
  value,
  options,
  onChange,
  placeholder,
  invalid = false,
}: {
  id?: string;
  value: readonly string[];
  options: readonly ComboboxOption[];
  onChange: (value: string[]) => void;
  placeholder: string;
  invalid?: boolean;
}) {
  const names = value.map(
    (entry) => options.find((option) => option.value === entry)?.label ?? entry,
  );
  return (
    <Combobox
      multiple
      options={options}
      value={value}
      onChange={onChange}
      contentClassName={CONTENT}
      trigger={
        <Trigger
          id={id}
          invalid={invalid}
          placeholder={names.length === 0}
          label={names.length === 0 ? placeholder : names.join(", ")}
        />
      }
    />
  );
}

/**
 * Names that mostly exist already (tags, aliases, scores): type-ahead over the
 * known ones, and what was typed becomes the last option when it is new.
 */
export function NameInput({
  id,
  label,
  value,
  known,
  onChange,
  multiple = false,
  placeholder = "None",
  invalid = false,
  accept = (name) => name.length > 0,
  className,
}: {
  id?: string;
  label?: string;
  value: readonly string[];
  known: readonly string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  placeholder?: string;
  invalid?: boolean;
  accept?: (name: string) => boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const names = [...new Set([...value, ...known])];
  const fresh = typed !== "" && !names.includes(typed) && accept(typed);
  const options: ComboboxOption[] = [
    ...names.map((name) => ({ value: name, label: name })),
    ...(fresh ? [{ value: typed, label: typed, hint: "New" }] : []),
  ];
  const text = value.length > 0 ? value.join(", ") : placeholder;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Trigger
          id={id}
          aria-label={label ? `${label}: ${text}` : undefined}
          invalid={invalid}
          placeholder={value.length === 0}
          label={text}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("p-0", CONTENT)}>
        <ComboboxList
          options={options}
          selected={value}
          search={search}
          onSearchChange={setSearch}
          emptyLabel={typed ? "Not a valid name" : "Type a name"}
          onSelect={(name) => {
            if (!multiple) {
              onChange([name]);
              setOpen(false);
              setSearch("");
              return;
            }
            onChange(
              value.includes(name)
                ? value.filter((entry) => entry !== name)
                : [...value, name],
            );
            setSearch("");
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
