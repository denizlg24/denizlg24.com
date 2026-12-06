"use client";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@repo/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { Check } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { commandFilter } from "@/lib/console/search";

export interface ComboboxOption {
  value: string;
  label: string;
  /** Extra text the type-ahead matches on: ids, physical names, types. */
  keywords?: string[];
  /** Options sharing a group render under one heading, in first-seen order. */
  group?: string;
  icon?: ReactNode;
  /** Right-aligned secondary text: a count, a type, an age. */
  hint?: ReactNode;
  disabled?: boolean;
}

function grouped(options: readonly ComboboxOption[]) {
  const groups = new Map<string, ComboboxOption[]>();
  for (const option of options) {
    const key = option.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  return [...groups.entries()];
}

/** Tab accepts the highlighted option, like Enter, so typing never leaves the keyboard. */
function acceptOnTab(
  event: KeyboardEvent<HTMLInputElement>,
  list: HTMLElement | null,
) {
  if (event.key !== "Tab" || event.shiftKey) return;
  const active = list?.querySelector<HTMLElement>(
    "[cmdk-item][data-selected=true]",
  );
  if (!active) return;
  event.preventDefault();
  active.click();
}

/**
 * The type-ahead list on its own, for surfaces that already own their
 * popover or dialog (the ⌘K palette, a crumb switcher).
 */
export function ComboboxList({
  options,
  selected,
  onSelect,
  placeholder = "Search",
  emptyLabel = "No matches",
  search,
  onSearchChange,
  footer,
  className,
  listClassName,
  shouldFilter = true,
}: {
  options: readonly ComboboxOption[];
  selected?: readonly string[];
  onSelect: (value: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  /** Controlled query, for lists that fetch as the user types. */
  search?: string;
  onSearchChange?: (value: string) => void;
  /** Rendered after the options, inside the keyboard-navigable list. */
  footer?: ReactNode;
  className?: string;
  listClassName?: string;
  shouldFilter?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const chosen = new Set(selected ?? []);

  return (
    <Command
      shouldFilter={shouldFilter}
      filter={commandFilter}
      className={cn("bg-transparent", className)}
    >
      <CommandInput
        placeholder={placeholder}
        value={search}
        onValueChange={onSearchChange}
        onKeyDown={(event) => acceptOnTab(event, listRef.current)}
        className="h-9 text-[13px]"
      />
      <CommandList ref={listRef} className={cn("max-h-72 p-1", listClassName)}>
        <CommandEmpty className="py-5 text-center text-xs text-muted-foreground">
          {emptyLabel}
        </CommandEmpty>
        {grouped(options).map(([group, items]) => (
          <CommandGroup
            key={group || "_"}
            heading={group || undefined}
            className="p-0 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em]"
          >
            {items.map((option) => (
              <CommandItem
                key={option.value}
                value={option.value}
                keywords={[option.label, ...(option.keywords ?? [])]}
                disabled={option.disabled}
                onSelect={() => onSelect(option.value)}
                className="h-8 gap-2 py-0 text-[13px]"
              >
                {option.icon ? (
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
                    {option.icon}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.hint ? (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {option.hint}
                  </span>
                ) : null}
                {selected ? (
                  <Check
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 text-accent-strong",
                      !chosen.has(option.value) && "invisible",
                    )}
                  />
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {footer ? (
          <>
            <CommandSeparator className="my-1" />
            {footer}
          </>
        ) : null}
      </CommandList>
    </Command>
  );
}

/**
 * A trigger plus a searchable popover over real options. Single-select closes
 * on choice; `multiple` toggles and stays open.
 */
export function Combobox({
  options,
  value,
  onChange,
  multiple = false,
  trigger,
  placeholder,
  emptyLabel,
  align = "start",
  contentClassName,
  footer,
}: {
  options: readonly ComboboxOption[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  /** The trigger element; it receives the popover's open state via aria. */
  trigger: ReactNode;
  placeholder?: string;
  emptyLabel?: string;
  align?: "start" | "center" | "end";
  contentClassName?: string;
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  const select = (choice: string) => {
    if (!multiple) {
      onChange(value.includes(choice) ? [] : [choice]);
      setOpen(false);
      return;
    }
    onChange(
      value.includes(choice)
        ? value.filter((entry) => entry !== choice)
        : [...value, choice],
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        className={cn("w-64 p-0", contentClassName)}
      >
        <ComboboxList
          options={options}
          selected={value}
          onSelect={select}
          placeholder={placeholder}
          emptyLabel={emptyLabel}
          footer={footer}
        />
      </PopoverContent>
    </Popover>
  );
}
