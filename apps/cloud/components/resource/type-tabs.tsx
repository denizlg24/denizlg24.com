"use client";

import {
  RESOURCE_REFERENCE_PROPERTIES,
  type Resource,
  type ResourceReferenceProperty,
} from "@repo/schemas/platform";
import { CopyButton } from "@repo/ui/copy-button";
import { Section } from "@repo/ui/section";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import {
  ActivityList,
  ActivitySkeleton,
  useActivityFilters,
} from "@/components/console/activity-list";
import { FilterBar } from "@/components/console/filter-bar";
import { KindIcon } from "@/components/console/glyphs";
import { shortAge } from "@/lib/console/format";
import { resourceHref } from "@/lib/console/routes";
import { expiryState } from "@/lib/console/secret-state";
import {
  ALL,
  resourceActivityQuery,
  secretsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ChildList } from "./child-list";

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-xs">{children}</span>;
}

function Dash() {
  return <span className="text-muted-foreground">—</span>;
}

export function DomainsTab({ resource }: { resource: Resource }) {
  return (
    <ChildList
      parentId={resource.id}
      group={resource.group}
      type="Deniz.Web/sites/domains"
      placeholder="Search domains"
      facets={[
        {
          key: "status",
          label: "Status",
          value: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.status
              : "",
        },
        {
          key: "mode",
          label: "Mode",
          value: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.mode
              : "",
        },
      ]}
      search={(domain) =>
        domain.type === "Deniz.Web/sites/domains"
          ? [domain.properties.redirectTo, domain.properties.origin]
          : []
      }
      columns={[
        {
          key: "mode",
          label: "Mode",
          width: "9rem",
          render: (domain) =>
            domain.type === "Deniz.Web/sites/domains" ? (
              <Mono>{domain.properties.mode}</Mono>
            ) : null,
          sortValue: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.mode
              : null,
        },
        {
          key: "origin",
          label: "Origin",
          width: "6rem",
          render: (domain) =>
            domain.type === "Deniz.Web/sites/domains" ? (
              <Mono>{domain.properties.origin}</Mono>
            ) : null,
          sortValue: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.origin
              : null,
        },
        {
          key: "status",
          label: "Status",
          width: "6rem",
          render: (domain) =>
            domain.type === "Deniz.Web/sites/domains" ? (
              <span
                className={cn(
                  "text-xs",
                  domain.properties.status === "active"
                    ? "text-status-good"
                    : "text-muted-foreground",
                )}
              >
                {domain.properties.status}
                {domain.properties.isPrimary ? (
                  <span className="text-muted-foreground"> · primary</span>
                ) : null}
              </span>
            ) : null,
          sortValue: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.status
              : null,
        },
        {
          key: "redirect",
          label: "Redirect",
          width: "minmax(0, 1fr)",
          render: (domain) =>
            domain.type === "Deniz.Web/sites/domains" &&
            domain.properties.redirectTo ? (
              <Mono>→ {domain.properties.redirectTo}</Mono>
            ) : (
              <Dash />
            ),
          sortValue: (domain) =>
            domain.type === "Deniz.Web/sites/domains"
              ? domain.properties.redirectTo
              : null,
        },
      ]}
    />
  );
}

export function SlotsTab({ resource }: { resource: Resource }) {
  return (
    <ChildList
      parentId={resource.id}
      group={resource.group}
      type="Deniz.Web/sites/slots"
      placeholder="Search slots"
      facets={[
        {
          key: "kind",
          label: "Kind",
          value: (slot) =>
            slot.type === "Deniz.Web/sites/slots" ? slot.properties.kind : "",
        },
      ]}
      columns={[
        {
          key: "kind",
          label: "Kind",
          width: "8rem",
          render: (slot) =>
            slot.type === "Deniz.Web/sites/slots" ? (
              <Mono>{slot.properties.kind}</Mono>
            ) : null,
          sortValue: (slot) =>
            slot.type === "Deniz.Web/sites/slots" ? slot.properties.kind : null,
        },
        {
          key: "ref",
          label: "Git ref",
          width: "minmax(0, 1fr)",
          render: (slot) =>
            slot.type === "Deniz.Web/sites/slots" && slot.properties.gitRef ? (
              <Mono>{slot.properties.gitRef}</Mono>
            ) : (
              <Dash />
            ),
          sortValue: (slot) =>
            slot.type === "Deniz.Web/sites/slots"
              ? slot.properties.gitRef
              : null,
        },
      ]}
    />
  );
}

