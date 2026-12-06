"use client";

import {
  formatResourceId,
  type ParsedResourceId,
  parentResourceType,
  type ResourceType,
} from "@repo/schemas/platform";
import { CommandItem } from "@repo/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { ChevronsUpDown, LayoutGrid } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { summarizeGroups } from "@/lib/console/estate";
import { kindOf, TYPE_LABEL, topLevelOf } from "@/lib/console/kinds";
import {
  type ConsoleScope,
  groupHref,
  INFRA_PAGES,
  resourceHref,
} from "@/lib/console/routes";
import {
  ALL,
  childrenKey,
  childrenQuery,
  estateQuery,
  groupContentsQuery,
  groupsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ComboboxList, type ComboboxOption } from "./combobox";
import { HealthDot, KindIcon, LogoMark } from "./glyphs";

function Slash() {
  return (
    <svg
      viewBox="0 0 16 24"
      aria-hidden
      className="h-5 w-3 shrink-0 text-border"
    >
      <path
        d="M11 4 5 20"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * One crumb: the label navigates, the chevron opens a type-ahead list of its
 * siblings. Both are keyboard reachable.
 */
function CrumbSegment({
  href,
  label,
  icon,
  current,
  options,
  onSelect,
  placeholder,
  footer,
  loading,
}: {
  href: string;
  label: string;
  icon?: ReactNode;
  current: string;
  options: readonly ComboboxOption[];
  onSelect: (value: string) => void;
  placeholder: string;
  footer?: (close: () => void) => ReactNode;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 items-center">
      <Link
        href={href}
        className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium text-accent-strong transition-colors hover:bg-surface"
      >
        {icon}
        <span className="truncate">{label}</span>
      </Link>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Switch ${placeholder.toLowerCase()}`}
            className="flex h-7 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=open]:bg-surface"
          >
            <ChevronsUpDown className="size-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-0">
          <ComboboxList
            options={options}
            selected={[current]}
            placeholder={placeholder}
            emptyLabel={loading ? "Loading" : "No matches"}
            onSelect={(value) => {
              setOpen(false);
              onSelect(value);
            }}
            footer={footer?.(() => setOpen(false))}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function GroupCrumb({ group }: { group: string }) {
  const router = useRouter();
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const summaries = summarizeGroups(groups.data ?? [], estate.data ?? []);
  const options: ComboboxOption[] = summaries.map((summary) => ({
    value: summary.group.name,
    label: summary.group.name,
    keywords: Object.values(summary.group.tags),
    icon: <HealthDot health={summary.health} />,
    hint: summary.stage ?? undefined,
  }));

  return (
    <CrumbSegment
      href={groupHref(group)}
      label={group}
      current={group}
      options={options}
      loading={groups.loading}
      placeholder="Group"
      onSelect={(value) => router.push(groupHref(value))}
      footer={(close) => (
        <CommandItem
          value="__all-groups"
          onSelect={() => {
            close();
            router.push("/groups");
          }}
          className="h-8 gap-2 py-0 text-[13px] text-muted-foreground"
        >
          <LayoutGrid className="size-3.5" />
          All groups
        </CommandItem>
      )}
    />
  );
}

function ResourceCrumb({
  group,
  type,
  name,
}: {
  group: string;
  type: ResourceType;
  name: string;
}) {
  const router = useRouter();
  const contents = useQuery(groupContentsQuery, group);
  const options: ComboboxOption[] = (contents.data?.resources ?? []).map(
    (resource) => ({
      value: resource.id,
      label: resource.name,
      keywords: [TYPE_LABEL[resource.type], resource.physicalName ?? ""],
      icon: <KindIcon kind={kindOf(resource.type)} />,
      hint: TYPE_LABEL[resource.type],
    }),
  );
  const id = formatResourceId({ group, type, names: [name] });

  return (
    <CrumbSegment
      href={resourceHref(id) ?? groupHref(group)}
      label={name}
      icon={<KindIcon kind={kindOf(type)} className="text-muted-foreground" />}
      current={id}
      options={options}
      loading={contents.loading}
      placeholder="Resource"
      onSelect={(value) => {
        const href = resourceHref(value);
        if (href) router.push(href);
      }}
    />
  );
}

/** A child resource (secret, domain, slot): its siblings under the same parent. */
function ChildCrumb({ id }: { id: ParsedResourceId }) {
  const router = useRouter();
  const children = useQuery(childrenQuery, childrenKey(id.group, id.type));
  const parent = formatResourceId({
    group: id.group,
    type: parentResourceType(id.type) ?? id.type,
    names: id.names.slice(0, -1),
  });
  const current = formatResourceId(id);
  const options: ComboboxOption[] = (children.data ?? [])
    .filter((child) => child.id.startsWith(`${parent}/`))
    .map((child) => ({
      value: child.id,
      label: child.name,
      icon: <KindIcon kind={kindOf(child.type)} />,
    }));
  return (
    <CrumbSegment
      href={resourceHref(current) ?? groupHref(id.group)}
      label={id.names.at(-1) ?? ""}
      current={current}
      options={options}
      loading={children.loading}
      placeholder={TYPE_LABEL[id.type]}
      onSelect={(value) => {
        const href = resourceHref(value);
        if (href) router.push(href);
      }}
    />
  );
}

function InfraCrumb({ pathname }: { pathname: string }) {
  const router = useRouter();
  const current =
    [...INFRA_PAGES]
      .reverse()
      .find(
        (page) =>
          pathname === page.href || pathname.startsWith(`${page.href}/`),
      )?.href ?? "/infra";
  return (
    <CrumbSegment
      href="/infra"
      label="Infrastructure"
      current={current}
      options={INFRA_PAGES.map((page) => ({
        value: page.href,
        label: page.label,
      }))}
      placeholder="Page"
      onSelect={(value) => router.push(value)}
    />
  );
}

export function Crumbs({
  scope,
  pathname,
}: {
  scope: ConsoleScope;
  pathname: string;
}) {
  return (
    <nav
      aria-label="Scope"
      className="-ml-1.5 flex min-w-0 flex-1 items-center gap-0.5"
    >
      <Link
        href="/"
        className={cn(
          "flex h-7 shrink-0 items-center gap-2 rounded-md px-1.5 text-[13px] font-medium text-accent-strong transition-colors hover:bg-surface",
        )}
      >
        <LogoMark />
        <span className={cn(scope.kind !== "platform" && "hidden sm:inline")}>
          deniz
        </span>
      </Link>
      {scope.kind === "infra" ? (
        <>
          <Slash />
          <InfraCrumb pathname={pathname} />
        </>
      ) : null}
      {scope.kind === "group" || scope.kind === "resource" ? (
        <>
          <Slash />
          <GroupCrumb group={scope.group} />
        </>
      ) : null}
      {scope.kind === "resource" ? (
        <>
          <Slash />
          <ResourceCrumb
            group={scope.group}
            type={topLevelOf(scope.id).type}
            name={scope.id.names[0] ?? ""}
          />
          {scope.id.names.length > 1 ? (
            <span className="hidden min-w-0 items-center sm:flex">
              <Slash />
              <ChildCrumb id={scope.id} />
            </span>
          ) : null}
        </>
      ) : null}
    </nav>
  );
}
