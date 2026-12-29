"use client";

import { Button } from "@repo/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@repo/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { Check, ChevronDown, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { matchesQuery } from "./format";

export interface PickerOption {
  value: string;
  label?: string;
  hint?: ReactNode;
  /** Further text the search matches. */
  keywords?: readonly string[];
  group?: string;
}

const CUSTOM = "\u0000custom";

function groups(options: readonly PickerOption[]): [string, PickerOption[]][] {
  const found = new Map<string, PickerOption[]>();
  for (const option of options) {
    const key = option.group ?? "";
    const list = found.get(key);
    if (list) list.push(option);
    else found.set(key, [option]);
  }
  return [...found];
}

/**
 * A type-ahead over real values. `validate` also allows a typed value that is
 * not in the list, once it returns null.
 */
export function Picker({
  id,
  value,
  onChange,
  options,
  placeholder = "None",
  searchPlaceholder = "Search",
  emptyLabel = "No matches",
  validate,
  clearable = false,
  disabled = false,
  invalid = false,
  mono = false,
  variant = "field",
  label,
  className,
}: {
  id?: string;
  value: string | null;
  onChange: (value: string | null) => void;
  options: readonly PickerOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  validate?: (text: string) => string | null;
  clearable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  mono?: boolean;
  /** `field` for forms, `quiet` for toolbars and rows. */
  variant?: "field" | "quiet";
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const selected = options.find((option) => option.value === value);
  const text = selected?.label ?? value;
  const customError =
    validate && typed && !options.some((option) => option.value === typed)
      ? validate(typed)
      : undefined;

  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch("");
  };
  const choose = (next: string | null) => {
    onChange(next);
    change(false);
  };

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={label ? (text ? `${label}: ${text}` : label) : undefined}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          variant={variant === "field" ? "outline" : "ghost"}
          size={variant === "field" ? "default" : "sm"}
          className={cn(
            "min-w-0 shrink font-normal",
            variant === "field" ? "w-full justify-between" : "max-w-full px-2",
            variant === "quiet" && !text && "text-muted-foreground",
            className,
          )}
        >
          <span
            className={cn(
              "min-w-0 truncate",
              mono && text && "font-mono text-xs",
              variant === "field" && !text && "text-muted-foreground",
            )}
          >
            {text ?? placeholder}
          </span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-1.5rem)] min-w-72 p-0"
      >
        <Command
          className="bg-transparent"
          filter={(item, query, keywords) =>
            item === CUSTOM || matchesQuery(query, [item, ...(keywords ?? [])])
              ? 1
              : 0
          }
        >
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
            className="text-[13px]"
          />
          <CommandList>
            <CommandEmpty className="py-5 text-center text-xs text-muted-foreground">
              {emptyLabel}
            </CommandEmpty>
            {groups(options).map(([group, items]) => (
              <CommandGroup key={group} heading={group || undefined}>
                {items.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.value}
                    keywords={[option.label ?? "", ...(option.keywords ?? [])]}
                    onSelect={() => choose(option.value)}
                    className="text-[13px]"
                  >
                    <Check
                      className={cn(
                        "size-3.5",
                        option.value !== value && "invisible",
                      )}
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        mono && "font-mono text-xs",
                      )}
                    >
                      {option.label ?? option.value}
                    </span>
                    {option.hint ? (
                      <span className="max-w-1/2 shrink-0 truncate text-[11px] tabular-nums text-muted-foreground">
                        {option.hint}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {customError !== undefined ? (
              <CommandGroup>
                <CommandItem
                  value={CUSTOM}
                  disabled={customError !== null}
                  onSelect={() => choose(typed)}
                  className="text-[13px]"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {typed}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-[11px] text-muted-foreground",
                      customError && "text-status-critical",
                    )}
                  >
                    {customError ?? "Use"}
                  </span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {clearable && value !== null && !typed ? (
              <CommandGroup>
                <CommandItem
                  value="Clear"
                  onSelect={() => choose(null)}
                  className="text-[13px] text-muted-foreground"
                >
                  <X className="size-3.5" />
                  Clear
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