export function KeysTab({ resource }: { resource: Resource }) {
  return (
    <ChildList
      parentId={resource.id}
      group={resource.group}
      type="Deniz.KeyVault/vaults/keys"
      placeholder="Search keys"
      columns={[
        {
          key: "algorithm",
          label: "Algorithm",
          width: "8rem",
          render: (key) =>
            key.type === "Deniz.KeyVault/vaults/keys" ? (
              <Mono>{key.properties.algorithm}</Mono>
            ) : null,
          sortValue: (key) =>
            key.type === "Deniz.KeyVault/vaults/keys"
              ? key.properties.algorithm
              : null,
        },
        {
          key: "enabled",
          label: "State",
          width: "6rem",
          render: (key) =>
            key.type === "Deniz.KeyVault/vaults/keys" ? (
              <span className="text-xs text-muted-foreground">
                {key.properties.enabled ? "enabled" : "disabled"}
              </span>
            ) : null,
          sortValue: (key) =>
            key.type === "Deniz.KeyVault/vaults/keys"
              ? String(key.properties.enabled)
              : null,
        },
      ]}
    />
  );
}

const EXPIRY_TONE = {
  never: "text-muted-foreground",
  later: "text-foreground",
  expiring: "text-status-warning",
  expired: "text-status-critical",
} as const;

export function SecretsTab({ resource }: { resource: Resource }) {
  const now = Date.now();
  const secretProps = (secret: Resource) =>
    secret.type === "Deniz.KeyVault/vaults/secrets" ? secret.properties : null;
  return (
    <ChildList
      parentId={resource.id}
      group={resource.group}
      type="Deniz.KeyVault/vaults/secrets"
      placeholder="Search secrets"
      facets={[
        {
          key: "state",
          label: "State",
          value: (secret) =>
            secretProps(secret)?.enabled ? "enabled" : "disabled",
        },
        {
          key: "expiry",
          label: "Expiry",
          value: (secret) =>
            expiryState(secretProps(secret)?.expiresAt ?? null, now),
        },
        {
          key: "managed",
          label: "Managed",
          value: (secret) => (secret.managedBy ? "managed" : "unmanaged"),
        },
      ]}
      search={(secret) => [
        secretProps(secret)?.contentType ?? null,
        secret.managedBy?.split("/").at(-1) ?? null,
      ]}
      columns={[
        {
          key: "state",
          label: "State",
          width: "5.5rem",
          render: (secret) => (
            <span
              className={cn(
                "text-xs",
                secretProps(secret)?.enabled
                  ? "text-muted-foreground"
                  : "text-status-warning",
              )}
            >
              {secretProps(secret)?.enabled ? "enabled" : "disabled"}
            </span>
          ),
          sortValue: (secret) =>
            secretProps(secret)?.enabled ? "enabled" : "disabled",
        },
        {
          key: "expires",
          label: "Expires",
          width: "6.5rem",
          align: "end",
          render: (secret, at) => {
            const expiresAt = secretProps(secret)?.expiresAt ?? null;
            if (expiresAt === null) return <Dash />;
            return (
              <time
                dateTime={expiresAt}
                title={new Date(expiresAt).toLocaleString()}
                className={cn(
                  "text-xs tabular-nums",
                  EXPIRY_TONE[expiryState(expiresAt, at)],
                )}
              >
                {shortAge(expiresAt, at)}
              </time>
            );
          },
          sortValue: (secret) => {
            const expiresAt = secretProps(secret)?.expiresAt ?? null;
            return expiresAt === null ? null : Date.parse(expiresAt);
          },
        },
        {
          key: "version",
          label: "Version",
          width: "4rem",
          align: "end",
          render: (secret) => (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {secretProps(secret)?.currentVersion
                ? `v${secretProps(secret)?.currentVersion}`
                : "—"}
            </span>
          ),
          sortValue: (secret) => secretProps(secret)?.currentVersion ?? null,
        },
        {
          key: "managedBy",
          label: "Managed by",
          width: "minmax(0, 1fr)",
          render: (secret) => {
            const href = secret.managedBy
              ? resourceHref(secret.managedBy)
              : null;
            return href && secret.managedBy ? (
              <Link
                href={href}
                className="relative z-10 font-mono text-xs hover:underline"
              >
                {secret.managedBy.split("/").at(-1)}
              </Link>
            ) : (
              <Dash />
            );
          },
          sortValue: (secret) => secret.managedBy,
        },
      ]}
    />
  );
}

const DATA_PROPERTIES: Record<string, readonly ResourceReferenceProperty[]> = {
  "Deniz.Data/postgresDatabases": [
    "connectionString",
    "host",
    "port",
    "database",
    "username",
    "password",
  ],
  "Deniz.Data/mongoDatabases": [
    "connectionString",
    "host",
    "port",
    "database",
    "username",
    "password",
  ],
  "Deniz.Data/redisCaches": [
    "connectionString",
    "host",
    "port",
    "username",
    "password",
    "keyPrefix",
  ],
};

