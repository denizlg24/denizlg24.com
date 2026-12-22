import {
  type JobProperties,
  SCHEDULER_INTERNAL_PREFIX,
  type SchedulerDrift,
} from "@repo/schemas/platform";

import type { PicronJob } from "./picron-client";

export interface RegistryJob {
  id: string;
  properties: JobProperties;
}

/** The origin is picron's own check; the path is what names the job. */
function resolverPathMatches(url: string | null | undefined, id: string) {
  if (!url) return false;
  try {
    return (
      new URL(url).pathname ===
      `/platform/v1${SCHEDULER_INTERNAL_PREFIX}/jobs/${encodeURIComponent(id)}/resolve`
    );
  } catch {
    return false;
  }
}

function changedFields(
  id: string,
  properties: JobProperties,
  job: PicronJob,
): string[] {
  const fields: string[] = [];
  if (job.expression !== properties.schedule.expression)
    fields.push("schedule.expression");
  if (
    job.timezone !== undefined &&
    job.timezone !== properties.schedule.timeZone
  ) {
    fields.push("schedule.timeZone");
  }
  if (job.enabled !== properties.enabled) fields.push("enabled");
  if (job.timeout_ms !== undefined && job.timeout_ms !== properties.timeoutMs) {
    fields.push("timeoutMs");
  }
  if (
    job.concurrency !== undefined &&
    job.concurrency !== properties.concurrency
  ) {
    fields.push("concurrency");
  }
  if (
    job.retry?.attempts !== undefined &&
    job.retry.attempts !== properties.retry.attempts
  ) {
    fields.push("retry.attempts");
  }
  if (
    job.retry?.backoff_ms !== undefined &&
    job.retry.backoff_ms !== properties.retry.backoffMs
  ) {
    fields.push("retry.backoffMs");
  }
  if (!resolverPathMatches(job.resolver_url, id)) fields.push("resolverUrl");
  return fields;
}

/**
 * Reports, never repairs: a job picron holds that the registry does not know
 * is not adopted or deleted, and one the registry has that picron lost is not
 * recreated. Which side is right is the owner's call.
 */
export function compareSchedulerDrift(
  registry: readonly RegistryJob[],
  picron: readonly PicronJob[],
  checkedAt: Date,
): SchedulerDrift {
  const held = new Map<string, PicronJob>();
  for (const job of picron) {
    if (job.external_id) held.set(job.external_id, job);
  }
  const known = new Set(registry.map((job) => job.id));
  const missingInPicron: string[] = [];
  const changed: SchedulerDrift["changed"] = [];
  for (const job of registry) {
    const theirs = held.get(job.id);
    if (!theirs) {
      missingInPicron.push(job.id);
      continue;
    }
    const fields = changedFields(job.id, job.properties, theirs);
    if (fields.length > 0) changed.push({ id: job.id, fields });
  }
  const orphanedInPicron = [...held.keys()].filter((id) => !known.has(id));
  return {
    checkedAt: checkedAt.toISOString(),
    missingInPicron: missingInPicron.sort(),
    orphanedInPicron: orphanedInPicron.sort(),
    changed,
  };
}
