import {
  assertDeployHostname,
  type CustomHostnameSslMethod,
  type DeployDomainMode,
  type DeployDomainOrigin,
  type DeploymentKind,
} from "@repo/schemas/cloud";
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";

import type { Database } from "../db";
import {
  type DeployDomainRow,
  deployDomains,
  deployEnvironments,
  deployments,
} from "../db/schema";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type { Executor } from "../platform/executor";
import {
  type CloudflareDnsClient,
  domainRecordComment,
  HostnameConflictError,
} from "./cloudflare-dns";
import type { CloudflareCustomHostnameClient } from "./custom-hostnames";

export const DEFAULT_DOMAIN_GRACE_MS = 24 * 60 * 60 * 1_000;
/** Long enough for a DNS change to propagate, short enough to stop polling. */
export const DOMAIN_VERIFICATION_TIMEOUT_MS = 24 * 60 * 60 * 1_000;

export interface DomainClients {
  dns: CloudflareDnsClient | null;
  customHostnames: CloudflareCustomHostnameClient | null;
}

export interface DomainContext extends DomainClients {
  db: Database;
  zoneName: string;
  /**
   * Called after every change to a target's domain rows so a mirror of them
   * (the console registry) never keeps the previous truth. A failure here never
   * fails the change that triggered it.
   */
  onChanged?: (targetId: string) => Promise<void>;
}

async function notifyDomainsChanged(
  context: DomainContext,
  targetId: string,
): Promise<void> {
  if (!context.onChanged) return;
  try {
    await context.onChanged(targetId);
  } catch (error) {
    console.error("[deploy] domain registry sync failed", error);
  }
}

/**
 * The apex counts. It is not a subdomain of the zone, but it is unambiguously
 * *in* it, and three behaviours hang off this answer: which mode a domain
 * defaults to, whether the managed-record conflict check runs, and whether
 * deletion reaps the record. Reading the apex as foreign would send the most
 * important name in the zone down the Cloudflare-for-SaaS path — the mechanism
 * for names in other people's zones — and skip the one check that stops a
 * deployment overwriting the live site.
 */
export function isZoneHostname(hostname: string, zoneName: string): boolean {
  const value = hostname.toLowerCase();
  const zone = zoneName.toLowerCase();
  return value === zone || value.endsWith(`.${zone}`);
}

/**
 * A name in the zone we own needs no validation state machine — ownership is a
 * formality with a polling loop attached. Everything else does, and that is the
 * only case worth spending a Cloudflare for SaaS hostname on.
 */
export function defaultDomainMode(
  hostname: string,
  zoneName: string,
): DeployDomainMode {
  return isZoneHostname(hostname, zoneName) ? "zone_record" : "custom_hostname";
}

/**
 * Runs before anything is written, in the order that gives the most useful
 * error. Check 5 is the one people leave out and the one that matters: it is
 * what stops a deployment being pointed at `cloud.denizlg24.com` and taking the
 * admin panel down.
 */
export async function assertDomainAvailable(
  context: DomainContext,
  hostname: string,
  options: { excludeDomainId?: string } = {},
): Promise<string> {
  // The operator typed this name, so the apex is allowed here and nowhere
  // else. Check 5 below is what keeps that safe.
  const normalised = assertDeployHostname(hostname, context.zoneName, {
    allowApex: true,
    // Stable domains are an explicit superuser action and still pass the
    // database collision plus live Cloudflare-record checks below. Generated
    // target and preview hostnames never opt in, so a project slug cannot take
    // an infrastructure name accidentally. This is also what permits the
    // Forge dashboard to migrate onto forge.denizlg24.com.
    allowReserved: true,
  });

  const existing = await context.db.query.deployDomains.findFirst({
    where: eq(deployDomains.hostname, normalised),
  });
  if (existing && existing.id !== options.excludeDomainId) {
    throw new ConflictError(
      `${normalised} is already attached to a deploy target`,
      "DOMAIN_TAKEN",
    );
  }

  const [collision] = await context.db
    .select({ id: deployments.id })
    .from(deployments)
    .where(eq(deployments.hostname, normalised))
    .limit(1);
  if (collision) {
    throw new ConflictError(
      `${normalised} is currently a deployment hostname`,
      "DOMAIN_TAKEN",
    );
  }

  // Environment hostnames live outside `deploy_domains`, so nothing above sees
  // them. Attaching one as a custom domain would route the same name at two
  // slots and let a typed domain take a running environment off the air.
  const [environmentCollision] = await context.db
    .select({ id: deployEnvironments.id })
    .from(deployEnvironments)
    .where(eq(deployEnvironments.hostname, normalised))
    .limit(1);
  if (environmentCollision) {
    throw new ConflictError(
      `${normalised} is an environment hostname`,
      "DOMAIN_TAKEN",
    );
  }

  if (isZoneHostname(normalised, context.zoneName) && context.dns) {
    const conflict = await context.dns.findConflictingRecord(normalised);
    if (conflict) throw new HostnameConflictError(conflict);
  }

  return normalised;
}

