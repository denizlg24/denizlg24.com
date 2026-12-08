import { describe, expect, it } from "bun:test";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import type { Database } from "../db";
import type { DeployDomainRow } from "../db/schema";
import {
  defaultDomainMode,
  deploymentUrl,
  isZoneHostname,
  planRouting,
  supersedeGeneratedDomains,
  sweepDeployDomains,
} from "./domains";

const ZONE = "denizlg24.com";

describe("isZoneHostname", () => {
  it("counts the apex as inside the zone", () => {
    // Three behaviours hang off this: the default mode, whether the
    // managed-record conflict check runs, and whether deletion reaps the
    // record. Reading the apex as foreign gets all three wrong at once.
    expect(isZoneHostname(ZONE, ZONE)).toBe(true);
    expect(isZoneHostname(ZONE.toUpperCase(), ZONE)).toBe(true);
  });

  it("counts a subdomain, at any depth", () => {
    expect(isZoneHostname(`app.${ZONE}`, ZONE)).toBe(true);
    expect(isZoneHostname(`a.b.${ZONE}`, ZONE)).toBe(true);
  });

  it("does not count a name that merely ends in the same letters", () => {
    expect(isZoneHostname(`notdenizlg24.com`, ZONE)).toBe(false);
    expect(isZoneHostname("denizlg24.com.evil.test", ZONE)).toBe(false);
    expect(isZoneHostname("example.com", ZONE)).toBe(false);
  });
});

describe("defaultDomainMode", () => {
  it("routes the apex through a plain record, not Cloudflare for SaaS", () => {
    expect(defaultDomainMode(ZONE, ZONE)).toBe("zone_record");
  });

  it("routes a subdomain through a plain record", () => {
    expect(defaultDomainMode(`app.${ZONE}`, ZONE)).toBe("zone_record");
  });

  it("routes a foreign name through a custom hostname", () => {
    expect(defaultDomainMode("shop.example.com", ZONE)).toBe("custom_hostname");
  });
});

describe("sweepDeployDomains", () => {
  it("encodes timestamp cutoffs through their columns", async () => {
    const conditions: SQL[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: (condition: SQL) => {
            conditions.push(condition);
            return conditions.length === 1
              ? { orderBy: async () => [] }
              : Promise.resolve([]);
          },
        }),
      }),
    } as unknown as Database;

    await sweepDeployDomains(
      {
        db,
        dns: null,
        customHostnames: null,
        zoneName: ZONE,
      },
      { now: () => Date.parse("2026-08-09T19:14:54.000Z") },
    );

    const dialect = new PgDialect();
    expect(
      conditions.flatMap((condition) =>
        dialect
          .sqlToQuery(condition)
          .params.filter((value) => String(value).includes("2026-08-08")),
      ),
    ).toEqual(["2026-08-08T19:14:54.000Z", "2026-08-08T19:14:54.000Z"]);
  });
});

