"use client";

import { ComboboxList } from "@repo/console/combobox";
import { type HostWorkspace, hostWorkspaceIdSchema } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { CommandItem } from "@repo/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { ChevronsUpDown, Plus } from "lucide-react";
import { useState } from "react";
import { Dot } from "@/components/marks";

/** Workspaces by name; a name that is not there yet can be created. */
export function WorkspacePicker({
  id,
  value,
  workspaces,
  invalid,
  onChange,
  onCreate,
}: {
  id: string;
  value: string;
  workspaces: readonly HostWorkspace[];
  invalid: boolean;
  onChange: (id: string) => void;
  onCreate: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const name = search.trim();
  const creatable =
    name === "" ||
    (hostWorkspaceIdSchema.safeParse(name).success &&
      !workspaces.some((workspace) => workspace.id === name));
  const choose = (action: () => void) => {
    action();
    setOpen(false);
    setSearch("");
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          aria-invalid={invalid || undefined}
          className={cn(
            "w-full justify-between bg-transparent font-mono text-[13px] font-normal",
            value ? "text-accent-strong" : "text-muted-foreground",
          )}
        >
          <span className="truncate">{value || "Choose"}</span>
          <ChevronsUpDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[90vw] p-0">
        <ComboboxList
          options={workspaces.map((workspace) => ({
            value: workspace.id,
            label: workspace.id,
            icon: workspace.activeJobs > 0 ? <Dot tone="info" /> : undefined,
            hint:
              workspace.activeJobs > 0
                ? `${workspace.activeJobs} active`
                : undefined,
          }))}
          selected={[value]}
          onSelect={(choice) => choose(() => onChange(choice))}
          placeholder="Workspace"
          search={search}
          onSearchChange={setSearch}
          footer={
            creatable ? (
              <CommandItem
                forceMount
                value={`create ${name}`}
                onSelect={() => choose(() => onCreate(name))}
                className="h-8 gap-2 py-0 text-[13px]"
              >
                <Plus className="size-3.5" />
                <span className="truncate">
                  New workspace{name ? ` ${name}` : ""}
                </span>
              </CommandItem>
            ) : null
          }
        />
      </PopoverContent>
    </Popover>
  );
}
