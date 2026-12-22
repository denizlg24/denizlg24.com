"use client";

import { pluralize } from "@repo/cloud-ui/format";
import {
  type Lock,
  type Resource,
  resourceTypeProvider,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { Skeleton } from "@repo/ui/skeleton";
import { ChevronDown, Lock as LockIcon, Plus } from "lucide-react";
import Link from "next/link";
import { CallerIcon } from "@/components/console/glyphs";
import { GroupIcon } from "@/components/console/group-icon";
import { ScopeTabs } from "@/components/console/scope-tabs";
import { useNow } from "@/components/console/use-now";
import { ResourceMark } from "@/components/marks";
import {
  CREATABLE_TYPES,
  CREATE_LABEL,
  type CreatableType,
} from "@/lib/console/create-model";
import { shortAge } from "@/lib/console/format";
import { PROVIDER_LABEL } from "@/lib/console/kinds";
import { newResourceHref } from "@/lib/console/routes";
import {
  groupContentsQuery,
  groupLocksQuery,
  groupQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

function NewMenu({ group }: { group: string }) {
  const byProvider = new Map<string, CreatableType[]>();
  for (const type of CREATABLE_TYPES) {
    const provider = PROVIDER_LABEL[resourceTypeProvider(type)];
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), type]);
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="gap-1">
          <Plus />
          New
          <ChevronDown className="size-3 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {[...byProvider].map(([provider, types], index) => (
          <DropdownMenuGroup key={provider}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              {provider}
            </DropdownMenuLabel>
            {types.map((type) => (
              <DropdownMenuItem key={type} asChild>
                <Link href={newResourceHref(type, group)}>
                  <ResourceMark type={type} size="sm" />
                  {CREATE_LABEL[type]}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LockBadge({ locks }: { locks: Lock[] }) {
  if (locks.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-3">
      {locks.map((lock) => (
        <span
          key={lock.id}
          title={lock.notes ?? undefined}
          className="inline-flex items-center gap-1.5 text-xs text-accent-strong"
        >
          <LockIcon aria-hidden className="size-3 text-muted-foreground" />
          {lock.level}
        </span>
      ))}
    </span>
  );
}

function latestOf(resources: readonly Resource[]): Resource | null {
  return resources.reduce<Resource | null>(
    (best, resource) =>
      !best ||
      resource.systemData.lastModifiedAt > best.systemData.lastModifiedAt
        ? resource
        : best,
    null,
  );
}

/**
 * Title, meta and tabs shared by the group's Resources, Activity and
 * Settings pages. Reads the same cached queries the pages do.
 */
export function GroupHeader({ group }: { group: string }) {
  const now = useNow();
  const detail = useQuery(groupQuery, group);
  const contents = useQuery(groupContentsQuery, group);
  const locks = useQuery(groupLocksQuery, group);
  const data = detail.data?.data ?? null;
  const missing = detail.status === 404;
  const resources = contents.data?.resources ?? null;
  const latest = resources ? latestOf(resources) : null;
  const groupLocks = data
    ? (locks.data ?? []).filter((lock) => lock.scope === data.id)
    : [];

  return (
    <header className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="flex min-w-0 items-center gap-3 font-calistoga text-3xl leading-tight break-words text-accent-strong">
            <GroupIcon name={group} size="lg" />
            <span className="min-w-0">{group}</span>
          </h1>
          {data ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <LockBadge locks={groupLocks} />
              <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                {Object.entries(data.tags).map(([key, value], index) => (
                  <span key={key} title={key}>
                    {index > 0 ? (
                      <span className="mr-1.5 text-border">·</span>
                    ) : null}
                    {value}
                  </span>
                ))}
              </span>
              <NewMenu group={data.name} />
            </div>
          ) : null}
        </div>
        {missing ? null : resources ? (
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {pluralize(resources.length, "resource")}
            </span>
            <span className="text-border">·</span>
            <span className="tabular-nums">
              {pluralize(
                resources.filter(
                  (resource) => resource.type === "Deniz.Web/sites",
                ).length,
                "site",
              )}
            </span>
            {latest ? (
              <>
                <span className="text-border">·</span>
                <span className="inline-flex items-center gap-1">
                  last change {shortAge(latest.systemData.lastModifiedAt, now)}{" "}
                  by
                  <CallerIcon
                    caller={latest.systemData.lastModifiedBy}
                    className="size-3"
                  />
                  {latest.systemData.lastModifiedBy}
                </span>
              </>
            ) : null}
          </p>
        ) : contents.error ? null : (
          <Skeleton className="h-3 w-72 max-w-full" />
        )}
      </div>
      {missing ? null : <ScopeTabs />}
    </header>
  );
}
