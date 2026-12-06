"use client";

import {
  formatResourceId,
  type ParsedResourceId,
  parentResourceType,
} from "@repo/schemas/platform";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { Fragment } from "react";
import {
  type ConsoleScope,
  groupHref,
  resourceHref,
  resourceTabHref,
} from "@/lib/console/routes";

interface Crumb {
  href: string;
  label: string;
  mono?: boolean;
}

/** Every resource above `id`, outermost first: `site` for `site/domains/x`. */
function ancestorsOf(id: ParsedResourceId): Crumb[] {
  const crumbs: Crumb[] = [];
  let type = parentResourceType(id.type);
  let names = id.names.slice(0, -1);
  while (type && names.length > 0) {
    const href = resourceHref(
      formatResourceId({ group: id.group, type, names }),
    );
    if (href) crumbs.unshift({ href, label: names.at(-1) ?? "", mono: true });
    type = parentResourceType(type);
    names = names.slice(0, -1);
  }
  return crumbs;
}

function crumbsFor(scope: ConsoleScope): Crumb[] {
  switch (scope.kind) {
    case "group":
      return [{ href: "/groups", label: "Groups" }];
    case "resource": {
      const base = [
        { href: "/groups", label: "Groups" },
        { href: groupHref(scope.group), label: scope.group, mono: true },
        ...ancestorsOf(scope.id),
      ];
      if (scope.deploymentId === undefined) return base;
      const site = resourceHref(formatResourceId(scope.id));
      const deployments = resourceTabHref(scope.id, "deployments");
      return [
        ...base,
        ...(site
          ? [{ href: site, label: scope.id.names.at(-1) ?? "", mono: true }]
          : []),
        ...(deployments ? [{ href: deployments, label: "Deployments" }] : []),
      ];
    }
    default:
      return [];
  }
}

/** The quiet line above a group or resource title: where it sits. */
export function Crumbs({
  scope,
  className,
}: {
  scope: ConsoleScope;
  className?: string;
}) {
  const crumbs = crumbsFor(scope);
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {crumbs.map((crumb, index) => (
          <Fragment key={crumb.href}>
            {index > 0 ? (
              <li aria-hidden className="text-border">
                /
              </li>
            ) : null}
            <li className="min-w-0">
              <Link
                href={crumb.href}
                className={cn(
                  "truncate transition-colors hover:text-accent-strong",
                  crumb.mono && "font-mono text-[11px]",
                )}
              >
                {crumb.label}
              </Link>
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}
