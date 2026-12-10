import {
  formatResourceId,
  type JobProperties,
  type ParsedResourceId,
  PLATFORM_API_PREFIX,
  parseSiteReference,
  SCHEDULER_INTERNAL_PREFIX,
  type SchedulerExecTarget,
  type SchedulerResolveRequest,
  type SchedulerResolveResponse,
  type SchedulerSiteTarget,
  type SchedulerUrlTarget,
  type SettingValue,
} from "@repo/schemas/platform";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import type { Database } from "../../db";
import { rmResources } from "../../db/platform-schema";
import {
  deployDomains,
  deployEnvironments,
  deployments,
} from "../../db/schema";
import { ConflictError, NotFoundError, ValidationError } from "../../errors";
import type { SecretReader } from "../platform-env";
import { locateResource } from "../writes";
import { parseJobProperties, SITE_TYPE } from "./jobs";
import type { SingleUseTicketStore } from "./tickets";

/** Maps to HTTP 424: the job is fine, the thing it calls is not running. */
export class SchedulerTargetUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchedulerTargetUnavailableError";
  }
}

export interface ExecBinding {
  resourceId: string;
  containerId: string;
  deploymentId: string;
  command: string[];
  timeoutMs: number;
}

/** Picron waits this much longer than the command may run, so the verdict is ours. */
export const EXEC_HTTP_MARGIN_MS = 5_000;

export interface ResolveJobDeps {
  db: Database;
  readSecret: SecretReader;
  tickets: SingleUseTicketStore<ExecBinding>;
  /** Where picron reaches the exec route. */
  publicBaseUrl: string;
  /** Host part of a site's published port; the deploy agent binds loopback. */
  siteHost?: string;
  now?: () => Date;
}

const DEFAULT_SITE_HOST = "127.0.0.1";

async function liveJob(
  db: Database,
  id: ParsedResourceId,
): Promise<{ properties: JobProperties; groupId: string }> {
  const { row } = await locateResource(db, id);
  if (row) {
    const properties = parseJobProperties(row);
    if (!properties.enabled) {
      throw new ConflictError("The job is disabled", "JOB_DISABLED");
    }
    return { properties, groupId: row.groupId };
  }
  const { row: deleted } = await locateResource(db, id, { deleted: true });
  if (deleted) {
    throw new ConflictError("The job was deleted", "JOB_DELETED");
  }
  throw new NotFoundError(
    `No such job: ${formatResourceId(id)}`,
    "JOB_NOT_FOUND",
  );
}

async function resolveHeaders(
  headers: Readonly<Record<string, SettingValue>>,
  readSecret: SecretReader,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value.kind === "plain") {
      resolved[name] = value.value;
    } else if (value.kind === "vault") {
      try {
        resolved[name] = await readSecret(value.vault, value.secret);
      } catch {
        unreadable.push(name);
      }
    } else {
      unreadable.push(name);
    }
  }
  if (unreadable.length > 0) {
    throw new ValidationError(
      `Header values could not be resolved for: ${unreadable.join(", ")}`,
      "HEADER_UNRESOLVABLE",
    );
  }
  return resolved;
}

export interface SlotRuntime {
  deploymentId: string;
  containerId: string;
  port: number;
  /** The Host the app is served under: the target's primary domain, else the deployment's hostname. */
  host: string;
}

/**
 * The healthy deployment of one slot of a site in the job's group: the
 * newest `ready`, running one. `production` is the production slot; any other
 * name is a custom environment of the site. Anything else is
 * `target_unavailable`.
 */
