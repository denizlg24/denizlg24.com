"use client";

import {
  parseEtag,
  parseResourceId,
  type Resource,
} from "@repo/schemas/platform";
import { CopyButton } from "@repo/ui/copy-button";
import { Properties, Property } from "@repo/ui/properties";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import Link from "next/link";
import { CallerIcon, KindIcon, StateDot } from "@/components/console/glyphs";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { shortAge } from "@/lib/console/format";
import { kindOf, TYPE_LABEL } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { resourceQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

type Scalar = string | number | boolean | null;

/** One level of nesting flattened to `repository.owner`; deeper values stay JSON. */
function propertyRows(
  properties: Record<string, unknown>,
): [string, unknown][] {
  return Object.entries(properties).flatMap(
    ([key, value]): [string, unknown][] =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(value).map(
            ([inner, innerValue]): [string, unknown] => [
              `${key}.${inner}`,
              innerValue,
            ],
          )
        : [[key, value]],
  );
}

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  if (typeof value === "string") {
    const href = value.startsWith("/resourceGroups/")
      ? resourceHref(value)
      : null;
    if (href) {
      return (
        <Link href={href} className="font-mono text-xs hover:underline">
          {value}
        </Link>
      );
    }
    return <span className="break-words font-mono text-xs">{value}</span>;
  }
  if (isScalar(value)) {
    return (
      <span className="font-mono text-xs tabular-nums">{String(value)}</span>
    );
  }
  return (
    <span className="break-words font-mono text-xs">
      {JSON.stringify(value)}
    </span>
  );
}

function Title({ id, resource }: { id: string; resource: Resource | null }) {
  const now = useNow();
  const parsed = parseResourceId(id);
  const name = parsed?.names.at(-1) ?? id;
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {parsed ? (
          <KindIcon
            kind={kindOf(parsed.type)}
            className="mt-2.5 size-5 text-muted-foreground"
          />
        ) : null}
        <h1 className="min-w-0 flex-1 font-calistoga text-3xl leading-tight text-accent-strong break-words">
          {name}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground">
        {resource ? (
          <>
            <span>{TYPE_LABEL[resource.type]}</span>
            <span className="text-border">·</span>
            <Link
              href={groupHref(resource.group)}
              className="hover:text-accent-strong"
            >
              {resource.group}
            </Link>
            <span className="text-border">·</span>
            <span className="inline-flex items-center gap-1.5 font-sans">
              <StateDot state={resource.provisioningState} />
              {resource.provisioningState}
            </span>
            {resource.physicalName ? (
              <>
                <span className="text-border">·</span>
                <span>physical {resource.physicalName}</span>
              </>
            ) : null}
            <span className="text-border">·</span>
            <span>etag {parseEtag(resource.etag) ?? resource.etag}</span>
            <span className="text-border">·</span>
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
          <span>{id}</span>
        )}
      </div>
    </header>
  );
}

export function ResourceView({ id }: { id: string }) {
  const result = useQuery(resourceQuery, id, { intervalMs: 30_000 });

  if (!result.data) {
    if (result.status === 404) {
      return (
        <ConsolePage className="gap-3">
          <Title id={id} resource={null} />
          <p className="text-sm text-muted-foreground">Not found</p>
        </ConsolePage>
      );
    }
    if (result.error) {
      return (
        <ConsolePage>
          <LoadFailure
            error={result.error}
            unreachable={result.unreachable}
            onRetry={() => void result.reload()}
          />
        </ConsolePage>
      );
    }
    return (
      <ConsolePage className="gap-8">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-3 w-96 max-w-full" />
        </div>
        <div className="grid gap-x-12 gap-y-2 md:grid-cols-2">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-5" />
          ))}
        </div>
      </ConsolePage>
    );
  }

  const resource = result.data.data;
  const rows = propertyRows(resource.properties);
  const half = Math.ceil(rows.length / 2);
  const tags = Object.entries(resource.tags);
  const json = JSON.stringify(resource, null, 2);

  return (
    <ConsolePage className="gap-10">
      <Title id={id} resource={resource} />

      {resource.provisioningError ? (
        <p className="text-[13px] text-status-critical">
          <span className="font-mono text-xs">
            {resource.provisioningError.code}
          </span>{" "}
          {resource.provisioningError.message}
        </p>
      ) : null}

      <Section title="Properties" count={rows.length}>
        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">—</p>
        ) : (
          <div className="grid gap-x-12 md:grid-cols-2">
            {[rows.slice(0, half), rows.slice(half)].map((column, index) => (
              <Properties key={index}>
                {column.map(([key, value]) => (
                  <Property key={key} label={key}>
                    <Value value={value} />
                  </Property>
                ))}
              </Properties>
            ))}
          </div>
        )}
      </Section>

      <Section title="Tags" count={tags.length}>
        {tags.length === 0 ? (
          <p className="text-xs text-muted-foreground">—</p>
        ) : (
          <Properties>
            {tags.map(([key, value]) => (
              <Property key={key} label={key}>
                <span className="font-mono text-xs">{value}</span>
              </Property>
            ))}
          </Properties>
        )}
      </Section>

      <Section
        title="JSON"
        actions={<CopyButton value={json} label="Copy JSON" />}
      >
        <pre className="max-h-[32rem] overflow-auto rounded-md bg-surface px-4 py-3 font-mono text-xs leading-relaxed text-accent-strong">
          {json}
        </pre>
      </Section>
    </ConsolePage>
  );
}