describe("supersedeGeneratedDomains", () => {
  interface Generated {
    id: string;
    isPrimary: boolean;
  }

  /**
   * Records what was written, in order, rather than emulating Postgres.
   *
   * One ordered log rather than a bucket per operation: the behaviour worth
   * pinning is the *sequence* — primary has to move before the generated row is
   * retired, or the target is briefly left with no URL to show — and separate
   * arrays only prove membership, so a version that retired first would pass just
   * as well.
   */
  function fakeDb(generated: Generated[]) {
    const log: string[] = [];
    const write = (values: Record<string, unknown>, condition: SQL) => {
      const ids = new PgDialect()
        .sqlToQuery(condition)
        .params.filter((value): value is string => typeof value === "string");
      const action =
        "retiredAt" in values
          ? "retire"
          : values.isPrimary === true
            ? "promote"
            : "demote";
      log.push(`${action}:${ids.join(",")}`);
    };
    const db = {
      transaction: async <T>(body: (tx: unknown) => Promise<T>) => body(db),
      select: () => ({
        from: () => ({ where: async () => generated }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: (condition: SQL) => {
            write(values, condition);
            return {
              returning: async () => [
                { ...row("manual", "active"), isPrimary: true },
              ],
            };
          },
        }),
      }),
    } as unknown as Database;
    return { db, log };
  }

  function row(
    origin: "generated" | "manual",
    status: "active" | "verifying",
    isPrimary = false,
    mode: "zone_record" | "custom_hostname" = "custom_hostname",
  ): DeployDomainRow {
    return {
      id: "arrival",
      targetId: "target-a",
      hostname: "shop.example.com",
      mode,
      origin,
      isPrimary,
      promoteOnActive: false,
      redirectTo: null,
      zoneId: null,
      dnsRecordId: null,
      customHostnameId: "ch-1",
      sslValidationMethod: "http",
      status,
      verification: null,
      lastCheckedAt: null,
      retiredAt: null,
      createdAt: new Date("2026-08-01T00:00:00Z"),
    };
  }
  it("moves primary but keeps the generated CNAME target for an external domain", async () => {
    const { db, log } = fakeDb([{ id: "gen-1", isPrimary: true }]);
    const result = await supersedeGeneratedDomains(db, row("manual", "active"));

    expect(log).toEqual(["demote:target-a,arrival", "promote:arrival"]);
    expect(result.isPrimary).toBe(true);
  });

  it("retires the generated domain after a managed-zone replacement", async () => {
    const { db, log } = fakeDb([{ id: "gen-1", isPrimary: true }]);
    await supersedeGeneratedDomains(
      db,
      row("manual", "active", false, "zone_record"),
    );
    expect(log).toEqual([
      "demote:target-a,arrival",
      "promote:arrival",
      "retire:gen-1",
    ]);
  });

  // The generated name is the only one resolving until Cloudflare sees the
  // owner's DNS records. Retiring it here would take the service off the air.
  it("leaves everything alone while the new domain is still verifying", async () => {
    const { db, log } = fakeDb([{ id: "gen-1", isPrimary: true }]);
    await supersedeGeneratedDomains(db, row("manual", "verifying"));
    expect(log).toEqual([]);
  });

  it("ignores a generated domain going active", async () => {
    const { db, log } = fakeDb([{ id: "gen-1", isPrimary: true }]);
    await supersedeGeneratedDomains(db, row("generated", "active"));
    expect(log).toEqual([]);
  });

  it("does nothing when the target has no generated domain left", async () => {
    const { db, log } = fakeDb([]);
    await supersedeGeneratedDomains(db, row("manual", "active"));
    expect(log).toEqual([]);
  });

  it("retires without touching primary when the new domain already holds it", async () => {
    const { db, log } = fakeDb([{ id: "gen-1", isPrimary: false }]);
    await supersedeGeneratedDomains(
      db,
      row("manual", "active", true, "zone_record"),
    );
    expect(log).toEqual(["retire:gen-1"]);
  });
});

