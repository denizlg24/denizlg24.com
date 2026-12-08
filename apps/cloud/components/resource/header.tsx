"use client";

import {
  formatResourceId,
  type Operation,
  type ParsedResourceId,
  parentResourceType,
  parseEtag,
  type Resource,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import { Loader2, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ErrorBlock } from "@/components/console/code-block";
import {
  CallerIcon,
  OperationDot,
  StateDot,
} from "@/components/console/glyphs";
import { useNow } from "@/components/console/use-now";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { shortPath } from "@/lib/console/diff";
import { operationVerb, shortAge, shortDuration } from "@/lib/console/format";
import { TYPE_LABEL } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";

function Dot() {
  return (
    <span aria-hidden className="text-border">
      ·
    </span>
  );
}

function ParentLink({ id }: { id: ParsedResourceId }) {
  const parentType = parentResourceType(id.type);
  if (!parentType) return null;
  const parent = formatResourceId({
    group: id.group,
    type: parentType,
    names: id.names.slice(0, -1),
  });
  const href = resourceHref(parent);
  return (
    <>
      <span className="inline-flex items-center gap-1">
        in
        {href ? (
          <Link
            href={href}
            className="text-foreground hover:text-accent-strong"
          >
            {id.names.at(-2)}
          </Link>
        ) : (
          id.names.at(-2)
        )}
      </span>
      <Dot />
    </>
  );
}

export function ResourceTitle({
  id,
  resource,
  meta,
  actions,
  children,
}: {
  id: ParsedResourceId;
  resource: Resource | null;
  /** Right of the title: the overflow menu. */
  actions?: ReactNode;
  /** Replaces the meta row (a deleted or missing resource). */
  meta?: ReactNode;
  /** Lines under the meta row: conflict, operation progress. */
  children?: ReactNode;
}) {
  const now = useNow();
  const name = id.names.at(-1) ?? "";
  const formatted = formatResourceId(id);
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        <ResourceMark
          type={id.type}
          framework={resource ? frameworkOf(resource) : null}
          tile
          size="lg"
          className="mt-0.5"
        />
        <h1 className="min-w-0 flex-1 font-calistoga text-3xl leading-tight break-words text-accent-strong">
          {name}
        </h1>
        {actions}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground sm:pl-[3.25rem]">
        {meta ??
          (resource ? (
            <>
              <span>{TYPE_LABEL[resource.type]}</span>
              <Dot />
              <ParentLink id={id} />
              <Link
                href={groupHref(resource.group)}
                className="text-foreground hover:text-accent-strong"
              >
                {resource.group}
              </Link>
              <Dot />
              <span className="inline-flex items-center gap-1.5 font-sans">
                <StateDot state={resource.provisioningState} />
                {resource.provisioningState}
              </span>
              {resource.physicalName &&
              resource.physicalName !== resource.name ? (
                <>
                  <Dot />
                  <span>physical {resource.physicalName}</span>
                </>
              ) : null}
              <Dot />
              <span title={resource.etag}>
                etag {parseEtag(resource.etag) ?? resource.etag}
              </span>
              <Dot />
              <span className="inline-flex items-center gap-1 font-sans">
                {shortAge(resource.systemData.lastModifiedAt, now)} by
                <CallerIcon
                  caller={resource.systemData.lastModifiedBy}
                  className="size-3"
                />
                {resource.systemData.lastModifiedBy}
              </span>
            </>
          ) : (
            <span className="break-all">{formatted}</span>
          ))}
        <CopyButton
          value={formatted}
          label="Copy id"
          className="-my-1 size-6 text-muted-foreground"
        />
      </div>
      {children ? (
        <div className="flex flex-col gap-2 pt-2 sm:pl-[3.25rem]">
          {children}
        </div>
      ) : null}
    </header>
  );
}

export function ConflictLine({
  paths,
  onReload,
}: {
  paths: readonly string[];
  onReload: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-l-2 border-status-warning pl-3 text-[13px]"
    >
      <span className="font-medium text-accent-strong">Changed underneath</span>
      {paths.length > 0 ? (
        <span className="min-w-0 font-mono text-xs break-all text-muted-foreground">
          {paths.map(shortPath).join(", ")}
        </span>
      ) : null}
      <Button variant="outline" size="sm" onClick={onReload}>
        Reload
      </Button>
    </div>
  );
}

function isOpen(operation: Operation): boolean {
  return operation.status === "Accepted" || operation.status === "Running";
}

/** One tracked 202: spinner and elapsed while open, then its outcome. */
export function OperationLine({
  operation,
  onDismiss,
}: {
  operation: Operation;
  onDismiss: () => void;
}) {
  const open = isOpen(operation);
  const now = useNow(1_000, open);
  const ended = operation.endedAt ? Date.parse(operation.endedAt) : now;
  const elapsed = ended - Date.parse(operation.startedAt);
  return (
    <div
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 border-l-2 pl-3 text-[13px]",
        operation.status === "Failed"
          ? "border-status-critical"
          : open
            ? "border-status-warning"
            : "border-status-good",
      )}
    >
      {open ? (
        <Loader2
          aria-hidden
          className="size-3.5 animate-spin text-status-warning"
        />
      ) : (
        <OperationDot status={operation.status} />
      )}
      <span className="font-medium text-accent-strong">
        {operationVerb(operation.action)}
      </span>
      <span className="text-muted-foreground">{operation.status}</span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {shortDuration(elapsed)}
      </span>
      {operation.error ? (
        <ErrorBlock error={operation.error} className="order-last basis-full" />
      ) : null}
      {!open ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss"
          className="ml-auto text-muted-foreground"
          onClick={onDismiss}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