async function clearPrimary(
  db: Executor,
  targetId: string,
  exceptId: string,
): Promise<void> {
  await db
    .update(deployDomains)
    .set({ isPrimary: false })
    .where(
      and(
        eq(deployDomains.targetId, targetId),
        ne(deployDomains.id, exceptId),
        eq(deployDomains.isPrimary, true),
      ),
    );
}

/**
 * Insert first, then call Cloudflare. If Cloudflare succeeds and the insert
 * then loses a race, the record is an orphan nothing knows about; the other
 * way round leaves a `pending` row the GC pass reconciles.
 */
export async function createDeployDomain(
  context: DomainContext,
  input: {
    targetId: string;
    hostname: string;
    mode?: DeployDomainMode;
    sslValidationMethod?: CustomHostnameSslMethod;
    origin?: DeployDomainOrigin;
    isPrimary?: boolean;
    redirectTo?: string | null;
  },
): Promise<DeployDomainRow> {
  const hostname = await assertDomainAvailable(context, input.hostname);
  const mode = input.mode ?? defaultDomainMode(hostname, context.zoneName);

  if (mode === "zone_record" && !isZoneHostname(hostname, context.zoneName)) {
    // A plain record in a zone this control plane does not hold cannot be
    // created from here, and pretending otherwise produces a row that never
    // goes active with nothing saying why.
    throw new ValidationError(
      `${hostname} is outside ${context.zoneName}; add it as a custom hostname`,
      "DOMAIN_MODE_UNSUPPORTED",
    );
  }

  // With no primary to displace there is nothing to clear, and the row can hold
  // the role from the start even while it is still waiting to go active.
  const takesPrimaryNow =
    input.isPrimary === true &&
    (await context.db.query.deployDomains.findFirst({
      columns: { id: true },
      where: and(
        eq(deployDomains.targetId, input.targetId),
        eq(deployDomains.isPrimary, true),
      ),
    })) === undefined;

  const [row] = await context.db
    .insert(deployDomains)
    .values({
      targetId: input.targetId,
      hostname,
      mode,
      sslValidationMethod:
        mode === "custom_hostname"
          ? (input.sslValidationMethod ?? "http")
          : null,
      // Manual unless the caller says otherwise: only target creation generates
      // a domain, and everything else reaching here was typed by the owner.
      origin: input.origin ?? "manual",
      // The partial unique index is not deferrable, so displacing an existing
      // primary happens in a promotion, once the row can actually serve.
      isPrimary: takesPrimaryNow,
      promoteOnActive: input.isPrimary === true && !takesPrimaryNow,
      redirectTo: input.redirectTo ?? null,
      status: "pending",
    })
    .returning();
  if (!row) throw new Error("Deploy domain insert returned no row");

  const provisioned = await provisionDeployDomain(context, row);
  const promoted = await promoteRequestedPrimary(context.db, provisioned);
  const result = await supersedeGeneratedDomains(context.db, promoted);
  await notifyDomainsChanged(context, result.targetId);
  return result;
}

/**
 * A domain added "as primary" cannot take the role while it is still waiting on
 * validation, so the request is stored on the row and honoured here once it is
 * active. Clearing the old primary and setting the new one share a transaction
 * so the target is never without one, and never has two.
 */