describe("planRouting", () => {
  const preview = { hostname: "pr-4.denizlg24.com", kind: "preview" } as const;
  const production = {
    hostname: "app.denizlg24.com",
    kind: "production",
  } as const;

  it("serves every stable domain unless a redirect is explicit", () => {
    const routing = planRouting(production, [
      { hostname: "a.denizlg24.com", redirectTo: null },
      { hostname: "b.denizlg24.com", redirectTo: null },
    ]);

    expect(routing.serve).toEqual([
      "app.denizlg24.com",
      "a.denizlg24.com",
      "b.denizlg24.com",
    ]);
    expect(routing.redirects).toEqual([]);
  });

  it("redirects only the domain with an explicit destination", () => {
    const routing = planRouting(production, [
      { hostname: "www.denizlg24.com", redirectTo: "denizlg24.com" },
      { hostname: "denizlg24.com", redirectTo: null },
    ]);

    expect(routing.serve).toEqual(["app.denizlg24.com", "denizlg24.com"]);
    expect(routing.redirects).toEqual([
      { hostname: "www.denizlg24.com", to: "denizlg24.com" },
    ]);
  });

  it("supports independent redirect destinations", () => {
    const routing = planRouting(production, [
      { hostname: "www.denizlg24.com", redirectTo: "denizlg24.com" },
      { hostname: "old.denizlg24.com", redirectTo: "docs.denizlg24.com" },
      { hostname: "denizlg24.com", redirectTo: null },
      { hostname: "docs.denizlg24.com", redirectTo: null },
    ]);

    expect(routing.redirects).toEqual([
      { hostname: "www.denizlg24.com", to: "denizlg24.com" },
      { hostname: "old.denizlg24.com", to: "docs.denizlg24.com" },
    ]);
  });

  it("serves a domain whose redirect destination is unavailable", () => {
    const routing = planRouting(production, [
      { hostname: "www.denizlg24.com", redirectTo: "missing.denizlg24.com" },
      { hostname: "denizlg24.com", redirectTo: null },
    ]);

    expect(routing.serve).toContain("www.denizlg24.com");
    expect(routing.redirects).toEqual([]);
  });

  it("always serves the deployment's own hostname", () => {
    // It is the only name that exists before any domain is attached, and it is
    // what the build log links to — redirecting it would break the one URL
    // that is guaranteed to work.
    const routing = planRouting(production, [
      { hostname: "app.denizlg24.com", redirectTo: "denizlg24.com" },
      { hostname: "denizlg24.com", redirectTo: null },
    ]);

    expect(routing.serve).toContain("app.denizlg24.com");
    expect(routing.redirects).not.toContainEqual({
      hostname: "app.denizlg24.com",
      to: "denizlg24.com",
    });
  });

  it("gives a preview no stable domains at all", () => {
    const routing = planRouting(preview, [
      { hostname: "denizlg24.com", redirectTo: null },
    ]);

    expect(routing.serve).toEqual(["pr-4.denizlg24.com"]);
    expect(routing.redirects).toEqual([]);
  });

  it("serves an environment on its own hostname and no custom domain", () => {
    const routing = planRouting(
      {
        hostname: "app-staging-a1b2c3.denizlg24.com",
        kind: "environment",
        environmentHostname: "app-staging-zz9x8w.denizlg24.com",
      },
      // Custom domains are production's. Handing them to an environment would
      // put staging on the live domain.
      [{ hostname: "denizlg24.com", redirectTo: null }],
    );

    expect(routing.serve).toEqual([
      "app-staging-a1b2c3.denizlg24.com",
      "app-staging-zz9x8w.denizlg24.com",
    ]);
    expect(routing.redirects).toEqual([]);
  });

  it("does not serve an environment hostname twice", () => {
    const routing = planRouting(
      {
        hostname: "app-staging-zz9x8w.denizlg24.com",
        kind: "environment",
        environmentHostname: "app-staging-zz9x8w.denizlg24.com",
      },
      [],
    );

    expect(routing.serve).toEqual(["app-staging-zz9x8w.denizlg24.com"]);
  });

  it("falls back to the deployment hostname when the environment has none", () => {
    const routing = planRouting(
      {
        hostname: "app-staging-a1b2c3.denizlg24.com",
        kind: "environment",
        environmentHostname: null,
      },
      [],
    );

    expect(routing.serve).toEqual(["app-staging-a1b2c3.denizlg24.com"]);
  });
});

describe("planRouting under a manual primary", () => {
  const production = {
    hostname: "web-a1b2c3.denizlg24.com",
    kind: "production",
  } as const;
  const GENERATED = "shop.denizlg24.com";
  const OLD_GENERATED = "shop-old.denizlg24.com";
  const PRIMARY = "shop.example.com";
  const SIBLING = "www.example.com";

  interface RoutedDomain {
    hostname: string;
    redirectTo: string | null;
    origin: "generated" | "manual";
    isPrimary: boolean;
  }

  function domain(
    hostname: string,
    origin: "generated" | "manual",
    options: { isPrimary?: boolean; redirectTo?: string | null } = {},
  ): RoutedDomain {
    return {
      hostname,
      origin,
      isPrimary: options.isPrimary ?? false,
      redirectTo: options.redirectTo ?? null,
    };
  }

  function byHostname(
    redirects: readonly { hostname: string; to: string }[],
  ): { hostname: string; to: string }[] {
    return [...redirects].sort((a, b) => a.hostname.localeCompare(b.hostname));
  }

  it("308s every generated name, retired or not, to the manual primary", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated"),
      domain(OLD_GENERATED, "generated"),
      domain(PRIMARY, "manual", { isPrimary: true }),
    ]);

    expect(byHostname(routing.redirects)).toEqual([
      { hostname: OLD_GENERATED, to: PRIMARY },
      { hostname: GENERATED, to: PRIMARY },
    ]);
  });

  it("stops serving the generated names directly", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated"),
      domain(OLD_GENERATED, "generated"),
      domain(PRIMARY, "manual", { isPrimary: true }),
    ]);

    expect([...routing.serve].sort()).toEqual(
      [production.hostname, PRIMARY].sort(),
    );
  });

  it("keeps serving the deployment's own hostname even when it is a generated name", () => {
    const routing = planRouting({ hostname: GENERATED, kind: "production" }, [
      domain(GENERATED, "generated"),
      domain(PRIMARY, "manual", { isPrimary: true }),
    ]);

    expect(routing.serve).toContain(GENERATED);
    expect(
      routing.redirects.filter((redirect) => redirect.hostname === GENERATED),
    ).toEqual([]);
  });

  it("leaves a manual sibling of the primary serving", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated"),
      domain(PRIMARY, "manual", { isPrimary: true }),
      domain(SIBLING, "manual"),
    ]);

    expect(routing.serve).toContain(SIBLING);
    expect(routing.redirects).toEqual([{ hostname: GENERATED, to: PRIMARY }]);
  });

  it("adds no redirect while the primary is generated", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated", { isPrimary: true }),
      domain(SIBLING, "manual"),
    ]);

    expect(routing.redirects).toEqual([]);
    expect([...routing.serve].sort()).toEqual(
      [production.hostname, GENERATED, SIBLING].sort(),
    );
  });

  it("adds no redirect when the target has no primary", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated"),
      domain(SIBLING, "manual"),
    ]);

    expect(routing.redirects).toEqual([]);
    expect([...routing.serve].sort()).toEqual(
      [production.hostname, GENERATED, SIBLING].sort(),
    );
  });

  it("adds no implicit redirect when the manual primary itself redirects", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated"),
      domain(PRIMARY, "manual", { isPrimary: true, redirectTo: SIBLING }),
      domain(SIBLING, "manual"),
    ]);

    expect(routing.redirects).toEqual([{ hostname: PRIMARY, to: SIBLING }]);
    expect(routing.serve).toContain(GENERATED);
  });

  it("keeps an explicit redirect on a generated name as given", () => {
    const routing = planRouting(production, [
      domain(GENERATED, "generated", { redirectTo: SIBLING }),
      domain(PRIMARY, "manual", { isPrimary: true }),
      domain(SIBLING, "manual"),
    ]);

    expect(
      routing.redirects.filter((redirect) => redirect.hostname === GENERATED),
    ).toEqual([{ hostname: GENERATED, to: SIBLING }]);
    expect(routing.serve).not.toContain(GENERATED);
  });
});

