import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, ValidationError } from "@repo/cloud-core";
import {
  type DeployDomainRow,
  deployDomains,
  deployments,
  deployTargets,
  projects,
  users,
} from "@repo/cloud-core/db/schema";
import {
  assertCanBecomePrimary,
  CloudflareCustomHostnameClient,
  CloudflareDnsClient,
  type CloudflareDnsRecord,
  createDeployDomain,
  type DomainContext,
  deleteDeployDomain,
  promoteRequestedPrimary,
  refreshDeployDomain,
  renameDeployDomain,
  setDeployDomainRedirect,
  setPrimaryDeployDomain,
  sweepDeployDomains,
  unneededDeploymentDnsRecords,
} from "@repo/cloud-core/deploy";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the project, deploy and user tables are truncated.
 *
 * The domain lifecycle against real Postgres, because the partial unique index
 * allowing one primary per target is exactly what a fake database cannot
 * reproduce. Cloudflare (DNS records and custom hostnames) is an in-memory fake
 * behind the real clients; everything else is real.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const ZONE = "denizlg24.com";
const CONFIG = {
  apiToken: "fake-cloudflare-token",
  zoneId: "fake-zone-id",
  zoneName: ZONE,
  tunnelId: "fake-tunnel-id",
};

const dnsRecordInputSchema = z.object({
  name: z.string(),
  type: z.string().default("CNAME"),
  content: z.string().default(""),
  proxied: z.boolean().default(true),
  comment: z.string().nullable().default(null),
});
const customHostnameInputSchema = z.object({ hostname: z.string() });

interface FakeCustomHostname {
  id: string;
  hostname: string;
  active: boolean;
}

/**
 * Cloudflare's DNS records and custom hostname APIs over in-memory state. A
 * zone record exists the moment it is created; a custom hostname stays
 * pending until a test activates it, as it does while the owner has not yet
 * pointed their DNS at us.
 */
class FakeCloudflare {
  readonly records = new Map<string, CloudflareDnsRecord>();
  readonly hostnames = new Map<string, FakeCustomHostname>();

  activate(hostname: string): void {
    for (const entry of this.hostnames.values()) {
      if (entry.hostname === hostname) entry.active = true;
    }
  }

  /** Registers a custom hostname a seeded row already points at. */
  seedHostname(hostname: string, active: boolean): string {
    const id = crypto.randomUUID().replaceAll("-", "");
    this.hostnames.set(id, { id, hostname, active });
    return id;
  }

  readonly fetch: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const custom = /\/custom_hostnames(?:\/([^/]+))?$/.exec(url.pathname);
      if (custom !== null) return this.customHostnames(request, custom[1]);
      const dns = /\/dns_records(?:\/([^/]+))?$/.exec(url.pathname);
      if (dns !== null) return this.dnsRecords(request, url, dns[1]);
      return this.envelope(null, 404);
    },
    { preconnect: fetch.preconnect },
  );

  private async customHostnames(
    request: Request,
    id: string | undefined,
  ): Promise<Response> {
    if (id === undefined && request.method === "POST") {
      const body = customHostnameInputSchema.parse(await request.json());
      const created: FakeCustomHostname = {
        id: crypto.randomUUID().replaceAll("-", ""),
        hostname: body.hostname,
        active: false,
      };
      this.hostnames.set(created.id, created);
      return this.envelope(this.render(created));
    }
    if (id === undefined) return this.envelope([]);
    const entry = this.hostnames.get(id);
    if (entry === undefined) {
      return Response.json(
        { success: false, errors: [{ code: 1436, message: "not found" }] },
        { status: 404 },
      );
    }
    if (request.method === "DELETE") {
      this.hostnames.delete(id);
      return this.envelope({ id });
    }
    return this.envelope(this.render(entry));
  }

  private render(entry: FakeCustomHostname) {
    return {
      id: entry.id,
      hostname: entry.hostname,
      status: entry.active ? "active" : "pending",
      ssl: {
        method: "http",
        type: "dv",
        status: entry.active ? "active" : "pending_validation",
      },
    };
  }

  private async dnsRecords(
    request: Request,
    url: URL,
    recordId: string | undefined,
  ): Promise<Response> {
    if (recordId === undefined && request.method === "GET") {
      const name = url.searchParams.get("name");
      const all = [...this.records.values()].filter(
        (record) => name === null || record.name === name,
      );
      return this.envelope(all);
    }
    if (recordId === undefined && request.method === "POST") {
      const body = dnsRecordInputSchema.parse(await request.json());
      const record: CloudflareDnsRecord = {
        id: crypto.randomUUID().replaceAll("-", ""),
        ...body,
      };
      this.records.set(record.id, record);
      return this.envelope(record);
    }
    if (recordId !== undefined && request.method === "DELETE") {
      this.records.delete(recordId);
      return this.envelope({ id: recordId });
    }
    if (recordId !== undefined) {
      const record = this.records.get(recordId);
      return record === undefined
        ? this.envelope(null, 404)
        : this.envelope(record);
    }
    return this.envelope(null, 405);
  }

  private envelope(result: unknown, status = 200): Response {
    const ok = status < 400;
    return Response.json(
      {
        success: ok,
        errors: ok ? [] : [{ code: status, message: "fake cloudflare" }],
        messages: [],
        result,
        result_info: Array.isArray(result)
          ? {
              page: 1,
              per_page: 5000,
              count: result.length,
              total_count: result.length,
              total_pages: 1,
            }
          : undefined,
      },
      { status },
    );
  }
}

