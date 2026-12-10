"use client";

import { parseResourceId, type Resource } from "@repo/schemas/platform";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup } from "@repo/ui/stat";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { ErrorBlock } from "@/components/console/code-block";
import { useNow } from "@/components/console/use-now";
import {
  ConnectOverview,
  ResourceFactsRow,
} from "@/components/product/connect-overview";
import { LinkedResources } from "@/components/product/linked";
import { SiteOverview } from "@/components/product/site-overview";
import {
  JobOverview,
  SchedulerOverview,
} from "@/components/scheduler/job-overview";
import { shortAge } from "@/lib/console/format";
import { resourceHref, resourceTabHref } from "@/lib/console/routes";
import { expiryState } from "@/lib/console/secret-state";
import { childrenKey, childrenQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { useResourceEdit } from "./edit-context";
import { PropertyValue } from "./property-field";
import { useResourceReferences } from "./references";
import { SecretValueSection } from "./secret";
import { isDataResource } from "./use-catalog";

function VaultSummary({ resource }: { resource: Resource }) {
  const now = useNow();
  const secrets = useQuery(
    childrenQuery,
    childrenKey(resource.group, "Deniz.KeyVault/vaults/secrets"),
  );
  if (resource.type !== "Deniz.KeyVault/vaults") return null;
  const mine = (secrets.data ?? []).filter((secret) =>
    secret.id.startsWith(`${resource.id}/`),
  );
  const states = mine.map((secret) =>
    secret.type === "Deniz.KeyVault/vaults/secrets" && secret.properties.enabled
      ? expiryState(secret.properties.expiresAt, now)
      : "never",
  );
  const expiring = states.filter((state) => state === "expiring").length;
  const expired = states.filter((state) => state === "expired").length;
  const secretsHref = resourceTabHref(resource.id, "secrets") ?? "#";
  return (
    <StatGroup className="sm:grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]">
      <Stat
        label="Secrets"
        value={
          secrets.loading ? (
            "—"
          ) : (
            <Link href={secretsHref} className="hover:underline">
              {mine.length}
            </Link>
          )
        }
      />
      <Stat
        label="Expiring ≤14d"
        value={
          expiring > 0 ? (
            <Link
              href={`${secretsHref}?expiry=expiring`}
              className="hover:underline"
            >
              {expiring}
            </Link>
          ) : (
            0
          )
        }
        tone={expiring > 0 ? "warning" : "muted"}
      />
      <Stat
        label="Expired"
        value={
          expired > 0 ? (
            <Link
              href={`${secretsHref}?expiry=expired`}
              className="hover:underline"
            >
              {expired}
            </Link>
          ) : (
            0
          )
        }
        tone={expired > 0 ? "critical" : "muted"}
      />
      <Stat
        label="Purge protection"
        value={resource.properties.purgeProtection ? "on" : "off"}
        tone={resource.properties.purgeProtection ? "default" : "muted"}
      />
      <Stat
        label="Retention"
        value={resource.properties.softDeleteRetentionDays}
        hint="days"
      />
    </StatGroup>
  );
}

const SECRETS_SHOWN = 6;

const EXPIRY_TONE = {
  never: "text-muted-foreground",
  later: "text-foreground",
  expiring: "text-status-warning",
  expired: "text-status-critical",
} as const;

/** The vault's secrets, soonest expiry first, so what needs rotating leads. */
function VaultSecrets({ resource }: { resource: Resource }) {
  const now = useNow();
  const secrets = useQuery(
    childrenQuery,
    childrenKey(resource.group, "Deniz.KeyVault/vaults/secrets"),
  );
  const mine = (secrets.data ?? []).flatMap((secret) =>
    secret.type === "Deniz.KeyVault/vaults/secrets" &&
    secret.id.startsWith(`${resource.id}/`)
      ? [secret]
      : [],
  );
  const sorted = [...mine].sort((a, b) => {
    const x = a.properties.expiresAt
      ? Date.parse(a.properties.expiresAt)
      : Infinity;
    const y = b.properties.expiresAt
      ? Date.parse(b.properties.expiresAt)
      : Infinity;
    return x - y || a.name.localeCompare(b.name);
  });
  const all = resourceTabHref(resource.id, "secrets");
  return (
    <Section
      title="Secrets"
      count={secrets.loading ? undefined : mine.length}
      actions={
        all && mine.length > SECRETS_SHOWN ? (
          <Link
            href={all}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            All
          </Link>
        ) : null
      }
    >
      {secrets.loading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-8" />
          ))}
        </div>
      ) : sorted.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {sorted.slice(0, SECRETS_SHOWN).map((secret) => {
            const state = secret.properties.enabled
              ? expiryState(secret.properties.expiresAt, now)
              : "never";
            return (
              <li
                key={secret.id}
                className="relative -mx-2 grid min-h-9 grid-cols-[minmax(0,1fr)_4rem_5rem] items-center gap-x-4 px-2 text-[13px] transition-colors hover:bg-surface/60"
              >
                <Link
                  href={resourceHref(secret.id) ?? "#"}
                  className="min-w-0 truncate font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                >
                  {secret.name}
                </Link>
                <span className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                  {secret.properties.currentVersion
                    ? `v${secret.properties.currentVersion}`
                    : "—"}
                </span>
                <span
                  className={cn(
                    "text-right text-xs tabular-nums",
                    secret.properties.enabled
                      ? EXPIRY_TONE[state]
                      : "text-status-warning",
                  )}
                >
                  {!secret.properties.enabled
                    ? "disabled"
                    : secret.properties.expiresAt
                      ? shortAge(secret.properties.expiresAt, now)
                      : "—"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function ManagedBy({ resource }: { resource: Resource }) {
  if (!resource.managedBy || !parseResourceId(resource.id)) return null;
  return (
    <Section title="Managed by">
      <PropertyValue value={resource.managedBy} />
    </Section>
  );
}

const CONNECTABLE: readonly Resource["type"][] = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
];

function GenericOverview({ resource }: { resource: Resource }) {
  const { uses, usedBy, loading } = useResourceReferences(resource.id);
  return (
    <div className="flex flex-col gap-12">
      {resource.type === "Deniz.KeyVault/vaults" ? (
        <>
          <VaultSummary resource={resource} />
          <VaultSecrets resource={resource} />
        </>
      ) : resource.type === "Deniz.Scheduler/schedulers" ? (
        <SchedulerOverview resource={resource} />
      ) : (
        <ResourceFactsRow resource={resource} />
      )}
      {resource.type === "Deniz.KeyVault/vaults/secrets" ? (
        <SecretValueSection resource={resource} />
      ) : null}
      {usedBy.length > 0 || isDataResource(resource) ? (
        <LinkedResources
          title="Used by"
          references={usedBy}
          direction="usedBy"
          loading={loading}
          selfId={resource.id}
        />
      ) : null}
      {uses.length > 0 ? (
        <LinkedResources
          title="Uses"
          references={uses}
          direction="uses"
          loading={loading}
          selfId={resource.id}
        />
      ) : null}
      <ManagedBy resource={resource} />
    </div>
  );
}

/**
 * The product face of every resource: a site's live production, a data
 * resource's connection, the facts that matter for the rest. The raw
 * property grid lives in Settings → Advanced.
 */
export function OverviewTab() {
  const { resource } = useResourceEdit();
  return (
    <div className="flex flex-col gap-10">
      {resource.provisioningError ? (
        <ErrorBlock error={resource.provisioningError} />
      ) : null}
      {resource.type === "Deniz.Web/sites" ? (
        <SiteOverview site={resource} />
      ) : resource.type === "Deniz.Scheduler/jobs" ? (
        <JobOverview job={resource} />
      ) : CONNECTABLE.includes(resource.type) ? (
        <ConnectOverview resource={resource} />
      ) : (
        <GenericOverview resource={resource} />
      )}
    </div>
  );
}