describe("deploymentUrl", () => {
  const OWN = "web-a1b2c3.denizlg24.com";
  const PRIMARY = "shop.example.com";
  const ENVIRONMENT = "web-staging-zz9x8w.denizlg24.com";

  it("uses the deployment's own hostname when it has its own DNS record", () => {
    expect(
      deploymentUrl(
        { kind: "production", hostname: OWN, dnsRecordId: "record-1" },
        { primaryHostname: PRIMARY },
      ),
    ).toBe(`https://${OWN}`);
  });

  it("uses an environment deployment's own record over the environment hostname", () => {
    expect(
      deploymentUrl(
        { kind: "environment", hostname: OWN, dnsRecordId: "record-1" },
        { environmentHostname: ENVIRONMENT },
      ),
    ).toBe(`https://${OWN}`);
  });

  it("sends a production deployment without a record to the target's primary", () => {
    expect(
      deploymentUrl(
        { kind: "production", hostname: OWN, dnsRecordId: null },
        { primaryHostname: PRIMARY },
      ),
    ).toBe(`https://${PRIMARY}`);
  });

  it("falls back to its own hostname for production when the target has no primary", () => {
    expect(
      deploymentUrl(
        { kind: "production", hostname: OWN, dnsRecordId: null },
        { primaryHostname: null },
      ),
    ).toBe(`https://${OWN}`);
    expect(
      deploymentUrl(
        { kind: "production", hostname: OWN, dnsRecordId: null },
        {},
      ),
    ).toBe(`https://${OWN}`);
  });

  it("never sends production to an environment hostname", () => {
    expect(
      deploymentUrl(
        { kind: "production", hostname: OWN, dnsRecordId: null },
        { primaryHostname: null, environmentHostname: ENVIRONMENT },
      ),
    ).toBe(`https://${OWN}`);
  });

  it("sends an environment deployment without a record to its environment hostname, not the primary", () => {
    expect(
      deploymentUrl(
        { kind: "environment", hostname: OWN, dnsRecordId: null },
        { primaryHostname: PRIMARY, environmentHostname: ENVIRONMENT },
      ),
    ).toBe(`https://${ENVIRONMENT}`);
  });

  it("falls back to its own hostname for an environment without a hostname", () => {
    expect(
      deploymentUrl(
        { kind: "environment", hostname: OWN, dnsRecordId: null },
        { primaryHostname: PRIMARY, environmentHostname: null },
      ),
    ).toBe(`https://${OWN}`);
  });

  it("never sends a preview to the target's primary", () => {
    expect(
      deploymentUrl(
        { kind: "preview", hostname: OWN, dnsRecordId: null },
        { primaryHostname: PRIMARY },
      ),
    ).toBe(`https://${OWN}`);
  });
});