type DomainInsert = typeof deployDomains.$inferInsert;

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error(`rejected with a non-error: ${String(error)}`);
  }
  throw new Error("expected the call to reject, it resolved");
}

function expectGeneratedPrimaryRefusal(error: Error): void {
  expect(error).toBeInstanceOf(ValidationError);
  if (!(error instanceof ValidationError)) return;
  expect(error.code).toBe("DOMAIN_GENERATED_PRIMARY");
}

describeDb("deploy domains against Postgres", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  const cloudflare = new FakeCloudflare();
  const dns = new CloudflareDnsClient({
    config: CONFIG,
    fetchImplementation: cloudflare.fetch,
  });
  const customHostnames = new CloudflareCustomHostnameClient({
    config: CONFIG,
    fetchImplementation: cloudflare.fetch,
  });

  let projectId = "";
  let sequence = 0;

  function unique(label: string): string {
    sequence += 1;
    return `${label}-${sequence}`;
  }

  function zoneName(label: string): string {
    return `${unique(label)}.${ZONE}`;
  }

  function externalName(label: string): string {
    return `${unique(label)}.example.org`;
  }

  function context(
    onChanged?: (targetId: string) => Promise<void>,
  ): DomainContext {
    return { db, dns, customHostnames, zoneName: ZONE, onChanged };
  }

  /** Records every target the hook is called with, synchronously. */
  function recorder(): {
    calls: string[];
    onChanged: (targetId: string) => Promise<void>;
  } {
    const calls: string[] = [];
    return {
      calls,
      onChanged: async (targetId) => {
        calls.push(targetId);
      },
    };
  }

  async function seedTarget(label: string): Promise<string> {
    const [target] = await db
      .insert(deployTargets)
      .values({
        projectId,
        name: unique(label),
        repoOwner: "denizlg24",
        repoName: "domains",
      })
      .returning({ id: deployTargets.id });
    if (target === undefined) throw new Error("no target");
    return target.id;
  }

  async function insertDomain(
    values: Omit<DomainInsert, "id" | "createdAt">,
  ): Promise<DeployDomainRow> {
    const [row] = await db.insert(deployDomains).values(values).returning();
    if (row === undefined) throw new Error(`no domain ${values.hostname}`);
    return row;
  }

  /** The active generated `<slug>.<zone>` row a target is created with. */
  async function seedGenerated(
    targetId: string,
    isPrimary: boolean,
  ): Promise<DeployDomainRow> {
    return await insertDomain({
      targetId,
      hostname: zoneName("gen"),
      mode: "zone_record",
      origin: "generated",
      isPrimary,
      status: "active",
    });
  }

  async function seedManualZone(
    targetId: string,
    options: { isPrimary?: boolean; retiredAt?: Date | null } = {},
  ): Promise<DeployDomainRow> {
    return await insertDomain({
      targetId,
      hostname: zoneName("manual"),
      mode: "zone_record",
      origin: "manual",
      isPrimary: options.isPrimary ?? false,
      status: "active",
      retiredAt: options.retiredAt ?? null,
    });
  }

  async function seedExternal(
    targetId: string,
    options: {
      isPrimary?: boolean;
      status?: "pending" | "verifying" | "active" | "failed";
      retiredAt?: Date | null;
      promoteOnActive?: boolean;
    } = {},
  ): Promise<DeployDomainRow> {
    const hostname = externalName("ext");
    const status = options.status ?? "active";
    return await insertDomain({
      targetId,
      hostname,
      mode: "custom_hostname",
      origin: "manual",
      isPrimary: options.isPrimary ?? false,
      promoteOnActive: options.promoteOnActive ?? false,
      status,
      sslValidationMethod: "http",
      customHostnameId: cloudflare.seedHostname(hostname, status === "active"),
      retiredAt: options.retiredAt ?? null,
    });
  }

  async function primaries(targetId: string): Promise<string[]> {
    const rows = await db
      .select({ hostname: deployDomains.hostname })
      .from(deployDomains)
      .where(
        and(
          eq(deployDomains.targetId, targetId),
          eq(deployDomains.isPrimary, true),
        ),
      );
    return rows.map((row) => row.hostname);
  }

  async function load(id: string): Promise<DeployDomainRow> {
    const [row] = await db
      .select()
      .from(deployDomains)
      .where(eq(deployDomains.id, id));
    if (row === undefined) throw new Error(`no domain row ${id}`);
    return row;
  }

  async function exists(id: string): Promise<boolean> {
    const rows = await db
      .select({ id: deployDomains.id })
      .from(deployDomains)
      .where(eq(deployDomains.id, id));
    return rows.length > 0;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployDomains}, ${deployTargets}, ${projects}, ${users} CASCADE`,
    );
    const [owner] = await db
      .insert(users)
      .values({
        username: "domains-owner",
        email: "domains-owner@example.com",
        passwordHash: "not-a-real-hash",
        role: "superuser",
      })
      .returning({ id: users.id });
    if (owner === undefined) throw new Error("no owner");
    const [project] = await db
      .insert(projects)
      .values({ name: "domains", slug: "domains", ownerId: owner.id })
      .returning({ id: projects.id });
    if (project === undefined) throw new Error("no project");
    projectId = project.id;
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("primary promotion", () => {
    test("an active domain created as primary takes over from the generated primary", async () => {
      const targetId = await seedTarget("promote-active");
      await seedGenerated(targetId, true);
      const hostname = zoneName("www");

      const created = await createDeployDomain(context(), {
        targetId,
        hostname,
        isPrimary: true,
      });

      expect(created.status).toBe("active");
      expect(created.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([hostname]);
    });

    test("an active domain created as primary takes over from a manual primary", async () => {
      const targetId = await seedTarget("promote-manual");
      await seedGenerated(targetId, false);
      await seedManualZone(targetId, { isPrimary: true });
      const hostname = zoneName("www");

      await createDeployDomain(context(), {
        targetId,
        hostname,
        isPrimary: true,
      });

      expect(await primaries(targetId)).toEqual([hostname]);
    });

    test("a verifying external domain asked to be primary waits, flagged, while the old primary keeps the role", async () => {
      const targetId = await seedTarget("promote-wait");
      const generated = await seedGenerated(targetId, true);
      const hostname = externalName("shop");

      const created = await createDeployDomain(context(), {
        targetId,
        hostname,
        isPrimary: true,
      });

      expect(created.status).toBe("verifying");
      expect(created.isPrimary).toBe(false);
      expect(created.promoteOnActive).toBe(true);
      expect(await primaries(targetId)).toEqual([generated.hostname]);
    });

    test("the waiting domain becomes primary when a refresh finds it active, and its flag clears", async () => {
      const targetId = await seedTarget("promote-refresh");
      const generated = await seedGenerated(targetId, true);
      const hostname = externalName("shop");
      const created = await createDeployDomain(context(), {
        targetId,
        hostname,
        isPrimary: true,
      });

      cloudflare.activate(hostname);
      const refreshed = await refreshDeployDomain(
        context(),
        await load(created.id),
      );

      expect(refreshed.status).toBe("active");
      expect(refreshed.isPrimary).toBe(true);
      expect(refreshed.promoteOnActive).toBe(false);
      expect(await primaries(targetId)).toEqual([hostname]);
      expect((await load(generated.id)).isPrimary).toBe(false);
      expect((await load(created.id)).promoteOnActive).toBe(false);
    });

    test("on a target with no primary, the first domain asked to be primary takes the role while still verifying", async () => {
      const targetId = await seedTarget("promote-first");
      const hostname = externalName("first");

      const created = await createDeployDomain(context(), {
        targetId,
        hostname,
        isPrimary: true,
      });

      expect(created.status).not.toBe("active");
      expect(created.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([hostname]);
    });

    test("renaming a managed-zone primary hands the role to the new name with exactly one primary at every change", async () => {
      const targetId = await seedTarget("rename-zone");
      await seedGenerated(targetId, false);
      const primary = await seedManualZone(targetId, { isPrimary: true });
      const observed: Promise<number>[] = [];
      const hostname = zoneName("renamed");

      const result = await renameDeployDomain(
        context(async (changed) => {
          observed.push(primaries(changed).then((rows) => rows.length));
        }),
        primary,
        hostname,
      );

      expect(result.created.hostname).toBe(hostname);
      expect(result.created.isPrimary).toBe(true);
      expect(result.retired.retiredAt).not.toBeNull();
      expect(await primaries(targetId)).toEqual([hostname]);
      const counts = await Promise.all(observed);
      expect(counts.length).toBeGreaterThan(0);
      expect(counts.every((count) => count === 1)).toBe(true);
    });

    test("renaming an external primary keeps exactly one primary before and after the new name goes active", async () => {
      const targetId = await seedTarget("rename-ext");
      await seedGenerated(targetId, false);
      const primary = await seedExternal(targetId, { isPrimary: true });
      const observed: Promise<number>[] = [];
      const onChanged = async (changed: string) => {
        observed.push(primaries(changed).then((rows) => rows.length));
      };
      const hostname = externalName("renamed");

      const result = await renameDeployDomain(
        context(onChanged),
        primary,
        hostname,
      );
      expect(await primaries(targetId)).toHaveLength(1);

      cloudflare.activate(hostname);
      await refreshDeployDomain(
        context(onChanged),
        await load(result.created.id),
      );
      expect(await primaries(targetId)).toHaveLength(1);

      const counts = await Promise.all(observed);
      expect(counts.length).toBeGreaterThan(0);
      expect(counts.every((count) => count === 1)).toBe(true);
    });
  });

  describe("promoteRequestedPrimary", () => {
    test("promotes an active row that asked for primary", async () => {
      const targetId = await seedTarget("requested-active");
      const generated = await seedGenerated(targetId, true);
      const row = await seedExternal(targetId, {
        status: "active",
        promoteOnActive: true,
      });

      const promoted = await promoteRequestedPrimary(db, row);

      expect(promoted.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([row.hostname]);
      expect((await load(generated.id)).isPrimary).toBe(false);
    });

    test("leaves a row that asked for primary but is still verifying", async () => {
      const targetId = await seedTarget("requested-verifying");
      const generated = await seedGenerated(targetId, true);
      const row = await seedExternal(targetId, {
        status: "verifying",
        promoteOnActive: true,
      });

      const result = await promoteRequestedPrimary(db, row);

      expect(result.isPrimary).toBe(false);
      expect(await primaries(targetId)).toEqual([generated.hostname]);
    });

    test("leaves an active row that never asked for primary", async () => {
      const targetId = await seedTarget("requested-none");
      const generated = await seedGenerated(targetId, true);
      const row = await seedExternal(targetId, { status: "active" });

      const result = await promoteRequestedPrimary(db, row);

      expect(result.isPrimary).toBe(false);
      expect(await primaries(targetId)).toEqual([generated.hostname]);
    });
  });

  describe("canonical refusal", () => {
    test("setting a generated row primary is refused while an active manual domain exists", async () => {
      const targetId = await seedTarget("refuse-set");
      const generated = await seedGenerated(targetId, false);
      const manual = await seedExternal(targetId, { isPrimary: true });

      const error = await rejectionOf(
        setPrimaryDeployDomain(context(), generated),
      );

      expectGeneratedPrimaryRefusal(error);
      expect(await primaries(targetId)).toEqual([manual.hostname]);
    });

    test("assertCanBecomePrimary refuses a generated row while an active manual domain exists", async () => {
      const targetId = await seedTarget("refuse-assert");
      const generated = await seedGenerated(targetId, false);
      await seedManualZone(targetId, { isPrimary: true });

      expectGeneratedPrimaryRefusal(
        await rejectionOf(assertCanBecomePrimary(db, generated)),
      );
    });

    test("an active manual domain that is not primary still blocks the generated row", async () => {
      const targetId = await seedTarget("refuse-nonprimary");
      const generated = await seedGenerated(targetId, false);
      await seedExternal(targetId, { status: "verifying", isPrimary: true });
      await seedManualZone(targetId);

      expectGeneratedPrimaryRefusal(
        await rejectionOf(assertCanBecomePrimary(db, generated)),
      );
    });

    test("a generated row can become primary when every manual domain is retired or not active", async () => {
      const targetId = await seedTarget("allow-generated");
      const generated = await seedGenerated(targetId, false);
      await seedExternal(targetId, { status: "verifying", isPrimary: true });
      await seedExternal(targetId, { status: "failed" });
      await seedManualZone(targetId, { retiredAt: new Date() });

      await assertCanBecomePrimary(db, generated);
      const updated = await setPrimaryDeployDomain(context(), generated);

      expect(updated.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([generated.hostname]);
    });

    test("a generated row can become primary on a target with no manual domains", async () => {
      const targetId = await seedTarget("allow-alone");
      const generated = await seedGenerated(targetId, false);

      const updated = await setPrimaryDeployDomain(context(), generated);

      expect(updated.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([generated.hostname]);
    });

    test("an active manual row can always be made primary", async () => {
      const targetId = await seedTarget("allow-manual");
      await seedGenerated(targetId, true);
      const first = await seedManualZone(targetId);
      const second = await seedExternal(targetId);

      await assertCanBecomePrimary(db, first);
      const updated = await setPrimaryDeployDomain(context(), second);

      expect(updated.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([second.hostname]);
    });

    test("the sweep never moves the primary off a manual primary", async () => {
      const targetId = await seedTarget("sweep-keep");
      await seedGenerated(targetId, false);
      const primary = await seedExternal(targetId, { isPrimary: true });
      await seedManualZone(targetId);
      await seedExternal(targetId);

      await sweepDeployDomains(context());

      expect(await primaries(targetId)).toEqual([primary.hostname]);
    });
  });

  describe("change hook", () => {
    test("create calls it for the target", async () => {
      const targetId = await seedTarget("hook-create");
      await seedGenerated(targetId, true);
      const hook = recorder();

      await createDeployDomain(context(hook.onChanged), {
        targetId,
        hostname: zoneName("hook"),
      });

      expect(hook.calls).toContain(targetId);
    });

    test("a refresh that verifies the domain calls it for the target", async () => {
      const targetId = await seedTarget("hook-refresh");
      await seedGenerated(targetId, true);
      const row = await seedExternal(targetId, { status: "verifying" });
      cloudflare.activate(row.hostname);
      const hook = recorder();

      await refreshDeployDomain(context(hook.onChanged), row);

      expect(hook.calls).toContain(targetId);
    });

    test("rename calls it for the target", async () => {
      const targetId = await seedTarget("hook-rename");
      await seedGenerated(targetId, true);
      const row = await seedManualZone(targetId);
      const hook = recorder();

      await renameDeployDomain(context(hook.onChanged), row, zoneName("hook"));

      expect(hook.calls).toContain(targetId);
    });

    test("setting primary calls it for the target", async () => {
      const targetId = await seedTarget("hook-primary");
      await seedGenerated(targetId, true);
      const row = await seedManualZone(targetId);
      const hook = recorder();

      await setPrimaryDeployDomain(context(hook.onChanged), row);

      expect(hook.calls).toContain(targetId);
    });

    test("setting a redirect calls it for the target", async () => {
      const targetId = await seedTarget("hook-redirect");
      await seedGenerated(targetId, true);
      const destination = await seedManualZone(targetId);
      const row = await seedManualZone(targetId);
      const hook = recorder();

      await setDeployDomainRedirect(
        context(hook.onChanged),
        row,
        destination.hostname,
      );

      expect(hook.calls).toContain(targetId);
    });

    test("delete calls it for the target", async () => {
      const targetId = await seedTarget("hook-delete");
      await seedGenerated(targetId, true);
      const row = await seedManualZone(targetId);
      const hook = recorder();

      await deleteDeployDomain(context(hook.onChanged), row);

      expect(hook.calls).toContain(targetId);
    });

    test("a sweep that removes a retired domain calls it for the target", async () => {
      const targetId = await seedTarget("hook-sweep");
      await seedGenerated(targetId, true);
      const retired = await seedManualZone(targetId, {
        retiredAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1_000),
      });
      const hook = recorder();

      await sweepDeployDomains(context(hook.onChanged));

      expect(await exists(retired.id)).toBe(false);
      expect(hook.calls).toContain(targetId);
    });

    test("a hook that rejects does not fail the create", async () => {
      const targetId = await seedTarget("hook-reject");
      await seedGenerated(targetId, true);
      const hostname = zoneName("hook");

      const created = await createDeployDomain(
        context(async () => {
          throw new Error("registry is down");
        }),
        { targetId, hostname },
      );

      expect(created.hostname).toBe(hostname);
      expect(await exists(created.id)).toBe(true);
    });

    test("a hook that throws synchronously does not fail the delete", async () => {
      const targetId = await seedTarget("hook-throw");
      await seedGenerated(targetId, true);
      const row = await seedManualZone(targetId);

      await deleteDeployDomain(
        context(() => {
          throw new Error("registry is down");
        }),
        row,
      );

      expect(await exists(row.id)).toBe(false);
    });

    test("a hook that rejects does not fail setting primary", async () => {
      const targetId = await seedTarget("hook-reject-primary");
      await seedGenerated(targetId, true);
      const row = await seedManualZone(targetId);

      const updated = await setPrimaryDeployDomain(
        context(async () => {
          throw new Error("registry is down");
        }),
        row,
      );

      expect(updated.isPrimary).toBe(true);
      expect(await primaries(targetId)).toEqual([row.hostname]);
    });
  });

  describe("deployment DNS records of pinned targets", () => {
    async function seedReadyProduction(targetId: string): Promise<string> {
      const [row] = await db
        .insert(deployments)
        .values({
          targetId,
          kind: "production",
          status: "ready",
          gitRef: "main",
          gitSha: "a".repeat(40),
          hostname: zoneName("deployment"),
          dnsRecordId: unique("record"),
          memoryReservationMb: 256,
          memoryCeilingMb: 512,
          triggeredBy: "git",
          readyAt: new Date(),
        })
        .returning({ id: deployments.id });
      if (row === undefined) throw new Error("no deployment");
      return row.id;
    }

    test("keeps the record of a target whose only live domain is external, ignoring a retired zone domain", async () => {
      const targetId = await seedTarget("pinned");
      await seedExternal(targetId, { isPrimary: true });
      await seedManualZone(targetId, { retiredAt: new Date() });
      const deploymentId = await seedReadyProduction(targetId);

      const unneeded = await unneededDeploymentDnsRecords(db);

      expect(unneeded.map((row) => row.id)).not.toContain(deploymentId);
    });

    test("releases the record of a target with a live external and a live zone domain", async () => {
      const targetId = await seedTarget("unpinned-both");
      await seedExternal(targetId, { isPrimary: true });
      await seedManualZone(targetId);
      const deploymentId = await seedReadyProduction(targetId);

      const unneeded = await unneededDeploymentDnsRecords(db);

      expect(unneeded.map((row) => row.id)).toContain(deploymentId);
    });

    test("releases the record of a target whose external domain is retired", async () => {
      const targetId = await seedTarget("unpinned-retired");
      await seedExternal(targetId, { retiredAt: new Date() });
      await seedManualZone(targetId, { isPrimary: true });
      const deploymentId = await seedReadyProduction(targetId);

      const unneeded = await unneededDeploymentDnsRecords(db);

      expect(unneeded.map((row) => row.id)).toContain(deploymentId);
    });
  });
});