export async function promoteRequestedPrimary(
  db: Database,
  row: DeployDomainRow,
): Promise<DeployDomainRow> {
  if (!row.promoteOnActive || row.status !== "active" || row.retiredAt !== null)
    return row;
  return db.transaction(async (transaction) => {
    await clearPrimary(transaction, row.targetId, row.id);
    const [promoted] = await transaction
      .update(deployDomains)
      .set({ isPrimary: true, promoteOnActive: false, redirectTo: null })
      .where(eq(deployDomains.id, row.id))
      .returning();
    return promoted ?? row;
  });
}

/**
 * Retires the auto-created `<slug>.<zone>` once another domain in our own zone
 * is serving. External domains keep it as their stable CNAME target.
 *
 * The generated name gives a new service its first URL. It is disposable after
 * a manual `zone_record` replaces it, but an external domain needs a hostname in
 * our zone as its CNAME target. In that case it remains active even after the
 * external name becomes primary.
 *
 * The generated row is created `isPrimary`, so primary has to move before it can
 * be retired — a target with no primary has no URL to show. The new domain takes
 * it, which is also the answer anyone would want: the domain you added is the one
 * worth displaying.
 *
 * A no-op unless `arrival` is a manual domain that is actually active. A
 * `custom_hostname` sits in `verifying` until Cloudflare sees the owner's DNS, and
 * retiring the only working name on the strength of one that does not resolve yet
 * would take the service off the air.
 */
export async function supersedeGeneratedDomains(
  db: Database,
  arrival: DeployDomainRow,
): Promise<DeployDomainRow> {
  if (arrival.origin !== "manual" || arrival.status !== "active")
    return arrival;

  // One transaction, because the read decides the write. Two domains for one
  // target can go active in the same verification pass; run concurrently, each
  // call would see the same generated row still holding primary, each would
  // promote its own arrival, and the target would end with two primary rows —
  // which `primaryHostname` resolves with `findFirst`, so it would then return an
  // arbitrary one of them.
  return db.transaction(async (transaction) => {
    const generated = await transaction
      .select({ id: deployDomains.id, isPrimary: deployDomains.isPrimary })
      .from(deployDomains)
      .where(
        and(
          eq(deployDomains.targetId, arrival.targetId),
          eq(deployDomains.origin, "generated"),
          isNull(deployDomains.retiredAt),
        ),
      );
    if (generated.length === 0) return arrival;

    let updated = arrival;
    if (generated.some((row) => row.isPrimary) && !arrival.isPrimary) {
      // Clears every other primary on the target, not just the generated ones, so
      // the single-primary invariant the partial unique index enforces cannot be
      // violated by a row this function never looked at.
      await transaction
        .update(deployDomains)
        .set({ isPrimary: false })
        .where(
          and(
            eq(deployDomains.targetId, arrival.targetId),
            ne(deployDomains.id, arrival.id),
            eq(deployDomains.isPrimary, true),
          ),
        );
      const [promoted] = await transaction
        .update(deployDomains)
        .set({ isPrimary: true })
        .where(eq(deployDomains.id, arrival.id))
        .returning();
      if (promoted) updated = promoted;
    }

    // The provider serving an external domain cannot point directly at our
    // tunnel. This generated record is the stable DNS anchor we instructed the
    // owner to CNAME to, so it must remain even though it is no longer primary.
    if (arrival.mode === "custom_hostname") return updated;

    await transaction
      .update(deployDomains)
      .set({ retiredAt: new Date(), isPrimary: false })
      .where(
        inArray(
          deployDomains.id,
          generated.map((row) => row.id),
        ),
      );
    return updated;
  });
}

/**
 * Idempotent: a row that already carries its record or custom hostname is
 * returned untouched. The GC pass and the verification task both land here for
 * rows that never got past `pending`.
 */
