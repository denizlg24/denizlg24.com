import {
  formatResourceId,
  type JobProperties,
  jobProperties,
  type ParsedResourceId,
  type PlatformCaller,
  parseSiteReference,
  SCHEDULER_INTERNAL_PREFIX,
  SCHEDULER_JOB_TYPE,
  type SettingValue,
  settingReferences,
} from "@repo/schemas/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  kvSecrets,
  kvVaults,
  type RmResourceRow,
  rmReferences,
  rmResourceGroups,
  rmResources,
} from "../../db/platform-schema";
import { NotFoundError } from "../../errors";
import type { Executor } from "../executor";
import { locateResource } from "../writes";
import type { PicronJobInput } from "./picron-client";

export const SITE_TYPE = "Deniz.Web/sites";

export function jobExternalId(id: ParsedResourceId): string {
  return formatResourceId(id);
}

/** Where picron asks what to send for one run of the job. */
export function jobResolverUrl(baseUrl: string, externalId: string): string {
  return new URL(
    `/platform/v1${SCHEDULER_INTERNAL_PREFIX}/jobs/${encodeURIComponent(externalId)}/resolve`,
    baseUrl,
  ).toString();
}

/**
 * What picron is given: the schedule and limits, never a target, header or
 * body. Those stay in the registry and reach picron only per run, resolved.
 */
export function picronJobInput(
  id: ParsedResourceId,
  properties: JobProperties,
  resolverUrl: string,
): PicronJobInput {
  return {
    name: `${id.group}/${id.names[0] ?? ""}`,
    expression: properties.schedule.expression,
    timezone: properties.schedule.timeZone,
    enabled: properties.enabled,
    timeout_ms: properties.timeoutMs,
    concurrency: properties.concurrency,
    retry: {
      attempts: properties.retry.attempts,
      backoff_ms: properties.retry.backoffMs,
    },
    resolver_url: resolverUrl,
  };
}

/** The target's header settings; an exec target has none. */
export function targetHeaders(
  target: JobProperties["target"],
): Record<string, SettingValue> {
  return target.kind === "exec" ? {} : target.headers;
}

export function targetSiteName(
  target: JobProperties["target"],
): { name: string; group: string | null } | null {
  return target.kind === "url" ? null : parseSiteReference(target.site);
}

export interface LiveJob {
  row: RmResourceRow;
  groupName: string;
  properties: JobProperties;
}

export async function findJobRow(
  executor: Executor,
  id: ParsedResourceId,
): Promise<RmResourceRow | null> {
  const { row } = await locateResource(executor, id);
  return row;
}

export async function requireJobRow(
  executor: Executor,
  id: ParsedResourceId,
): Promise<RmResourceRow> {
  const row = await findJobRow(executor, id);
  if (!row) {
    throw new NotFoundError(
      `No such job: ${formatResourceId(id)}`,
      "JOB_NOT_FOUND",
    );
  }
  return row;
}

export function parseJobProperties(row: RmResourceRow): JobProperties {
  return jobProperties.parse(row.properties);
}

/**
 * Replaces the job's outgoing edges: a `setting` edge to every vault secret a
 * header reads and a `connection` edge to the site it calls, so "what uses
 * this secret" and "what calls this site" include jobs.
 */
export async function rebuildJobReferences(
  executor: Executor,
  row: Pick<RmResourceRow, "id" | "groupId">,
  properties: JobProperties,
  caller: PlatformCaller,
): Promise<void> {
  const secrets = new Map<string, Set<string>>();
  for (const value of Object.values(targetHeaders(properties.target))) {
    for (const reference of settingReferences(value)) {
      if (reference.kind !== "vault") continue;
      const names = secrets.get(reference.vault) ?? new Set<string>();
      names.add(reference.secret);
      secrets.set(reference.vault, names);
    }
  }

  const edges: { to: string; kind: "setting" | "connection" }[] = [];
  if (secrets.size > 0) {
    const found = await executor
      .select({
        vault: kvVaults.name,
        secret: kvSecrets.name,
        resourceId: kvSecrets.resourceId,
      })
      .from(kvSecrets)
      .innerJoin(kvVaults, eq(kvSecrets.vaultId, kvVaults.id))
      .where(
        and(
          inArray(kvVaults.name, [...secrets.keys()]),
          isNull(kvSecrets.deletedAt),
        ),
      );
    for (const secret of found) {
      if (secrets.get(secret.vault)?.has(secret.secret)) {
        edges.push({ to: secret.resourceId, kind: "setting" });
      }
    }
  }
  const site = targetSiteName(properties.target);
  if (site) {
    const [siteRow] = await executor
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(
        and(
          eq(rmResources.groupId, row.groupId),
          eq(rmResources.type, SITE_TYPE),
          eq(rmResources.name, site.name),
          isNull(rmResources.parentId),
          isNull(rmResources.deletedAt),
        ),
      )
      .limit(1);
    if (siteRow) edges.push({ to: siteRow.id, kind: "connection" });
  }

  await executor
    .delete(rmReferences)
    .where(eq(rmReferences.fromResourceId, row.id));
  if (edges.length > 0) {
    await executor.insert(rmReferences).values(
      edges.map((edge) => ({
        fromResourceId: row.id,
        toResourceId: edge.to,
        kind: edge.kind,
        createdBy: caller,
      })),
    );
  }
}

/** Every live job in the registry, for the poller and the drift pass. */
export async function listLiveJobs(executor: Executor): Promise<LiveJob[]> {
  const rows = await executor
    .select({ row: rmResources, groupName: rmResourceGroups.name })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .where(
      and(
        eq(rmResources.type, SCHEDULER_JOB_TYPE),
        isNull(rmResources.deletedAt),
      ),
    );
  return rows.map(({ row, groupName }) => ({
    row,
    groupName,
    properties: parseJobProperties(row),
  }));
}
