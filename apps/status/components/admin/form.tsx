"use client";

import { Combobox, type ComboboxOption } from "@repo/console/combobox";
import { cn } from "@repo/ui/utils";
import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Dot } from "@/components/health";
import type { ServiceRow } from "@/lib/admin-rows";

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
      aria-invalid={invalid || undefined}
      className={cn(INPUT, className)}
      {...props}
    />
  );
}

export function TextArea({
  invalid = false,
  className,
  ...props
}: ComponentProps<"textarea"> & { invalid?: boolean }) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cn(
        INPUT,
        "h-auto min-h-20 resize-y py-1.5 leading-relaxed",
        className,
      )}
      {...props}
    />
  );
}

function Trigger({
  id,
  label,
  placeholder,
  icon,
  invalid,
  disabled,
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
      id={id}
      type="button"
      disabled={disabled}
      aria-invalid={invalid || undefined}
      className={cn(
        INPUT,
        "flex items-center gap-2 text-left focus-visible:border-ring/60",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
          {icon}
        </span>
      ) : null}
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

/** A select over known options that looks like the inputs beside it. */
export function ChoiceInput({
  id,
  value,
  options,
  onChange,
  placeholder = "Choose",
  invalid = false,
  disabled = false,
  className,
  footer,
}: {
  id?: string;
  value: string;
  options: readonly ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  footer?: ReactNode;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <Combobox
      options={options}
      value={selected ? [value] : []}
      onChange={(next) => {
        const [first] = next;
        if (first !== undefined) onChange(first);
      }}
      footer={footer}
      contentClassName="w-[var(--radix-popover-trigger-width)] min-w-56"
      trigger={
        <Trigger
          id={id}
          disabled={disabled}
          invalid={invalid}
          className={className}
          icon={selected?.icon}
          placeholder={!selected}
          label={selected?.label ?? (value || placeholder)}
        />
      }
    />
  );
}

export function serviceOptions(
  services: readonly ServiceRow[],
): ComboboxOption[] {
  return services.map((service) => ({
    value: service.id,
    label: service.name,
    keywords: [service.id, service.group],
    group: service.group,
    icon: <Dot status={service.status} />,
    hint: service.visible ? undefined : "hidden",
    disabled: !service.visible,
  }));
}

/** Any number of services, chosen by type-ahead. */
export function ServicePicker({
  id,
  services,
  value,
  onChange,
  invalid = false,
  disabled = false,
}: {
  id?: string;
  services: readonly ServiceRow[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const names = value.map(
    (serviceId) =>
      services.find((service) => service.id === serviceId)?.name ?? serviceId,
  );
  return (
    <Combobox
      multiple
      options={serviceOptions(services)}
      value={value}
      onChange={onChange}
      placeholder="Search services"
      contentClassName="w-[var(--radix-popover-trigger-width)] min-w-64"
      trigger={
        <Trigger
          id={id}
          disabled={disabled}
          invalid={invalid}
          placeholder={names.length === 0}
          label={names.length === 0 ? "Choose services" : names.join(", ")}
        />
      }
    />
  );
}