export async function provisionDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
): Promise<DeployDomainRow> {
  if (row.mode === "zone_record") {
    if (row.dnsRecordId) return row;
    if (!context.dns) return row;
    const record = await context.dns.createManagedRecord(
      row.hostname,
      domainRecordComment(row.id),
    );
    const [updated] = await context.db
      .update(deployDomains)
      .set({
        dnsRecordId: record.id,
        // A proxied record in a zone we own is live in seconds and needs no
        // ownership proof, so there is no verifying state to sit in.
        status: "active",
        lastCheckedAt: new Date(),
      })
      .where(eq(deployDomains.id, row.id))
      .returning();
    return updated ?? row;
  }

  if (row.customHostnameId || !context.customHostnames) return row;
  const created = await context.customHostnames.create(
    row.hostname,
    row.sslValidationMethod ?? "http",
  );
  const [updated] = await context.db
    .update(deployDomains)
    .set({
      customHostnameId: created.id,
      status: created.status === "active" ? "active" : "verifying",
      verification: created.verification,
      lastCheckedAt: new Date(),
    })
    .where(eq(deployDomains.id, row.id))
    .returning();
  return updated ?? row;
}

/**
 * One poll. `failed` here means Cloudflare reported it terminal, not that the
 * owner has not added the records yet — that stays `verifying` until the GC
 * pass gives up on it a day later.
 */
export async function refreshDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
): Promise<DeployDomainRow> {
  // A zone record needs no polling, and a custom hostname with no id was never
  // created — both cases are "provision it", not "check on it".
  if (row.mode === "zone_record" || !row.customHostnameId) {
    const result = await supersedeGeneratedDomains(
      context.db,
      await promoteRequestedPrimary(
        context.db,
        await provisionDeployDomain(context, row),
      ),
    );
    await notifyDomainsChanged(context, result.targetId);
    return result;
  }
  if (!context.customHostnames) return row;

  const current = await context.customHostnames.get(row.customHostnameId);
  if (!current) {
    const [updated] = await context.db
      .update(deployDomains)
      .set({
        status: "failed",
        customHostnameId: null,
        verification: {
          ownership: [],
          ssl: [],
          error: "The custom hostname no longer exists on Cloudflare",
        },
        lastCheckedAt: new Date(),
      })
      .where(eq(deployDomains.id, row.id))
      .returning();
    await notifyDomainsChanged(context, row.targetId);
    return updated ?? row;
  }

  const [updated] = await context.db
    .update(deployDomains)
    .set({
      status: current.status,
      verification: current.verification,
      lastCheckedAt: new Date(),
    })
    .where(eq(deployDomains.id, row.id))
    .returning();
  // This is where a custom hostname finally goes active — usually minutes or
  // hours after it was added — so it is the second place the generated name can
  // be handed back.
  const result = updated
    ? await supersedeGeneratedDomains(
        context.db,
        await promoteRequestedPrimary(context.db, updated),
      )
    : row;
  await notifyDomainsChanged(context, row.targetId);
  return result;
}

export interface DomainReleaseResult {
  recordDeleted: boolean;
  customHostnameDeleted: boolean;
}

/**
 * Never blocks on Cloudflare. A leaked record is a 404 from Caddy rather than
 * an exposure, and the GC pass reconciles it — so a delete that cannot reach
 * the API still removes the row.
 */
export async function releaseDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
): Promise<DomainReleaseResult> {
  const result: DomainReleaseResult = {
    recordDeleted: false,
    customHostnameDeleted: false,
  };
  if (row.dnsRecordId && context.dns) {
    result.recordDeleted = await context.dns
      .deleteRecord(row.dnsRecordId)
      .catch(() => false);
  }
  if (row.customHostnameId && context.customHostnames) {
    result.customHostnameDeleted = await context.customHostnames
      .delete(row.customHostnameId)
      .catch(() => false);
  }
  return result;
}

export async function deleteDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
): Promise<void> {
  await releaseDeployDomain(context, row);
  await context.db.transaction(async (tx) => {
    // A deleted redirect destination must make its aliases serve, never leave
    // them pointing at a hostname the target no longer owns.
    await tx
      .update(deployDomains)
      .set({ redirectTo: null })
      .where(
        and(
          eq(deployDomains.targetId, row.targetId),
          eq(deployDomains.redirectTo, row.hostname),
        ),
      );
    await tx.delete(deployDomains).where(eq(deployDomains.id, row.id));
  });
  await notifyDomainsChanged(context, row.targetId);
}

