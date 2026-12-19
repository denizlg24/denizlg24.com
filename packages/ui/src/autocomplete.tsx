"use client";

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react";
import type * as React from "react";
import { Input } from "./input";
import { cn } from "./utils";

export interface AutocompleteOption {
  value: string;
  /** Second line under the value — a name, a status. */
  detail?: string;
  /** Right-aligned, muted. */
  meta?: React.ReactNode;
}

/**
 * A free-text input that suggests values from a list. Unlike `Combobox` the
 * typed text is the value: picking a suggestion only fills it in.
 */
export function Autocomplete({
  value,
  onValueChange,
  onPick,
  options,
  container,
  className,
  ...inputProps
}: Omit<React.ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  /** A suggestion was chosen, as opposed to typed. */
  onPick?: (value: string) => void;
  options: readonly AutocompleteOption[];
  /**
   * Where the list mounts. Inside a modal dialog pass its content node: a
   * list portalled to the body sits outside the modal layer, so it can't be
   * clicked and a click on it counts as outside the dialog.
   */
  container?: HTMLElement | null;
}) {
  return (
    <AutocompletePrimitive.Root
      items={options}
      value={value}
      onValueChange={(next, details) => {
        onValueChange(next);
        if (details.reason === "item-press") onPick?.(next);
      }}
      itemToStringValue={(option: AutocompleteOption) => option.value}
      openOnInputClick
    >
      <AutocompletePrimitive.Input
        render={<Input className={className} {...inputProps} />}
      />
      <AutocompletePrimitive.Portal container={container}>
        <AutocompletePrimitive.Positioner
          sideOffset={6}
          align="start"
          className="isolate z-[110]"
        >
          <AutocompletePrimitive.Popup
            className={cn(
              "bg-popover text-popover-foreground ring-foreground/10 max-h-80 w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-hidden rounded-md shadow-xl shadow-black/8 ring-1",
              "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-empty:hidden duration-100",
            )}
          >
            <AutocompletePrimitive.List className="max-h-[min(--spacing(80),var(--available-height))] scroll-py-1 overflow-y-auto p-1 data-empty:p-0">
              {(option: AutocompleteOption) => (
                <AutocompletePrimitive.Item
                  key={option.value}
                  value={option}
                  className="data-highlighted:bg-surface data-highlighted:text-accent-strong flex cursor-default items-center gap-3 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.value}</span>
                    {option.detail && (
                      <span className="text-muted-foreground block truncate text-xs">
                        {option.detail}
                      </span>
                    )}
                  </span>
                  {option.meta && (
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {option.meta}
                    </span>
                  )}
                </AutocompletePrimitive.Item>
              )}
            </AutocompletePrimitive.List>
          </AutocompletePrimitive.Popup>
        </AutocompletePrimitive.Positioner>
      </AutocompletePrimitive.Portal>
    </AutocompletePrimitive.Root>
  );
}
