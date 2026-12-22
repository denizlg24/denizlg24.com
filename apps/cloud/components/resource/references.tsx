"use client";

import {
  parseResourceId,
  type ResourceReference,
} from "@repo/schemas/platform";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { FilterBar } from "@/components/console/filter-bar";
import { useUrlState } from "@/components/console/use-url-state";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { TYPE_LABEL, topLevelId } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import { settingPathsTo, siteSettingsId } from "@/lib/console/settings-model";
import {
  ALL,
  estateQuery,
  groupReferencesQuery,
  resourceQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { useReferenceCatalog } from "./use-catalog";

export type Direction = "uses" | "usedBy";

/**
 * Edges touching `id` from its group's reference list, which holds every edge
 * with either end in the group (cross-group ones included). A vault's inbound
 * edges land on its secrets, so a parent counts edges into its children.
 */
export function useResourceReferences(id: string) {
  const parsed = parseResourceId(id);
  const group = parsed?.group ?? null;
  const references = useQuery(groupReferencesQuery, group);
  const all = references.data ?? [];
  const within = (other: string) => other === id || other.startsWith(`${id}/`);
  return {
    loading: references.loading,
    error: references.error,
    uses: all.filter((reference) => within(reference.from)),
    usedBy: all.filter((reference) => within(reference.to)),
  };
}

function SettingPaths({ reference }: { reference: ResourceReference }) {
  const from = parseResourceId(reference.from);
  const settingsId =
    from?.type === "Deniz.Web/sites" ? siteSettingsId(from) : null;
  const settings = useQuery(resourceQuery, settingsId);
  const { targets } = useReferenceCatalog(from?.group ?? "");
  if (!from) return null;
  if (settings.loading) return <Skeleton className="h-3 w-40" />;
  const resource = settings.data?.data;
  const values =
    resource?.type === "Deniz.Web/sites/settings"
      ? resource.properties.values
      : {};
  const paths = settingPathsTo(values, from.group, reference.to, targets);
  return (
    <span className="flex min-w-0 flex-col font-mono text-xs text-foreground">
      {paths.length > 0 ? (
        paths.map((path) => (
          <span key={path} className="truncate">
            {path}
          </span>
        ))
      ) : (
        <span className="text-muted-foreground">settings</span>
      )}
    </span>
  );
}

function referencePathText(reference: ResourceReference): string {
  return reference.envPrefix
    ? `connection · ${reference.envPrefix}*`
    : "connection";
}

const ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-1.5 md:grid-cols-[minmax(0,1.1fr)_7rem_minmax(0,1.4fr)_minmax(0,0.8fr)]";

function ReferenceRow({
  reference,
  direction,
}: {
  reference: ResourceReference;
  direction: Direction;
}) {
  const other = direction === "uses" ? reference.to : reference.from;
  const parsed = parseResourceId(other);
  const href = resourceHref(other);
  const estate = useQuery(estateQuery, ALL);
  const frameworks = new Map(
    (estate.data ?? []).map((resource) => [resource.id, frameworkOf(resource)]),
  );
  const name = parsed?.names.join("/") ?? other;
  return (
    <li className={`${ROW} border-b border-border/60 text-[13px]`}>
      <span className="flex min-w-0 items-center gap-2">
        {parsed ? (
          <ResourceMark
            type={parsed.type}
            framework={frameworks.get(topLevelId(other) ?? "") ?? null}
            size="sm"
            className="text-accent-strong"
          />
        ) : null}
        {href ? (
          <Link
            href={href}
            className="min-w-0 truncate font-medium text-accent-strong hover:underline"
          >
            {name}
          </Link>
        ) : (
          <span className="min-w-0 truncate font-mono text-xs">{name}</span>
        )}
      </span>
      <span className="hidden text-muted-foreground md:block">
        {parsed ? TYPE_LABEL[parsed.type] : "—"}
      </span>
      <span className="col-span-2 min-w-0 md:col-span-1">
        {reference.kind === "setting" ? (
          <SettingPaths reference={reference} />
        ) : (
          <span className="font-mono text-xs text-foreground">
            {referencePathText(reference)}
          </span>
        )}
      </span>
      <span className="row-start-1 col-start-2 flex min-w-0 items-center justify-end gap-1 md:row-auto md:col-auto md:justify-start">
        {reference.crossGroup && parsed ? (
          <Link
            href={groupHref(parsed.group)}
            title="Another group"
            className="inline-flex min-w-0 items-center gap-1 font-mono text-xs text-status-info hover:underline"
          >
            <ArrowUpRight aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{parsed.group}</span>
          </Link>
        ) : (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {parsed?.group}
          </span>
        )}
      </span>
    </li>
  );
}

function searchText(reference: ResourceReference, direction: Direction) {
  const other = direction === "uses" ? reference.to : reference.from;
  const parsed = parseResourceId(other);
  return [
    parsed?.names.join("/"),
    parsed ? TYPE_LABEL[parsed.type] : null,
    parsed?.group,
    reference.kind,
    reference.envPrefix,
  ];
}

const SEARCH_THRESHOLD = 10;

export function ReferenceList({
  title,
  references,
  direction,
  loading,
  prefix,
}: {
  title: string;
  references: readonly ResourceReference[];
  direction: Direction;
  loading: boolean;
  /** URL key prefix for this list's search. */
  prefix: string;
}) {
  const url = useUrlState();
  const query = url.get(`${prefix}q`);
  const sorted = [...references].sort((a, b) => {
    const x = direction === "uses" ? a.to : a.from;
    const y = direction === "uses" ? b.to : b.from;
    return x.localeCompare(y);
  });
  const shown = sorted.filter((reference) =>
    matchesQuery(query, searchText(reference, direction)),
  );
  return (
    <Section
      title={title}
      count={
        shown.length === references.length
          ? references.length
          : `${shown.length}/${references.length}`
      }
    >
      {references.length > SEARCH_THRESHOLD ? (
        <FilterBar
          compact
          query={query}
          onQueryChange={(value) => url.set({ [`${prefix}q`]: value })}
          placeholder={`Search ${title.toLowerCase()}`}
        />
      ) : null}
      {loading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-5" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((reference) => (
            <ReferenceRow
              key={reference.id}
              reference={reference}
              direction={direction}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

export function ReferencesTab({ id }: { id: string }) {
  const { uses, usedBy, loading } = useResourceReferences(id);
  return (
    <div className="flex flex-col gap-10">
      <ReferenceList
        title="Uses"
        references={uses}
        direction="uses"
        loading={loading}
        prefix="u"
      />
      <ReferenceList
        title="Used by"
        references={usedBy}
        direction="usedBy"
        loading={loading}
        prefix="b"
      />
    </div>
  );
}