/**
 * Add, swap, then remove — never in place. Between the new row going live and
 * the old one being reaped both names answer, so a rename never drops a
 * request and links that already exist keep working for the grace period.
 */
export async function renameDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
  hostname: string,
): Promise<{ created: DeployDomainRow; retired: DeployDomainRow }> {
  const created = await createDeployDomain(context, {
    targetId: row.targetId,
    hostname,
    sslValidationMethod: row.sslValidationMethod ?? undefined,
    isPrimary: row.isPrimary,
    redirectTo: row.redirectTo,
  });
  const retired = await context.db.transaction(async (tx) => {
    // Redirects aimed at the renamed domain follow it. Keeping the old text
    // would create a redirect to a hostname scheduled for retirement.
    await tx
      .update(deployDomains)
      .set({ redirectTo: created.hostname })
      .where(
        and(
          eq(deployDomains.targetId, row.targetId),
          eq(deployDomains.redirectTo, row.hostname),
        ),
      );
    const [updated] = await tx
      .update(deployDomains)
      // The old primary keeps the role until the new name can take it, so a
      // rename onto a domain still being validated never leaves a target
      // without one. The promotion clears it.
      .set({
        retiredAt: new Date(),
        ...(created.isPrimary ? { isPrimary: false } : {}),
      })
      .where(eq(deployDomains.id, row.id))
      .returning();
    return updated ?? row;
  });
  await notifyDomainsChanged(context, row.targetId);
  return { created, retired: retired ?? row };
}

/**
 * The GC pass hands primary to an active manual domain whenever a generated
 * row holds it, so letting a generated row take it back would only be undone at
 * the next sweep. Refused up front instead.
 */
export async function assertCanBecomePrimary(
  executor: Executor,
  row: DeployDomainRow,
): Promise<void> {
  if (row.origin !== "generated") return;
  const [manual] = await executor
    .select({ id: deployDomains.id })
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, row.targetId),
        eq(deployDomains.origin, "manual"),
        eq(deployDomains.status, "active"),
        isNull(deployDomains.retiredAt),
      ),
    )
    .limit(1);
  if (manual) {
    throw new ValidationError(
      "A generated domain cannot be canonical while a domain you added is active",
      "DOMAIN_GENERATED_PRIMARY",
    );
  }
}

export async function setPrimaryDeployDomain(
  context: DomainContext,
  row: DeployDomainRow,
): Promise<DeployDomainRow> {
  if (row.status !== "active") {
    throw new ValidationError(
      `${row.hostname} is not active yet`,
      "DOMAIN_NOT_ACTIVE",
    );
  }
  await assertCanBecomePrimary(context.db, row);
  const updated = await context.db.transaction(async (tx) => {
    await clearPrimary(tx, row.targetId, row.id);
    const [promoted] = await tx
      .update(deployDomains)
      .set({
        isPrimary: true,
        promoteOnActive: false,
        redirectTo: null,
        retiredAt: null,
      })
      .where(eq(deployDomains.id, row.id))
      .returning();
    return promoted ?? row;
  });
  await notifyDomainsChanged(context, row.targetId);
  return updated;
}

/**
 * Select what one domain does without changing any sibling. Redirect targets
 * must be active, serving domains on the same target. This prevents loops and
 * redirect chains at write time instead of asking Caddy to guess at runtime.
 */
