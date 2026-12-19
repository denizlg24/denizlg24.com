"use client";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@repo/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@repo/ui/dialog";
import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PaletteCommand } from "./nav";
import { commandFilter } from "./search";

const HEADING =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em]";
const ITEM = "h-9 gap-2.5 py-0 text-[13px]";

function grouped(commands: readonly PaletteCommand[]) {
  const groups = new Map<string, PaletteCommand[]>();
  for (const command of commands) {
    groups.set(command.group, [...(groups.get(command.group) ?? []), command]);
  }
  return [...groups.entries()];
}

/** ⌘K: every page and record the app hands it, in one type-ahead list. */
export function CommandPalette({
  open,
  onOpenChange,
  commands,
  placeholder = "Search",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: readonly PaletteCommand[];
  placeholder?: string;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");

  const close = () => {
    onOpenChange(false);
    setSearch("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setSearch("");
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Go to</DialogTitle>
        <DialogDescription className="sr-only">{placeholder}</DialogDescription>
        <Command filter={commandFilter} className="bg-transparent">
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={placeholder}
            className="text-sm"
            onKeyDown={(event) => {
              if (event.key !== "Tab" || event.shiftKey) return;
              const active = event.currentTarget
                .closest("[cmdk-root]")
                ?.querySelector<HTMLElement>("[cmdk-item][data-selected=true]");
              if (!active) return;
              event.preventDefault();
              active.click();
            }}
          />
          <CommandList className="max-h-[min(26rem,60vh)] p-1.5">
            <CommandEmpty className="py-8 text-center text-xs text-muted-foreground">
              No matches
            </CommandEmpty>
            {grouped(commands).map(([group, items]) => (
              <CommandGroup key={group} heading={group} className={HEADING}>
                {items.map((command) => (
                  <CommandItem
                    key={command.id}
                    value={command.id}
                    keywords={[
                      command.label,
                      group,
                      ...(command.keywords ?? []),
                    ]}
                    onSelect={() => {
                      close();
                      if (command.onSelect) command.onSelect();
                      else if (command.href) router.push(command.href);
                    }}
                    className={ITEM}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
                      {command.icon ?? <ArrowRight />}
                    </span>
                    <span className="min-w-0 truncate text-accent-strong">
                      {command.label}
                    </span>
                    {command.hint ? (
                      <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">
                        {command.hint}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
