"use client";

import { parseResourceId, type Resource } from "@repo/schemas/platform";
import { Properties, Property } from "@repo/ui/properties";
import { Section } from "@repo/ui/section";
import { Stat, StatGroup } from "@repo/ui/stat";
import Link from "next/link";
import { ErrorBlock } from "@/components/console/code-block";
import { DeploymentDot } from "@/components/console/deployment-list";
import { useNow } from "@/components/console/use-now";
import { shortSha } from "@/lib/console/feeds";
import { editableFields, fieldKey } from "@/lib/console/fields";
import { shortAge } from "@/lib/console/format";
import { deploymentHref, resourceTabHref } from "@/lib/console/routes";
import { expiryState } from "@/lib/console/secret-state";
import {
  childrenKey,
  childrenQuery,
  siteDeploymentsQuery,
  siteKey,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { useResourceEdit } from "./edit-context";
import { PropertyField, PropertyValue } from "./property-field";
import { ReferenceList, useResourceReferences } from "./references";
import { SecretValueSection } from "./secret";
import { TagsEditor } from "./tags-editor";
import { isDataResource } from "./use-catalog";

/** One level of nesting flattened to `repository.owner`; deeper stays JSON. */
function propertyRows(
  properties: Record<string, unknown>,
): { path: string[]; value: unknown }[] {
  return Object.entries(properties).flatMap(([key, value]) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).map(([inner, innerValue]) => ({
          path: [key, inner],
          value: innerValue,
        }))
      : [{ path: [key], value }],
  );
}

function PropertiesSection({ resource }: { resource: Resource }) {
  const fields = new Map(
    editableFields(resource.type).map((field) => [fieldKey(field.path), field]),
  );
  const rows = propertyRows(resource.properties);
  const half = Math.ceil(rows.length / 2);
  return (
    <Section title="Properties" count={rows.length}>
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <div className="grid gap-x-12 md:grid-cols-2">
          {[rows.slice(0, half), rows.slice(half)].map((column, index) => (
            <Properties key={index}>
              {column.map((row) => {
                const key = fieldKey(row.path);
                // The GC pass hands primary to an active manual domain, so a
                // generated row asking for it back would be undone.
                const locked =
                  resource.type === "Deniz.Web/sites/domains" &&
                  resource.properties.origin === "generated" &&
                  !resource.properties.isPrimary &&
                  key === "isPrimary";
                const field = locked ? undefined : fields.get(key);
                return (
                  <Property
                    key={key}
                    label={<span className="font-mono text-xs">{key}</span>}
                    className="grid-cols-[minmax(8rem,13rem)_minmax(0,1fr)] items-start [&>dt]:min-h-8 [&>dd]:flex [&>dd]:min-h-8 [&>dd]:flex-col [&>dd]:justify-center"
                  >
                    {field ? (
                      <PropertyField field={field} />
                    ) : (
                      <PropertyValue value={row.value} />
                    )}
                  </Property>
                );
              })}
            </Properties>
          ))}
        </div>
      )}
    </Section>
  );
}

function memory(reservation: number, limit: number | null): string {
  return limit === null ? `${reservation}` : `${reservation}–${limit}`;
}

function SiteSummary({ resource }: { resource: Resource }) {
  const now = useNow();
  const feed = useQuery(
    siteDeploymentsQuery,
    siteKey(resource.group, resource.name),
    { intervalMs: 15_000 },
  );
  if (resource.type !== "Deniz.Web/sites") return null;
  const site = resource.properties;
  const deployments = feed.data ?? [];
  const production = deployments.find(
    (deployment) =>
      deployment.kind === "production" && deployment.status === "ready",
  );
  const latest = deployments[0];
  const showLatest = latest !== undefined && latest.id !== production?.id;
  return (
    <StatGroup className="sm:grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]">
      {production ? (
        <Stat
          label="Production"
          value={
            <Link
              href={deploymentHref(resource.id, production.id) ?? "#"}
              className="font-mono text-xl hover:underline"
            >
              {shortSha(production.gitSha)}
            </Link>
          }
          hint={shortAge(production.createdAt, now)}
        />
      ) : null}
      {showLatest && latest ? (
        <Stat
          label="Latest"
          value={
            <Link
              href={deploymentHref(resource.id, latest.id) ?? "#"}
              className="inline-flex items-center gap-2 font-mono text-xl hover:underline"
            >
              <DeploymentDot status={latest.status} />
              {shortSha(latest.gitSha)}
            </Link>
          }
          hint={`${latest.status} · ${shortAge(latest.createdAt, now)}`}
        />
      ) : null}
      <Stat
        label="Runtime"
        value={site.runtime ?? "—"}
        hint={site.runtimeVersion ?? site.builder}
        tone={site.runtime ? "default" : "muted"}
      />
      <Stat label="CPU" value={site.cpuLimit} hint="cores" />
      <Stat
        label="Memory"
        value={memory(site.memoryReservationMb, site.memoryLimitMb)}
        hint="MB"
      />
      <Stat
        label="Health"
        value={
          <span className="font-mono text-base break-all">
            {site.healthPath}
          </span>
        }
      />
    </StatGroup>
  );
}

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

function UsedBy({ resource }: { resource: Resource }) {
  const { usedBy, loading } = useResourceReferences(resource.id);
  return (
    <ReferenceList
      title="Used by"
      references={usedBy}
      direction="usedBy"
      loading={loading}
      prefix="b"
    />
  );
}

export function OverviewTab() {
  const { resource } = useResourceEdit();
  const parsed = parseResourceId(resource.id);
  const isSecret = resource.type === "Deniz.KeyVault/vaults/secrets";
  return (
    <div className="flex flex-col gap-10">
      {resource.type === "Deniz.Web/sites" ? (
        <SiteSummary resource={resource} />
      ) : null}
      {resource.type === "Deniz.KeyVault/vaults" ? (
        <VaultSummary resource={resource} />
      ) : null}
      {isSecret ? <SecretValueSection resource={resource} /> : null}
      {resource.provisioningError ? (
        <ErrorBlock error={resource.provisioningError} />
      ) : null}
      <PropertiesSection resource={resource} />
      <TagsEditor />
      {isSecret || isDataResource(resource) ? (
        <UsedBy resource={resource} />
      ) : null}
      {resource.managedBy && parsed ? (
        <Section title="Managed by">
          <PropertyValue value={resource.managedBy} />
        </Section>
      ) : null}
    </div>
  );
}