export async function setDeployDomainRedirect(
  context: DomainContext,
  row: DeployDomainRow,
  redirectTo: string | null,
): Promise<DeployDomainRow> {
  const result = await context.db.transaction(async (tx) => {
    // Every redirect mutation for a target locks the same rows before reading
    // them. Concurrent retargets therefore validate against committed state
    // instead of each independently creating a chain or cycle.
    await tx.execute(sql`
      SELECT ${deployDomains.id}
      FROM ${deployDomains}
      WHERE ${deployDomains.targetId} = ${row.targetId}
      ORDER BY ${deployDomains.id}
      FOR UPDATE
    `);
    const current = await tx.query.deployDomains.findFirst({
      where: eq(deployDomains.id, row.id),
    });
    if (!current) {
      throw new NotFoundError("Domain not found", "DOMAIN_NOT_FOUND");
    }
    if (current.status !== "active" || current.retiredAt !== null) {
      throw new ValidationError(
        `${current.hostname} is not active`,
        "DOMAIN_NOT_ACTIVE",
      );
    }
    if (redirectTo === current.hostname) {
      throw new ValidationError(
        "A domain cannot redirect to itself",
        "INVALID_DOMAIN_REDIRECT",
      );
    }

    if (redirectTo !== null) {
      const destination = await tx.query.deployDomains.findFirst({
        where: and(
          eq(deployDomains.targetId, current.targetId),
          eq(deployDomains.hostname, redirectTo),
          eq(deployDomains.status, "active"),
          isNull(deployDomains.retiredAt),
        ),
      });
      if (!destination) {
        throw new ValidationError(
          "Redirect target must be an active domain on this deployment",
          "INVALID_DOMAIN_REDIRECT",
        );
      }
      if (destination.redirectTo !== null) {
        throw new ValidationError(
          "Redirect target must serve the deployment directly",
          "INVALID_DOMAIN_REDIRECT",
        );
      }
      const inbound = await tx.query.deployDomains.findFirst({
        where: and(
          eq(deployDomains.targetId, current.targetId),
          eq(deployDomains.redirectTo, current.hostname),
          ne(deployDomains.id, current.id),
        ),
      });
      if (inbound) {
        throw new ValidationError(
          `${current.hostname} is already a redirect destination`,
          "INVALID_DOMAIN_REDIRECT",
        );
      }
    }

    const [updated] = await tx
      .update(deployDomains)
      .set({ redirectTo, ...(redirectTo === null ? {} : { isPrimary: false }) })
      .where(eq(deployDomains.id, current.id))
      .returning();
    return updated ?? current;
  });
  await notifyDomainsChanged(context, result.targetId);
  return result;
}

export async function loadDeployDomain(
  db: Database,
  id: string,
): Promise<DeployDomainRow> {
  const row = await db.query.deployDomains.findFirst({
    where: eq(deployDomains.id, id),
  });
  if (!row) throw new NotFoundError("Domain not found", "DOMAIN_NOT_FOUND");
  return row;
}

export async function listDeployDomains(
  db: Database,
  targetId: string,
): Promise<DeployDomainRow[]> {
  return db
    .select()
    .from(deployDomains)
    .where(eq(deployDomains.targetId, targetId))
    .orderBy(asc(deployDomains.createdAt));
}

/**
 * A retired row still routes. It is exactly the window the rename opens, and
 * excluding it here would drop every request to the old name the instant the
 * new one went primary — which is the thing add-swap-remove exists to prevent.
 */
export async function activeDomainHostnames(
  db: Database,
  targetId: string,
): Promise<string[]> {
  const rows = await db
    .select({ hostname: deployDomains.hostname })
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, targetId),
        eq(deployDomains.status, "active"),
      ),
    )
    .orderBy(asc(deployDomains.createdAt));
  return rows.map((row) => row.hostname);
}

/**
 * Every target that owns at least one active domain, so a reconciler can
 * re-assert what Caddy should be serving.
 *
 * Republishing is not conditional on anything having changed, because the
 * thing that goes wrong is invisible from here: the route publish that follows
 * a production deployment going ready is a single call to the agent, and if
 * the agent answers 409 or is briefly unreachable the domain silently stays on
 * the previous release with the deployment still reporting ready. Nothing in
 * the database records that, so there is no "needs republish" flag to read —
 * the only safe assumption is that it might always need doing. A full
 * `POST /load` is idempotent, so re-asserting costs one request per target.
 */
export async function targetsWithActiveDomains(
  db: Database,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ targetId: deployDomains.targetId })
    .from(deployDomains)
    .where(eq(deployDomains.status, "active"));
  return rows.map((row) => row.targetId);
}

export interface DeploymentRouting {
  /** Names that reach the container. */
  serve: string[];
  /** Explicit source/destination pairs that answer with a 308. */
  redirects: { hostname: string; to: string }[];
}