export async function resolveSlotRuntime(
  db: Database,
  groupId: string,
  siteName: string,
  slot: string,
): Promise<SlotRuntime> {
  const [site] = await db
    .select({
      backingType: rmResources.backingType,
      backingId: rmResources.backingId,
    })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.groupId, groupId),
        eq(rmResources.type, SITE_TYPE),
        eq(rmResources.name, siteName),
        isNull(rmResources.parentId),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  if (site?.backingType !== "deploy_target" || !site.backingId) {
    throw new SchedulerTargetUnavailableError(
      `Site ${siteName} does not exist`,
    );
  }
  const targetId = site.backingId;

  let scope = eq(deployments.kind, "production");
  if (slot !== "production") {
    const [environment] = await db
      .select({ id: deployEnvironments.id })
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, targetId),
          eq(deployEnvironments.name, slot),
        ),
      )
      .limit(1);
    if (!environment) {
      throw new SchedulerTargetUnavailableError(
        `Site ${siteName} has no slot ${slot}`,
      );
    }
    scope = eq(deployments.environmentId, environment.id);
  }
  const [deployment] = await db
    .select()
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, targetId),
        eq(deployments.status, "ready"),
        isNotNull(deployments.containerId),
        isNull(deployments.stoppedAt),
        isNotNull(deployments.port),
        scope,
      ),
    )
    .orderBy(
      sql`${deployments.readyAt} desc nulls last`,
      desc(deployments.createdAt),
    )
    .limit(1);
  if (!deployment?.containerId || deployment.port === null) {
    throw new SchedulerTargetUnavailableError(
      `Slot ${slot} of ${siteName} has no healthy deployment`,
    );
  }
  const [primary] = await db
    .select({ hostname: deployDomains.hostname })
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, targetId),
        eq(deployDomains.isPrimary, true),
        isNull(deployDomains.retiredAt),
      ),
    )
    .limit(1);
  return {
    deploymentId: deployment.id,
    containerId: deployment.containerId,
    port: deployment.port,
    host:
      slot === "production"
        ? (primary?.hostname ?? deployment.hostname)
        : deployment.hostname,
  };
}

export function execRoutePath(id: ParsedResourceId): string {
  return `${PLATFORM_API_PREFIX}${SCHEDULER_INTERNAL_PREFIX}/jobs/${encodeURIComponent(formatResourceId(id))}/exec`;
}

function siteNameOf(target: SchedulerSiteTarget | SchedulerExecTarget): string {
  const reference = parseSiteReference(target.site);
  if (!reference) {
    throw new ValidationError(
      "The job's site reference is invalid",
      "INVALID_SITE",
    );
  }
  return reference.name;
}

/** The argv the agent runs; `shell` joins the words for `/bin/sh -c`. */
export function execArgv(target: SchedulerExecTarget): string[] {
  return target.shell
    ? ["/bin/sh", "-c", target.command.join(" ")]
    : target.command;
}

/**
 * What picron should send for one run, computed fresh every time so a vault
 * rotation or a new deployment is picked up by the next fire with nothing to
 * invalidate. Nothing resolved is stored.
 */
export async function resolveJobRun(
  deps: ResolveJobDeps,
  id: ParsedResourceId,
  _request: SchedulerResolveRequest,
): Promise<SchedulerResolveResponse> {
  const { properties, groupId } = await liveJob(deps.db, id);
  const { target, timeoutMs } = properties;

  if (target.kind === "url") {
    return urlResponse(deps, target, timeoutMs);
  }
  const runtime = await resolveSlotRuntime(
    deps.db,
    groupId,
    siteNameOf(target),
    target.slot,
  );
  if (target.kind === "site") {
    const headers = await resolveHeaders(target.headers, deps.readSecret);
    const hasHost = Object.keys(headers).some(
      (name) => name.toLowerCase() === "host",
    );
    return {
      url: `http://${deps.siteHost ?? DEFAULT_SITE_HOST}:${runtime.port}${target.path}`,
      method: target.method,
      headers: hasHost ? headers : { ...headers, Host: runtime.host },
      body: target.body,
      timeoutMs,
    };
  }
  const { ticket } = deps.tickets.mint({
    resourceId: formatResourceId(id),
    containerId: runtime.containerId,
    deploymentId: runtime.deploymentId,
    command: execArgv(target),
    timeoutMs,
  });
  return {
    url: new URL(execRoutePath(id), deps.publicBaseUrl).toString(),
    method: "POST",
    headers: { Authorization: `Bearer ${ticket}` },
    body: null,
    timeoutMs: timeoutMs + EXEC_HTTP_MARGIN_MS,
  };
}

async function urlResponse(
  deps: ResolveJobDeps,
  target: SchedulerUrlTarget,
  timeoutMs: number,
): Promise<SchedulerResolveResponse> {
  return {
    url: target.url,
    method: target.method,
    headers: await resolveHeaders(target.headers, deps.readSecret),
    body: target.body,
    timeoutMs,
  };
}