/** What the registry itself knows of a property; the rest resolves at deploy. */
function knownValue(
  resource: Resource,
  property: ResourceReferenceProperty,
): string | null {
  if (
    resource.type === "Deniz.Data/postgresDatabases" ||
    resource.type === "Deniz.Data/mongoDatabases"
  ) {
    if (property === "database") return resource.properties.database;
    if (property === "username") return resource.properties.username;
  }
  if (resource.type === "Deniz.Data/redisCaches") {
    if (property === "keyPrefix") return resource.properties.keyPrefix;
    if (property === "username") return resource.properties.username;
  }
  return null;
}

export function ConnectionTab({ resource }: { resource: Resource }) {
  const secrets = useQuery(secretsQuery, ALL);
  const properties =
    DATA_PROPERTIES[resource.type] ?? RESOURCE_REFERENCE_PROPERTIES;
  const password = (secrets.data ?? []).find(
    (secret) => secret.managedBy === resource.id,
  );
  const passwordHref = password ? resourceHref(password.id) : null;
  const snippet = `@resource(${resource.name}).connectionString`;
  const server =
    "server" in resource.properties ? String(resource.properties.server) : "—";
  const placement =
    "placement" in resource.properties
      ? String(resource.properties.placement)
      : "—";

  return (
    <div className="flex flex-col gap-10">
      <Section title="Reference">
        <div className="flex min-w-0 items-center gap-2 rounded-md bg-surface py-1 pr-1 pl-3">
          <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent-strong">
            {snippet}
          </code>
          <CopyButton value={snippet} label="Copy reference" />
        </div>
        <p className="font-mono text-xs text-muted-foreground">
          {server} · {placement}
        </p>
      </Section>
      <Section title="Properties" count={properties.length}>
        <ul className="flex flex-col">
          {properties.map((property) => {
            const reference = `@resource(${resource.name}).${property}`;
            const value = knownValue(resource, property);
            return (
              <li
                key={property}
                className="grid min-h-9 grid-cols-[minmax(0,1fr)_1.75rem] items-center gap-x-4 border-b border-border/60 py-1 text-[13px] md:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1.3fr)_1.75rem]"
              >
                <span className="font-mono text-xs text-muted-foreground">
                  {property}
                </span>
                <span className="hidden min-w-0 truncate md:block">
                  {property === "password" ? (
                    passwordHref && password ? (
                      <Link
                        href={passwordHref}
                        className="inline-flex items-center gap-1.5 font-mono text-xs text-accent-strong hover:underline"
                      >
                        <KindIcon
                          kind="vault"
                          className="size-3 text-muted-foreground"
                        />
                        {password.id.split("/").slice(-3, -2)[0]}/
                        {password.name}
                      </Link>
                    ) : (
                      <Dash />
                    )
                  ) : value ? (
                    <Mono>{value}</Mono>
                  ) : (
                    <Dash />
                  )}
                </span>
                <code className="col-start-1 row-start-2 min-w-0 truncate font-mono text-xs text-foreground md:col-start-auto md:row-start-auto">
                  {reference}
                </code>
                <CopyButton
                  value={reference}
                  label={`Copy ${property} reference`}
                  className="col-start-2 row-span-2 row-start-1 md:col-start-auto md:row-span-1 md:row-start-auto"
                />
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}

export function ActivityTab({ id }: { id: string }) {
  const activity = useQuery(resourceActivityQuery, id, { intervalMs: 30_000 });
  const entries = activity.data ?? [];
  const { query, setQuery, facets, filtered } = useActivityFilters(
    entries,
    "",
    false,
  );
  return (
    <div className="flex flex-col gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={setQuery}
        placeholder="Search activity"
        facets={facets}
        shown={filtered.length}
        total={entries.length}
      />
      {activity.data ? (
        filtered.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {entries.length === 0 ? "—" : "No matches"}
          </p>
        ) : (
          <ActivityList entries={filtered} showGroup={false} />
        )
      ) : activity.error ? (
        <p role="alert" className="text-sm text-status-critical">
          {activity.error}
        </p>
      ) : (
        <ActivitySkeleton rows={8} />
      )}
    </div>
  );
}

/** No role-assignment endpoint exists yet, so there is nothing to list. */
export function AccessTab() {
  return (
    <Section title="Role assignments">
      <p className="text-xs text-muted-foreground">—</p>
    </Section>
  );
}