/**
 * What Caddy should do for a deployment: its own ephemeral hostname always
 * serves, plus the stable name of the slot it occupies. For production that is
 * the target's custom domains; for a custom environment it is the one hostname
 * generated when the environment was created.
 *
 * Custom domains are production-only on purpose. An environment is reachable at
 * its generated name and nowhere else, which is what keeps promoting to
 * production a real operation rather than a relabelling. A preview carries no
 * stable name at all.
 *
 * A primary domain is only the preferred URL displayed by the control plane.
 * Redirects are explicit per-domain choices. Two rules keep routing safe:
 *
 * - The deployment's own hostname always serves. It is the only name that
 *   exists before any domain is attached, and it is what the build log links to.
 * - With no explicit redirect, every stable domain serves.
 */
export function planRouting(
  deployment: {
    hostname: string;
    kind: DeploymentKind;
    environmentHostname?: string | null;
  },
  domains: readonly {
    hostname: string;
    redirectTo: string | null;
    origin?: DeployDomainOrigin;
    isPrimary?: boolean;
  }[],
): DeploymentRouting {
  if (deployment.kind === "environment") {
    const stable = deployment.environmentHostname;
    return {
      serve:
        stable && stable !== deployment.hostname
          ? [deployment.hostname, stable]
          : [deployment.hostname],
      redirects: [],
    };
  }
  if (deployment.kind !== "production") {
    return { serve: [deployment.hostname], redirects: [] };
  }

  const available = new Set(domains.map((row) => row.hostname));
  const explicit = domains
    .filter(
      (row) =>
        row.hostname !== deployment.hostname &&
        row.redirectTo !== null &&
        available.has(row.redirectTo),
    )
    .map((row) => ({ hostname: row.hostname, to: row.redirectTo as string }));
  // The generated name outlives a custom primary as the owner's CNAME target.
  // Custom-host traffic arrives with the custom Host header, so the anchor can
  // redirect browsers without breaking that CNAME.
  const primary = domains.find(
    (row) => row.isPrimary === true && row.redirectTo === null,
  );
  const explicitSources = new Set(explicit.map((entry) => entry.hostname));
  const generatedRedirects =
    primary?.origin === "manual"
      ? domains
          .filter(
            (row) =>
              row.origin === "generated" &&
              row.hostname !== deployment.hostname &&
              row.hostname !== primary.hostname &&
              !explicitSources.has(row.hostname),
          )
          .map((row) => ({ hostname: row.hostname, to: primary.hostname }))
      : [];
  const redirects = [...explicit, ...generatedRedirects];
  const redirectSources = new Set(redirects.map((entry) => entry.hostname));
  return {
    serve: [
      deployment.hostname,
      ...domains
        .map((row) => row.hostname)
        .filter(
          (hostname) =>
            hostname !== deployment.hostname && !redirectSources.has(hostname),
        ),
    ],
    redirects,
  };
}

/**
 * Where a deployment actually answers. A deployment holding a stable slot has
 * no DNS record of its own once the slot has a stable name, so its per-deployment
 * hostname does not resolve: production answers on the target's primary domain,
 * an environment on its own generated hostname.
 */
export function deploymentUrl(
  deployment: {
    kind: DeploymentKind;
    hostname: string;
    dnsRecordId: string | null;
  },
  stable: {
    primaryHostname?: string | null;
    environmentHostname?: string | null;
  },
): string {
  if (deployment.dnsRecordId !== null) return `https://${deployment.hostname}`;
  const host =
    deployment.kind === "production"
      ? stable.primaryHostname
      : stable.environmentHostname;
  return `https://${host ?? deployment.hostname}`;
}

export async function routeHostnames(
  db: Database,
  deployment: {
    targetId: string;
    hostname: string;
    kind: DeploymentKind;
    environmentId?: string | null;
  },
): Promise<DeploymentRouting> {
  if (deployment.kind === "environment") {
    const environment = deployment.environmentId
      ? await db.query.deployEnvironments.findFirst({
          where: eq(deployEnvironments.id, deployment.environmentId),
        })
      : undefined;
    return planRouting(
      { ...deployment, environmentHostname: environment?.hostname ?? null },
      [],
    );
  }
  if (deployment.kind !== "production") {
    return planRouting(deployment, []);
  }

  const rows = await db
    .select({
      hostname: deployDomains.hostname,
      redirectTo: deployDomains.redirectTo,
      origin: deployDomains.origin,
      isPrimary: deployDomains.isPrimary,
    })
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, deployment.targetId),
        eq(deployDomains.status, "active"),
      ),
    )
    .orderBy(asc(deployDomains.createdAt));

  return planRouting(deployment, rows);
}

