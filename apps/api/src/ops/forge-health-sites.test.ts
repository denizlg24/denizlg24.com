import { describe, expect, it } from "bun:test";
import { forgeHealthSiteListSchema } from "@repo/schemas/cloud";

import {
  buildForgeHealthSites,
  type SiteDomainRow,
  type SiteSlotRow,
} from "./forge-health-sites";

function slot(overrides: Partial<SiteSlotRow> = {}): SiteSlotRow {
  return {
    targetId: "target-web",
    targetName: "web",
    deploymentHostname: "web-3f9a.forge.denizlg24.com",
    healthPath: "/api/health",
    port: 4301,
    ...overrides,
  };
}

function domain(overrides: Partial<SiteDomainRow> = {}): SiteDomainRow {
  return {
    targetId: "target-web",
    hostname: "denizlg24.com",
    isPrimary: true,
    redirectTo: null,
    ...overrides,
  };
}

describe("buildForgeHealthSites", () => {
  it("lists a slot under its primary domain with the loopback container URL", () => {
    expect(buildForgeHealthSites([slot()], [domain()])).toEqual([
      {
        name: "denizlg24.com",
        hostname: "denizlg24.com",
        healthPath: "/api/health",
        containerUrl: "http://127.0.0.1:4301/api/health",
      },
    ]);
  });

  it("builds the container URL from the slot's port and health path", () => {
    const [site] = buildForgeHealthSites(
      [slot({ port: 5123, healthPath: "/healthz" })],
      [domain()],
    );
    expect(site?.containerUrl).toBe("http://127.0.0.1:5123/healthz");
  });

  it("falls back to the deployment's hostname without a primary domain", () => {
    const [site] = buildForgeHealthSites(
      [slot()],
      [domain({ hostname: "www.denizlg24.com", isPrimary: false })],
    );
    expect(site?.hostname).toBe("web-3f9a.forge.denizlg24.com");
  });

  it("falls back to the deployment's hostname without any domain", () => {
    const [site] = buildForgeHealthSites([slot()], []);
    expect(site?.hostname).toBe("web-3f9a.forge.denizlg24.com");
  });

  it("skips a primary domain that is a redirect", () => {
    const [site] = buildForgeHealthSites(
      [slot()],
      [
        domain({
          redirectTo: "https://denizlg24.com",
          hostname: "old.denizlg24.com",
        }),
      ],
    );
    expect(site?.hostname).toBe("web-3f9a.forge.denizlg24.com");
  });

  it("picks the primary domain among several", () => {
    const [site] = buildForgeHealthSites(
      [slot()],
      [
        domain({ hostname: "www.denizlg24.com", isPrimary: false }),
        domain({ hostname: "denizlg24.com", isPrimary: true }),
        domain({
          hostname: "deniz.dev",
          isPrimary: false,
          redirectTo: "https://denizlg24.com",
        }),
      ],
    );
    expect(site?.hostname).toBe("denizlg24.com");
  });

  it("ignores another target's primary domain", () => {
    const [site] = buildForgeHealthSites(
      [slot()],
      [domain({ targetId: "target-auth", hostname: "auth.denizlg24.com" })],
    );
    expect(site?.hostname).toBe("web-3f9a.forge.denizlg24.com");
  });

  it("lists only the newest slot of a target", () => {
    const sites = buildForgeHealthSites(
      [
        slot({ port: 4400, deploymentHostname: "web-new.forge.denizlg24.com" }),
        slot({ port: 4301, deploymentHostname: "web-old.forge.denizlg24.com" }),
      ],
      [domain()],
    );
    expect(sites).toEqual([
      {
        name: "denizlg24.com",
        hostname: "denizlg24.com",
        healthPath: "/api/health",
        containerUrl: "http://127.0.0.1:4400/api/health",
      },
    ]);
  });

  it("lists one site per target", () => {
    const sites = buildForgeHealthSites(
      [
        slot(),
        slot({
          targetId: "target-auth",
          targetName: "auth",
          deploymentHostname: "auth-77aa.forge.denizlg24.com",
          healthPath: "/healthz",
          port: 4302,
        }),
      ],
      [
        domain(),
        domain({ targetId: "target-auth", hostname: "auth.denizlg24.com" }),
      ],
    );
    expect(
      sites.map((site) => [site.hostname, site.containerUrl]).sort(),
    ).toEqual(
      [
        ["auth.denizlg24.com", "http://127.0.0.1:4302/healthz"],
        ["denizlg24.com", "http://127.0.0.1:4301/api/health"],
      ].sort(),
    );
    expect(forgeHealthSiteListSchema.safeParse({ sites }).success).toBe(true);
  });

  it("names a site after its primary domain", () => {
    const [site] = buildForgeHealthSites([slot()], [domain()]);
    expect(site?.name).toBe("denizlg24.com");
  });

  it("names a site without a primary domain after its target, not the deployment", () => {
    const [site] = buildForgeHealthSites([slot()], []);
    expect(site?.name).toBe("web");
    expect(site?.hostname).toBe("web-3f9a.forge.denizlg24.com");
  });

  it("keeps the name stable across a rollover to a new deployment", () => {
    const [before] = buildForgeHealthSites([slot()], []);
    const [after] = buildForgeHealthSites(
      [
        slot({
          deploymentHostname: "web-81bc.forge.denizlg24.com",
          port: 4400,
        }),
      ],
      [],
    );
    expect(after?.name).toBe(before?.name ?? "");
  });

  it("names a site whose primary domain is a redirect after its target", () => {
    const [site] = buildForgeHealthSites(
      [slot()],
      [
        domain({
          hostname: "old.denizlg24.com",
          redirectTo: "https://denizlg24.com",
        }),
      ],
    );
    expect(site?.name).toBe("web");
  });

  it("sorts the sites by name", () => {
    const sites = buildForgeHealthSites(
      [
        slot({ targetId: "t-storage", targetName: "storage", port: 4303 }),
        slot({ targetId: "t-web", targetName: "web", port: 4301 }),
        slot({ targetId: "t-auth", targetName: "auth", port: 4302 }),
        slot({ targetId: "t-api", targetName: "zeta-worker", port: 4304 }),
      ],
      [
        domain({ targetId: "t-web", hostname: "denizlg24.com" }),
        domain({ targetId: "t-auth", hostname: "auth.denizlg24.com" }),
        domain({ targetId: "t-storage", hostname: "storage.denizlg24.com" }),
      ],
    );
    expect(sites.map((site) => site.name)).toEqual([
      "auth.denizlg24.com",
      "denizlg24.com",
      "storage.denizlg24.com",
      "zeta-worker",
    ]);
  });

  it("lists nothing for no slots", () => {
    expect(buildForgeHealthSites([], [domain()])).toEqual([]);
  });
});
