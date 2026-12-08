"use client";

import {
  parseResourceId,
  type ResourceReference,
} from "@repo/schemas/platform";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { frameworkOf, ResourceMark } from "@/components/marks";
import type { Direction } from "@/components/resource/references";
import { TYPE_LABEL, topLevelId } from "@/lib/console/kinds";
import { resourceHref, resourceTabHref } from "@/lib/console/routes";
import { ALL, estateQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

interface Linked {
  id: string;
  paths: string[];
  crossGroup: boolean;
}

/** One entry per top-level resource on the other end, with every path into it. */
function byResource(
  references: readonly ResourceReference[],
  direction: Direction,
): Linked[] {
  const map = new Map<string, Linked>();
  for (const reference of references) {
    const other = direction === "uses" ? reference.to : reference.from;
    const id = topLevelId(other) ?? other;
    const entry = map.get(id) ?? {
      id,
      paths: [],
      crossGroup: reference.crossGroup,
    };
    const path = reference.envPrefix
      ? `${reference.kind} · ${reference.envPrefix}*`
      : reference.kind;
    if (path && !entry.paths.includes(path)) entry.paths.push(path);
    map.set(id, entry);
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Resources on the other end of a reference, as marked tiles: the sites a
 * database serves, the data a site uses. Each is a link to that resource; the
 * full edge list stays on the References tab.
 */
export function LinkedResources({
  title,
  references,
  direction,
  loading,
  selfId,
}: {
  title: string;
  references: readonly ResourceReference[];
  direction: Direction;
  loading: boolean;
  /** Links "All" to this resource's References tab. */
  selfId?: string;
}) {
  const estate = useQuery(estateQuery, ALL);
  const resources = new Map(
    (estate.data ?? []).map((resource) => [resource.id, resource]),
  );
  const linked = byResource(references, direction);
  const all = selfId ? resourceTabHref(selfId, "references") : null;
  return (
    <Section
      title={title}
      count={loading ? undefined : linked.length}
      actions={
        all && linked.length > 0 ? (
          <Link
            href={all}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            References
          </Link>
        ) : null
      }
    >
      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-14" />
          ))}
        </div>
      ) : linked.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {linked.map((entry) => {
            const parsed = parseResourceId(entry.id);
            const resource = resources.get(entry.id);
            const href = resourceHref(entry.id);
            if (!parsed) return null;
            return (
              <li key={entry.id}>
                <Link
                  href={href ?? "#"}
                  className="group/linked flex min-w-0 items-center gap-3 rounded-md px-2.5 py-2 ring-1 ring-border/70 transition-colors ring-inset hover:bg-surface/60 hover:ring-border focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:outline-none"
                >
                  <ResourceMark
                    type={parsed.type}
                    framework={resource ? frameworkOf(resource) : null}
                    tile
                    size="md"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-accent-strong">
                        {parsed.names.join("/")}
                      </span>
                      {entry.crossGroup ? (
                        <span className="inline-flex min-w-0 items-center gap-0.5 font-mono text-[11px] text-status-info">
                          <ArrowUpRight
                            aria-hidden
                            className="size-3 shrink-0"
                          />
                          <span className="truncate">{parsed.group}</span>
                        </span>
                      ) : null}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {entry.paths.length > 0
                        ? entry.paths.join(", ")
                        : TYPE_LABEL[parsed.type]}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