export interface DomainSweepReport {
  retiredRemoved: string[];
  verificationTimedOut: string[];
  failures: { hostname: string; error: string }[];
}

/**
 * The half of the GC pass that lives on this side: finish renames whose grace
 * period is up, and stop polling a domain the owner never validated. A domain
 * stuck `verifying` forever is not an error, it is an abandonment, and it is
 * the one that quietly costs a request every two minutes for months.
 */
export async function sweepDeployDomains(
  context: DomainContext,
  options: {
    graceMs?: number;
    verificationTimeoutMs?: number;
    now?: () => number;
    dryRun?: boolean;
  } = {},
): Promise<DomainSweepReport> {
  const now = options.now ?? Date.now;
  const report: DomainSweepReport = {
    retiredRemoved: [],
    verificationTimedOut: [],
    failures: [],
  };

  // Repair a missed transition as well as processing new ones. This matters
  // after the origin backfill: an active custom domain may predate the column,
  // so it will never pass through create/refresh again to retire the generated
  // name which was serving before it.
  const touchedTargets = new Set<string>();
  const activeManualDomains = await context.db
    .select()
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.origin, "manual"),
        eq(deployDomains.status, "active"),
        isNull(deployDomains.retiredAt),
      ),
    )
    // If the target already has a manual primary, preserve it. Otherwise the
    // oldest active manual domain wins deterministically rather than whichever
    // row PostgreSQL happened to return first.
    .orderBy(desc(deployDomains.isPrimary), asc(deployDomains.createdAt));
  if (!options.dryRun) {
    const reconciledTargets = new Set<string>();
    for (const row of activeManualDomains) {
      const promoted = await promoteRequestedPrimary(context.db, row);
      if (promoted !== row) touchedTargets.add(row.targetId);
      if (reconciledTargets.has(row.targetId)) continue;
      reconciledTargets.add(row.targetId);
      await supersedeGeneratedDomains(context.db, promoted);
      touchedTargets.add(row.targetId);
    }
  }
  for (const targetId of touchedTargets) {
    await notifyDomainsChanged(context, targetId);
  }

  const graceCutoff = new Date(
    now() - (options.graceMs ?? DEFAULT_DOMAIN_GRACE_MS),
  );
  const retired = await context.db
    .select()
    .from(deployDomains)
    .where(lt(deployDomains.retiredAt, graceCutoff));
  for (const row of retired) {
    if (options.dryRun) {
      report.retiredRemoved.push(row.hostname);
      continue;
    }
    try {
      await deleteDeployDomain(context, row);
      report.retiredRemoved.push(row.hostname);
    } catch (error) {
      report.failures.push({
        hostname: row.hostname,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const verifyCutoff = new Date(
    now() - (options.verificationTimeoutMs ?? DOMAIN_VERIFICATION_TIMEOUT_MS),
  );
  const stalled = await context.db
    .select()
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.status, "verifying"),
        lt(deployDomains.createdAt, verifyCutoff),
      ),
    );
  for (const row of stalled) {
    if (!options.dryRun) {
      await context.db
        .update(deployDomains)
        .set({
          status: "failed",
          verification: {
            ownership: row.verification?.ownership ?? [],
            ssl: row.verification?.ssl ?? [],
            error: "Not validated within 24 hours",
          },
        })
        .where(eq(deployDomains.id, row.id));
      await notifyDomainsChanged(context, row.targetId);
    }
    report.verificationTimedOut.push(row.hostname);
  }

  return report;
}

/** Every domain still waiting on the owner, oldest first. */
export async function pendingVerificationDomains(
  db: Database,
): Promise<DeployDomainRow[]> {
  return db
    .select()
    .from(deployDomains)
    .where(
      and(
        inArray(deployDomains.status, ["pending", "verifying"]),
        isNull(deployDomains.retiredAt),
      ),
    )
    .orderBy(asc(deployDomains.lastCheckedAt));
}
