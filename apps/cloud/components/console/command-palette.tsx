"use client";

import { useTheme } from "@repo/cloud-ui/theme";
import type { Resource } from "@repo/schemas/platform";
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
import {
  ArrowRight,
  Layers,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Server,
  Sun,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CREATABLE_TYPES,
  CREATE_LABEL,
  type CreatableType,
} from "@/lib/console/create-model";
import { summarizeGroups } from "@/lib/console/estate";
import { kindOf, TYPE_LABEL } from "@/lib/console/kinds";
import {
  groupHref,
  INFRA_PAGES,
  PLATFORM_TABS,
  resourceHref,
  scopeOf,
} from "@/lib/console/routes";
import { commandFilter } from "@/lib/console/search";
import {
  ALL,
  estateQuery,
  groupsQuery,
  resourceSearchQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { HealthDot, KindIcon } from "./glyphs";

const HEADING =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em]";
const ITEM = "h-9 gap-2.5 py-0 text-[13px]";
const IDLE_RESOURCES = 6;

function useDebounced(value: string, ms: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** ⌘K: groups, resources and navigation in one type-ahead list. */
export function CommandPalette({
  open,
  onOpenChange,
  onSignOut,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSignOut: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const scope = scopeOf(pathname);
  const scopeGroup =
    scope.kind === "group" || scope.kind === "resource" ? scope.group : null;
  const { setTheme } = useTheme();
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim(), 150);
  const groups = useQuery(groupsQuery, open ? ALL : null);
  const estate = useQuery(estateQuery, open ? ALL : null);
  const remote = useQuery(
    resourceSearchQuery,
    open && query.length > 0 ? query : null,
  );

  const summaries = summarizeGroups(groups.data ?? [], estate.data ?? []);
  const known = estate.data ?? [];
  // The estate covers name, physical name, type and group locally; the API's
  // name search adds anything the cached estate has not seen yet.
  const extra = (remote.data ?? []).filter(
    (resource) => !known.some((entry) => entry.id === resource.id),
  );
  const resources: Resource[] =
    search.trim().length > 0
      ? [...known, ...extra]
      : [...known]
          .sort((a, b) =>
            a.systemData.lastModifiedAt < b.systemData.lastModifiedAt ? 1 : -1,
          )
          .slice(0, IDLE_RESOURCES);

  // Idle: create in the group on screen. Typing: every type in every group,
  // so "new postgres shortn-prod" lands on a prefilled form.
  const createTargets: { type: CreatableType; group: string | null }[] =
    search.trim().length > 0
      ? CREATABLE_TYPES.flatMap((type) => [
          { type, group: null },
          ...summaries.map((summary) => ({ type, group: summary.group.name })),
        ])
      : CREATABLE_TYPES.map((type) => ({ type, group: scopeGroup }));
  const newHref = (type: string, group: string | null) =>
    `/new?type=${encodeURIComponent(type)}${group ? `&group=${encodeURIComponent(group)}` : ""}`;

  const close = () => {
    onOpenChange(false);
    setSearch("");
  };
  const go = (href: string) => {
    close();
    router.push(href);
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
        <DialogDescription className="sr-only">
          Groups, resources and pages
        </DialogDescription>
        <Command filter={commandFilter} className="bg-transparent">
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="Groups, resources, pages"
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
            <CommandGroup heading="Resources" className={HEADING}>
              {resources.map((resource) => {
                const href = resourceHref(resource.id);
                return (
                  <CommandItem
                    key={resource.id}
                    value={resource.id}
                    keywords={[
                      resource.name,
                      resource.physicalName ?? "",
                      TYPE_LABEL[resource.type],
                      resource.group,
                    ]}
                    onSelect={() => href && go(href)}
                    className={ITEM}
                  >
                    <KindIcon kind={kindOf(resource.type)} />
                    <span className="min-w-0 truncate text-accent-strong">
                      {resource.name}
                    </span>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {TYPE_LABEL[resource.type]}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                      {resource.group}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
            <CommandGroup heading="Groups" className={HEADING}>
              {summaries.map((summary) => (
                <CommandItem
                  key={summary.group.name}
                  value={`group:${summary.group.name}`}
                  keywords={[
                    summary.group.name,
                    ...Object.values(summary.group.tags),
                  ]}
                  onSelect={() => go(groupHref(summary.group.name))}
                  className={ITEM}
                >
                  <span className="flex size-4 items-center justify-center">
                    <HealthDot health={summary.health} />
                  </span>
                  <span className="min-w-0 truncate text-accent-strong">
                    {summary.group.name}
                  </span>
                  <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                    {summary.total}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Go to" className={HEADING}>
              {PLATFORM_TABS.map((tab) => (
                <CommandItem
                  key={tab.href}
                  value={`page:${tab.href}`}
                  keywords={[tab.label]}
                  onSelect={() => go(tab.href)}
                  className={ITEM}
                >
                  {tab.href === "/groups" ? <LayoutGrid /> : <ArrowRight />}
                  {tab.label}
                </CommandItem>
              ))}
              {INFRA_PAGES.map((page) => (
                <CommandItem
                  key={page.href}
                  value={`page:${page.href}`}
                  keywords={[page.label, "infrastructure"]}
                  onSelect={() => go(page.href)}
                  className={ITEM}
                >
                  <Server />
                  {page.label}
                  <span className="ml-auto text-xs text-muted-foreground">
                    Infrastructure
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Create" className={HEADING}>
              {createTargets.map(({ type, group }) => (
                <CommandItem
                  key={`${type}:${group ?? ""}`}
                  value={`new:${type}:${group ?? ""}`}
                  keywords={[
                    "new",
                    "create",
                    CREATE_LABEL[type],
                    TYPE_LABEL[type],
                    group ?? "",
                  ]}
                  onSelect={() => go(newHref(type, group))}
                  className={ITEM}
                >
                  <Plus />
                  <span className="text-accent-strong">
                    New {CREATE_LABEL[type]}
                  </span>
                  {group ? (
                    <span className="min-w-0 truncate text-muted-foreground">
                      in <span className="font-mono text-xs">{group}</span>
                    </span>
                  ) : null}
                  <KindIcon
                    kind={kindOf(type)}
                    className="ml-auto text-muted-foreground"
                  />
                </CommandItem>
              ))}
              <CommandItem
                value="new:group"
                keywords={["new", "create", "group", "resource group"]}
                onSelect={() => go("/new?type=group")}
                className={ITEM}
              >
                <Layers />
                <span className="text-accent-strong">New group</span>
              </CommandItem>
            </CommandGroup>
            <CommandGroup heading="Actions" className={HEADING}>
              {(
                [
                  ["light", Sun],
                  ["dark", Moon],
                  ["system", Monitor],
                ] as const
              ).map(([theme, Icon]) => (
                <CommandItem
                  key={theme}
                  value={`theme:${theme}`}
                  keywords={["theme", theme]}
                  onSelect={() => {
                    setTheme(theme);
                    close();
                  }}
                  className={ITEM}
                >
                  <Icon />
                  Theme: {theme}
                </CommandItem>
              ))}
              <CommandItem
                value="sign-out"
                keywords={["sign out", "log out"]}
                onSelect={() => {
                  close();
                  onSignOut();
                }}
                className={ITEM}
              >
                <LogOut />
                Sign out
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
