import { describe, expect, it } from "bun:test";
import {
  FORGE_PUBLIC_ENDPOINTS,
  type ForgeDnsAnswer,
  type ForgeEdgeRoute,
  type ForgeHardwareTool,
  type ForgeListener,
  type ForgeNetworkLink,
  type ForgeNetworkOverview,
  type ForgeNetworkSnapshot,
  type ForgeTailnet,
  type ForgeTailnetPeer,
  type ForgeTunnel,
  type ForgeUpnpMapping,
} from "@repo/schemas/cloud";

import {
  dnsAnswerState,
  type FindingTone,
  formatEndpoint,
  formatLease,
  isCloudflareAddress,
  isServerPeer,
  type NetworkFinding,
  networkFindings,
  peerPath,
  publicEndpointRows,
  routeDisplayHost,
  routeErrorShare,
  routeTraffic,
  tunnelHealth,
} from "./network";

const PUBLIC = "203.0.113.7";
const HOST_LAN = "192.168.1.50";

function tunnel(overrides: Partial<ForgeTunnel> = {}): ForgeTunnel {
  return {
    unit: "cloudflared.service",
    state: "active",
    subState: "running",
    since: null,
    restarts: 0,
    metricsAddress: null,
    connections: 4,
    edgeLocations: [],
    requests: null,
    requestErrors: null,
    ...overrides,
  };
}

function aAnswer(name: string, values: string[]): ForgeDnsAnswer {
  return { name, type: "A", values };
}

function mapping(
  port: number,
  overrides: Partial<ForgeUpnpMapping> = {},
): ForgeUpnpMapping {
  return {
    protocol: "tcp",
    externalPort: port,
    internalAddress: HOST_LAN,
    internalPort: port,
    description: null,
    leaseSeconds: 0,
    ...overrides,
  };
}

function listener(
  port: number,
  overrides: Partial<ForgeListener> = {},
): ForgeListener {
  return {
    protocol: "tcp",
    address: "0.0.0.0",
    port,
    exposure: "wildcard",
    process: null,
    pid: null,
    ...overrides,
  };
}

function hostLink(): ForgeNetworkLink {
  return {
    name: "eth0",
    kind: "physical",
    state: "UP",
    mac: null,
    mtu: 1500,
    master: null,
    addresses: [
      { family: "inet", address: HOST_LAN, prefixLength: 24, scope: "global" },
    ],
    rxBytes: 0,
    txBytes: 0,
    rxErrors: 0,
    txErrors: 0,
    rxDropped: 0,
    txDropped: 0,
  };
}

function peer(overrides: Partial<ForgeTailnetPeer> = {}): ForgeTailnetPeer {
  return {
    id: "peer-1",
    hostName: "pi-cloud",
    dnsName: null,
    os: "linux",
    addresses: ["100.64.0.2"],
    online: true,
    lastSeen: null,
    rxBytes: 0,
    txBytes: 0,
    relay: "fra",
    directAddress: null,
    exitNode: false,
    tags: [],
    ...overrides,
  };
}

function tailnet(overrides: Partial<ForgeTailnet> = {}): ForgeTailnet {
  return {
    state: "Running",
    tailnet: "example.ts.net",
    self: null,
    peers: [],
    ...overrides,
  };
}

function tool(overrides: Partial<ForgeHardwareTool> = {}): ForgeHardwareTool {
  return { name: "ip", state: "ok", exitCode: 0, ...overrides };
}

function emptySnapshot(
  overrides: Partial<ForgeNetworkSnapshot> = {},
): ForgeNetworkSnapshot {
  return {
    collectedAt: null,
    stale: { stale: false, ageSeconds: null, reason: null },
    host: null,
    publicAddress: null,
    links: [],
    listeners: [],
    tailnet: null,
    tunnels: [],
    upnp: null,
    dns: [],
    tools: [],
    ...overrides,
  };
}

/** Every public endpoint resolves home, is forwarded to this host, and is listened on. */
function healthySnapshot(
  overrides: Partial<ForgeNetworkSnapshot> = {},
): ForgeNetworkSnapshot {
  return emptySnapshot({
    collectedAt: "2026-12-19T10:00:00.000Z",
    host: "forge",
    publicAddress: PUBLIC,
    links: [hostLink()],
    listeners: FORGE_PUBLIC_ENDPOINTS.map((e) => listener(e.port)),
    tailnet: tailnet(),
    tunnels: [tunnel()],
    upnp: {
      externalAddress: PUBLIC,
      mappings: FORGE_PUBLIC_ENDPOINTS.map((e) => mapping(e.port)),
    },
    dns: FORGE_PUBLIC_ENDPOINTS.map((e) => aAnswer(e.hostname, [PUBLIC])),
    tools: [tool({ name: "ip" }), tool({ name: "ss" })],
    ...overrides,
  });
}

function route(overrides: Partial<ForgeEdgeRoute> = {}): ForgeEdgeRoute {
  return {
    deploymentId: "dep-1",
    project: "web",
    kind: "production",
    hostnames: ["denizlg24.com"],
    redirectHostnames: [],
    canonical: null,
    upstream: "web:3000",
    requests: 100,
    errors5xx: 0,
    p95Ms: 120,
    ...overrides,
  };
}

function overview(
  overrides: Partial<ForgeNetworkOverview> = {},
): ForgeNetworkOverview {
  return {
    snapshot: healthySnapshot(),
    error: null,
    routes: [],
    routesError: null,
    trafficWindowMinutes: 60,
    ...overrides,
  };
}

function rowFor(snapshot: ForgeNetworkSnapshot, port: number) {
  const row = publicEndpointRows(snapshot).find(
    (r) => r.endpoint.port === port,
  );
  if (!row) throw new Error(`no row for port ${port}`);
  return row;
}

function brief(findings: NetworkFinding[]) {
  return findings.map((f) => ({ tone: f.tone, area: f.area }));
}

describe("formatEndpoint", () => {
  it("brackets an IPv6 loopback host", () => {
    expect(formatEndpoint("::1", 5433)).toBe("[::1]:5433");
  });

  it("brackets a full IPv6 host", () => {
    expect(formatEndpoint("2001:db8::7", 6380)).toBe("[2001:db8::7]:6380");
  });

  it("leaves an IPv4 host plain", () => {
    expect(formatEndpoint("192.168.1.50", 27018)).toBe("192.168.1.50:27018");
  });

  it("leaves a hostname plain", () => {
    expect(formatEndpoint("postgres.denizlg24.com", 5433)).toBe(
      "postgres.denizlg24.com:5433",
    );
  });
});

describe("formatLease", () => {
  it("shows a dash when the lease is unknown", () => {
    expect(formatLease(null)).toBe("—");
  });

  it("shows a zero lease as permanent", () => {
    expect(formatLease(0)).toBe("permanent");
  });

  it("shows sub-minute leases in seconds", () => {
    expect(formatLease(1)).toBe("1s");
    expect(formatLease(30)).toBe("30s");
    expect(formatLease(59)).toBe("59s");
  });

  it("switches to minutes at exactly one minute", () => {
    expect(formatLease(60)).toBe("1m");
  });

  it("shows sub-hour leases in minutes", () => {
    expect(formatLease(120)).toBe("2m");
    expect(formatLease(3540)).toBe("59m");
  });

  it("switches to hours at exactly one hour", () => {
    expect(formatLease(3600)).toBe("1h");
  });

  it("shows long leases in hours", () => {
    expect(formatLease(7200)).toBe("2h");
    expect(formatLease(86400)).toBe("24h");
  });
});

describe("tunnelHealth", () => {
  it("is down when the unit failed", () => {
    expect(tunnelHealth(tunnel({ state: "failed", connections: null }))).toBe(
      "down",
    );
  });

  it("is degraded while the unit is activating", () => {
    expect(
      tunnelHealth(tunnel({ state: "activating", connections: null })),
    ).toBe("degraded");
  });

  it("is degraded while the unit is reloading", () => {
    expect(tunnelHealth(tunnel({ state: "reloading", connections: 4 }))).toBe(
      "degraded",
    );
  });

  it("is idle for an inactive unit", () => {
    expect(tunnelHealth(tunnel({ state: "inactive", connections: null }))).toBe(
      "idle",
    );
  });

  it("is idle for a deactivating unit", () => {
    expect(
      tunnelHealth(tunnel({ state: "deactivating", connections: 4 })),
    ).toBe("idle");
  });

  it("is down when active with no edge connections", () => {
    expect(tunnelHealth(tunnel({ connections: 0 }))).toBe("down");
  });

  it("is degraded when active with one to three connections", () => {
    expect(tunnelHealth(tunnel({ connections: 1 }))).toBe("degraded");
    expect(tunnelHealth(tunnel({ connections: 2 }))).toBe("degraded");
    expect(tunnelHealth(tunnel({ connections: 3 }))).toBe("degraded");
  });

  it("is healthy when active with four or more connections", () => {
    expect(tunnelHealth(tunnel({ connections: 4 }))).toBe("healthy");
    expect(tunnelHealth(tunnel({ connections: 8 }))).toBe("healthy");
  });

  it("is healthy when active with an unknown connection count", () => {
    expect(tunnelHealth(tunnel({ connections: null }))).toBe("healthy");
  });
});

describe("isCloudflareAddress", () => {
  it("accepts addresses inside the common proxy ranges", () => {
    expect(isCloudflareAddress("104.21.32.1")).toBe(true);
    expect(isCloudflareAddress("172.67.140.2")).toBe(true);
  });

  it("accepts one address from each published IPv4 range", () => {
    const samples = [
      "173.245.48.1", // 173.245.48.0/20
      "103.21.244.1", // 103.21.244.0/22
      "103.22.200.1", // 103.22.200.0/22
      "103.31.4.1", // 103.31.4.0/22
      "141.101.64.1", // 141.101.64.0/18
      "108.162.192.1", // 108.162.192.0/18
      "190.93.240.1", // 190.93.240.0/20
      "188.114.96.1", // 188.114.96.0/20
      "197.234.240.1", // 197.234.240.0/22
      "198.41.128.1", // 198.41.128.0/17
      "162.158.0.1", // 162.158.0.0/15
      "104.16.0.1", // 104.16.0.0/13
      "104.24.0.1", // 104.24.0.0/14
      "172.64.0.1", // 172.64.0.0/13
      "131.0.72.1", // 131.0.72.0/22
    ];
    for (const ip of samples) {
      expect({ ip, cf: isCloudflareAddress(ip) }).toEqual({ ip, cf: true });
    }
  });

  it("includes both ends of a range", () => {
    expect(isCloudflareAddress("104.16.0.0")).toBe(true);
    expect(isCloudflareAddress("104.23.255.255")).toBe(true);
    expect(isCloudflareAddress("172.64.0.0")).toBe(true);
    expect(isCloudflareAddress("172.71.255.255")).toBe(true);
    expect(isCloudflareAddress("162.159.255.255")).toBe(true);
  });

  it("rejects addresses just outside a range", () => {
    expect(isCloudflareAddress("104.15.255.255")).toBe(false);
    expect(isCloudflareAddress("104.28.0.0")).toBe(false);
    expect(isCloudflareAddress("172.63.255.255")).toBe(false);
    expect(isCloudflareAddress("172.72.0.0")).toBe(false);
    expect(isCloudflareAddress("162.157.255.255")).toBe(false);
    expect(isCloudflareAddress("162.160.0.0")).toBe(false);
    expect(isCloudflareAddress("173.245.64.0")).toBe(false);
  });

  it("rejects ordinary public and private addresses", () => {
    expect(isCloudflareAddress(PUBLIC)).toBe(false);
    expect(isCloudflareAddress("8.8.8.8")).toBe(false);
    expect(isCloudflareAddress(HOST_LAN)).toBe(false);
    expect(isCloudflareAddress("127.0.0.1")).toBe(false);
  });

  it("rejects malformed input", () => {
    for (const bad of [
      "",
      "not-an-ip",
      "104.21.1",
      "104.21.1.1.1",
      "104.21.1.256",
      "104.21.-1.1",
      "104.21.a.1",
      "104..21.1",
    ]) {
      expect({ bad, cf: isCloudflareAddress(bad) }).toEqual({
        bad,
        cf: false,
      });
    }
  });

  it("rejects IPv6 addresses, Cloudflare's included", () => {
    expect(isCloudflareAddress("::1")).toBe(false);
    expect(isCloudflareAddress("2606:4700::6810:1501")).toBe(false);
  });
});

describe("dnsAnswerState", () => {
  it("is empty when the name resolved to nothing", () => {
    expect(dnsAnswerState(aAnswer("x.denizlg24.com", []), PUBLIC)).toBe(
      "empty",
    );
  });

  it("is empty for a non-A record with no values", () => {
    expect(
      dnsAnswerState({ name: "x", type: "CNAME", values: [] }, PUBLIC),
    ).toBe("empty");
  });

  it("is resolved for a non-A record with values", () => {
    expect(
      dnsAnswerState(
        { name: "x", type: "CNAME", values: ["forge.denizlg24.com"] },
        PUBLIC,
      ),
    ).toBe("resolved");
    expect(
      dnsAnswerState(
        { name: "x", type: "AAAA", values: ["2001:db8::1"] },
        PUBLIC,
      ),
    ).toBe("resolved");
  });

  it("is resolved for a non-A record even when its value is the public address", () => {
    expect(
      dnsAnswerState({ name: "x", type: "TXT", values: [PUBLIC] }, PUBLIC),
    ).toBe("resolved");
  });

  it("is proxied when every value is a Cloudflare address", () => {
    expect(
      dnsAnswerState(aAnswer("x", ["104.21.32.1", "172.67.140.2"]), PUBLIC),
    ).toBe("proxied");
  });

  it("is proxied even without a known public address", () => {
    expect(dnsAnswerState(aAnswer("x", ["104.21.32.1"]), null)).toBe("proxied");
  });

  it("is resolved when there is no public address to compare against", () => {
    expect(dnsAnswerState(aAnswer("x", ["198.51.100.9"]), null)).toBe(
      "resolved",
    );
  });

  it("is home when every value is the public address", () => {
    expect(dnsAnswerState(aAnswer("x", [PUBLIC]), PUBLIC)).toBe("home");
    expect(dnsAnswerState(aAnswer("x", [PUBLIC, PUBLIC]), PUBLIC)).toBe("home");
  });

  it("drifts when the A record points elsewhere", () => {
    expect(dnsAnswerState(aAnswer("x", ["198.51.100.9"]), PUBLIC)).toBe(
      "drift",
    );
  });

  it("drifts when only some values are the public address", () => {
    expect(dnsAnswerState(aAnswer("x", [PUBLIC, "198.51.100.9"]), PUBLIC)).toBe(
      "drift",
    );
  });

  it("drifts when Cloudflare and home addresses are mixed", () => {
    expect(dnsAnswerState(aAnswer("x", [PUBLIC, "104.21.32.1"]), PUBLIC)).toBe(
      "drift",
    );
  });
});

describe("publicEndpointRows", () => {
  it("returns one row per published endpoint, in order", () => {
    const rows = publicEndpointRows(healthySnapshot());
    expect(rows.map((r) => [r.endpoint.service, r.endpoint.port])).toEqual([
      ["postgres", 5433],
      ["mongodb", 27018],
      ["redis", 6380],
    ]);
  });

  it("marks every endpoint ok when DNS, forwarding and listeners agree", () => {
    const rows = publicEndpointRows(healthySnapshot());
    for (const r of rows) {
      expect({
        port: r.endpoint.port,
        state: r.state,
        problems: r.problems,
      }).toEqual({ port: r.endpoint.port, state: "ok", problems: [] });
    }
  });

  it("reports the resolved values, mapping and listener on an ok row", () => {
    const r = rowFor(healthySnapshot(), 5433);
    expect(r.resolved).toEqual([PUBLIC]);
    expect(r.dnsMatches).toBe(true);
    expect(r.mapping).toEqual(mapping(5433));
    expect(r.mappingToHost).toBe(true);
    expect(r.listener).toEqual(listener(5433));
  });

  it("is unknown for every endpoint when there is no DNS, UPnP or listener data", () => {
    const rows = publicEndpointRows(
      emptySnapshot({ publicAddress: PUBLIC, links: [hostLink()] }),
    );
    expect(rows.map((r) => r.state)).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("leaves the unasked facts null on an unknown row", () => {
    const r = rowFor(emptySnapshot(), 5433);
    expect(r.resolved).toBeNull();
    expect(r.mapping).toBeNull();
    expect(r.mappingToHost).toBeNull();
    expect(r.listener).toBeNull();
  });

  it("is ok with only listener data present", () => {
    const rows = publicEndpointRows(
      emptySnapshot({
        listeners: FORGE_PUBLIC_ENDPOINTS.map((e) => listener(e.port)),
      }),
    );
    expect(rows.map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("is ok with only matching DNS data present", () => {
    const rows = publicEndpointRows(
      emptySnapshot({
        publicAddress: PUBLIC,
        dns: FORGE_PUBLIC_ENDPOINTS.map((e) => aAnswer(e.hostname, [PUBLIC])),
      }),
    );
    expect(rows.map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("is broken when the endpoint's A answer is empty", () => {
    const snap = healthySnapshot({
      dns: [
        aAnswer("postgres.denizlg24.com", []),
        aAnswer("mongodb.denizlg24.com", [PUBLIC]),
        aAnswer("redis.denizlg24.com", [PUBLIC]),
      ],
    });
    const rows = publicEndpointRows(snap);
    expect(rows.map((r) => r.state)).toEqual(["broken", "ok", "ok"]);
    expect(rows[0]?.problems.length).toBeGreaterThan(0);
  });

  it("is broken when UPnP has no mapping for the port", () => {
    const snap = healthySnapshot({
      upnp: {
        externalAddress: PUBLIC,
        mappings: [mapping(27018), mapping(6380)],
      },
    });
    const r = rowFor(snap, 5433);
    expect(r.state).toBe("broken");
    expect(r.problems.length).toBeGreaterThan(0);
    expect(rowFor(snap, 27018).state).toBe("ok");
  });

  it("is broken when UPnP data exists with no mappings at all", () => {
    const rows = publicEndpointRows(
      healthySnapshot({ upnp: { externalAddress: PUBLIC, mappings: [] } }),
    );
    expect(rows.map((r) => r.state)).toEqual(["broken", "broken", "broken"]);
  });

  it("is broken when the only mapping for the port is UDP", () => {
    const snap = healthySnapshot({
      upnp: {
        externalAddress: PUBLIC,
        mappings: [
          mapping(5433, { protocol: "udp" }),
          mapping(27018),
          mapping(6380),
        ],
      },
    });
    expect(rowFor(snap, 5433).state).toBe("broken");
  });

  it("is not broken for a missing mapping when there is no UPnP data", () => {
    const rows = publicEndpointRows(healthySnapshot({ upnp: null }));
    expect(rows.map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("is broken when the mapping forwards to an address this host does not hold", () => {
    const snap = healthySnapshot({
      upnp: {
        externalAddress: PUBLIC,
        mappings: [
          mapping(5433, { internalAddress: "192.168.1.99" }),
          mapping(27018),
          mapping(6380),
        ],
      },
    });
    const r = rowFor(snap, 5433);
    expect(r.state).toBe("broken");
    expect(r.mappingToHost).toBe(false);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it("is broken when the only listener on the port is loopback", () => {
    const snap = healthySnapshot({
      listeners: [
        listener(5433, { address: "127.0.0.1", exposure: "loopback" }),
        listener(27018),
        listener(6380),
      ],
    });
    const r = rowFor(snap, 5433);
    expect(r.state).toBe("broken");
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it("is broken when the only non-loopback listener on the port is UDP", () => {
    const snap = healthySnapshot({
      listeners: [
        listener(5433, { protocol: "udp" }),
        listener(27018),
        listener(6380),
      ],
    });
    expect(rowFor(snap, 5433).state).toBe("broken");
  });

  it("is broken when listeners exist but none is on the port", () => {
    const snap = healthySnapshot({
      listeners: [listener(27018), listener(6380)],
    });
    expect(rowFor(snap, 5433).state).toBe("broken");
  });

  it("accepts a non-loopback listener alongside a loopback one", () => {
    const snap = healthySnapshot({
      listeners: [
        listener(5433, { address: "127.0.0.1", exposure: "loopback" }),
        listener(5433, { address: HOST_LAN, exposure: "lan" }),
        listener(27018),
        listener(6380),
      ],
    });
    expect(rowFor(snap, 5433).state).toBe("ok");
  });

  it("is not broken for a missing listener when there is no listener data", () => {
    const rows = publicEndpointRows(healthySnapshot({ listeners: [] }));
    expect(rows.map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("drifts when the A record is not the public address", () => {
    const snap = healthySnapshot({
      dns: [
        aAnswer("postgres.denizlg24.com", ["198.51.100.9"]),
        aAnswer("mongodb.denizlg24.com", [PUBLIC]),
        aAnswer("redis.denizlg24.com", [PUBLIC]),
      ],
    });
    const r = rowFor(snap, 5433);
    expect(r.state).toBe("drift");
    expect(r.dnsMatches).toBe(false);
    expect(r.problems.length).toBeGreaterThan(0);
    expect(rowFor(snap, 27018).state).toBe("ok");
  });

  it("drifts when the lease has between 1 and 299 seconds left", () => {
    for (const lease of [1, 120, 299]) {
      const snap = healthySnapshot({
        upnp: {
          externalAddress: PUBLIC,
          mappings: [
            mapping(5433, { leaseSeconds: lease }),
            mapping(27018),
            mapping(6380),
          ],
        },
      });
      const r = rowFor(snap, 5433);
      expect({ lease, state: r.state }).toEqual({ lease, state: "drift" });
      expect(r.problems.length).toBeGreaterThan(0);
    }
  });

  it("does not drift for a permanent, long or unknown lease", () => {
    for (const lease of [0, 300, 86400, null]) {
      const snap = healthySnapshot({
        upnp: {
          externalAddress: PUBLIC,
          mappings: [
            mapping(5433, { leaseSeconds: lease }),
            mapping(27018),
            mapping(6380),
          ],
        },
      });
      expect({ lease, state: rowFor(snap, 5433).state }).toEqual({
        lease,
        state: "ok",
      });
    }
  });

  it("reports broken over drift when both apply", () => {
    const snap = healthySnapshot({
      dns: [
        aAnswer("postgres.denizlg24.com", []),
        aAnswer("mongodb.denizlg24.com", [PUBLIC]),
        aAnswer("redis.denizlg24.com", [PUBLIC]),
      ],
      upnp: {
        externalAddress: PUBLIC,
        mappings: [
          mapping(5433, { leaseSeconds: 10 }),
          mapping(27018),
          mapping(6380),
        ],
      },
    });
    expect(rowFor(snap, 5433).state).toBe("broken");
  });
});

describe("routeDisplayHost", () => {
  it("prefers the canonical name", () => {
    expect(
      routeDisplayHost(
        route({
          canonical: "denizlg24.com",
          hostnames: ["www.denizlg24.com", "denizlg24.com"],
        }),
      ),
    ).toBe("denizlg24.com");
  });

  it("skips hostnames carrying a deployment hash segment", () => {
    expect(
      routeDisplayHost(
        route({
          hostnames: ["web-1a2b3c4d.forge.denizlg24.com", "web.denizlg24.com"],
        }),
      ),
    ).toBe("web.denizlg24.com");
  });

  it("falls back to the first hostname when every one carries a hash", () => {
    expect(
      routeDisplayHost(
        route({
          hostnames: [
            "web-1a2b3c4d.forge.denizlg24.com",
            "web-deadbeef.forge.denizlg24.com",
          ],
        }),
      ),
    ).toBe("web-1a2b3c4d.forge.denizlg24.com");
  });

  it("does not treat a non-hex 8-character suffix as a hash", () => {
    expect(
      routeDisplayHost(
        route({
          hostnames: ["web-1a2b3c4d.forge.denizlg24.com", "web-preview.x.com"],
        }),
      ),
    ).toBe("web-preview.x.com");
  });

  it("falls back to the project without hostnames", () => {
    expect(routeDisplayHost(route({ hostnames: [], project: "status" }))).toBe(
      "status",
    );
  });
});

describe("routeErrorShare", () => {
  it("is the share of requests that were 5xx", () => {
    expect(routeErrorShare(route({ requests: 200, errors5xx: 10 }))).toBe(0.05);
  });

  it("is null when the request count is unknown", () => {
    expect(routeErrorShare(route({ requests: null, errors5xx: null }))).toBe(
      null,
    );
  });
});

describe("routeTraffic", () => {
  it("is unknown when the request count is unknown", () => {
    expect(routeTraffic(route({ requests: null, errors5xx: null }))).toBe(
      "unknown",
    );
  });

  it("is idle with zero requests", () => {
    expect(routeTraffic(route({ requests: 0, errors5xx: 0 }))).toBe("idle");
  });

  it("is serving with no errors", () => {
    expect(routeTraffic(route({ requests: 1000, errors5xx: 0 }))).toBe(
      "serving",
    );
  });

  it("is erroring at exactly 20 requests and 5% 5xx", () => {
    expect(routeTraffic(route({ requests: 20, errors5xx: 1 }))).toBe("errors");
  });

  it("is erroring at exactly 5% 5xx on larger volume", () => {
    expect(routeTraffic(route({ requests: 100, errors5xx: 5 }))).toBe("errors");
  });

  it("is serving just under 5% 5xx", () => {
    expect(routeTraffic(route({ requests: 100, errors5xx: 4 }))).toBe(
      "serving",
    );
  });

  it("is serving below 20 requests however many fail", () => {
    expect(routeTraffic(route({ requests: 19, errors5xx: 19 }))).toBe(
      "serving",
    );
  });

  it("is serving when the 5xx count is unknown", () => {
    expect(routeTraffic(route({ requests: 100, errors5xx: null }))).toBe(
      "serving",
    );
  });
});

describe("isServerPeer", () => {
  it("is true with the server tag", () => {
    expect(isServerPeer(peer({ tags: ["tag:server"] }))).toBe(true);
    expect(isServerPeer(peer({ tags: ["tag:ci", "tag:server"] }))).toBe(true);
  });

  it("is false without the server tag", () => {
    expect(isServerPeer(peer({ tags: [] }))).toBe(false);
    expect(isServerPeer(peer({ tags: ["tag:ci"] }))).toBe(false);
    expect(isServerPeer(peer({ tags: ["tag:servers"] }))).toBe(false);
    expect(isServerPeer(peer({ tags: ["server"] }))).toBe(false);
  });

  it("ignores the host name", () => {
    expect(isServerPeer(peer({ hostName: "server", tags: [] }))).toBe(false);
  });
});

describe("peerPath", () => {
  it("is offline when the peer is not online, even with a direct address", () => {
    expect(
      peerPath(peer({ online: false, directAddress: "198.51.100.2:41641" })),
    ).toBe("offline");
  });

  it("is direct when online with a direct address", () => {
    expect(
      peerPath(peer({ online: true, directAddress: "198.51.100.2:41641" })),
    ).toBe("direct");
  });

  it("is relay when online without a direct address", () => {
    expect(peerPath(peer({ online: true, directAddress: null }))).toBe("relay");
  });
});

describe("networkFindings", () => {
  it("finds nothing on a healthy host", () => {
    expect(networkFindings(overview())).toEqual([]);
  });

  it("raises a critical collector finding when the overview has an error", () => {
    const findings = networkFindings(
      overview({ snapshot: null, error: "agent unreachable" }),
    );
    expect(brief(findings)).toEqual([{ tone: "critical", area: "collector" }]);
  });

  it("raises an edge warning when the routes could not be read", () => {
    const findings = networkFindings(overview({ routesError: "caddy down" }));
    expect(brief(findings)).toEqual([{ tone: "warning", area: "edge" }]);
  });

  it("warns about a route serving errors below 20%", () => {
    const findings = networkFindings(
      overview({ routes: [route({ requests: 100, errors5xx: 10 })] }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "edge" }]);
  });

  it("keeps a route just under 20% errors at warning", () => {
    const findings = networkFindings(
      overview({ routes: [route({ requests: 1000, errors5xx: 199 })] }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "edge" }]);
  });

  it("raises a route at 20% errors or more to critical", () => {
    const findings = networkFindings(
      overview({ routes: [route({ requests: 100, errors5xx: 20 })] }),
    );
    expect(brief(findings)).toEqual([{ tone: "critical", area: "edge" }]);
  });

  it("raises one finding per erroring route", () => {
    const findings = networkFindings(
      overview({
        routes: [
          route({
            deploymentId: "a",
            project: "a",
            requests: 100,
            errors5xx: 10,
          }),
          route({
            deploymentId: "b",
            project: "b",
            requests: 100,
            errors5xx: 50,
          }),
        ],
      }),
    );
    expect(findings).toHaveLength(2);
  });

  it("ignores routes that are serving, idle or unknown", () => {
    const findings = networkFindings(
      overview({
        routes: [
          route({ deploymentId: "a", requests: 1000, errors5xx: 1 }),
          route({ deploymentId: "b", requests: 0, errors5xx: 0 }),
          route({ deploymentId: "c", requests: null, errors5xx: null }),
          route({ deploymentId: "d", requests: 10, errors5xx: 10 }),
        ],
      }),
    );
    expect(findings).toEqual([]);
  });

  it("warns about a stale snapshot", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          stale: { stale: true, ageSeconds: 900, reason: "collector stopped" },
        }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "collector" }]);
  });

  it("raises an info finding for each tool that is not ok", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          tools: [
            tool({ name: "ip" }),
            tool({ name: "ss", state: "failed", exitCode: 1 }),
            tool({ name: "upnpc", state: "missing", exitCode: null }),
          ],
        }),
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.tone)).toEqual(["info", "info"]);
  });

  it("raises a critical tunnel finding for a tunnel that is down", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({ tunnels: [tunnel({ connections: 0 })] }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "critical", area: "tunnels" }]);
  });

  it("raises a critical tunnel finding for a failed unit", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({ tunnels: [tunnel({ state: "failed" })] }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "critical", area: "tunnels" }]);
  });

  it("warns about a degraded tunnel", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({ tunnels: [tunnel({ connections: 2 })] }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "tunnels" }]);
  });

  it("says nothing about an idle tunnel", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          tunnels: [tunnel({ state: "inactive", connections: null })],
        }),
      }),
    );
    expect(findings).toEqual([]);
  });

  it("raises a critical finding for each broken endpoint", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          dns: [
            aAnswer("postgres.denizlg24.com", []),
            aAnswer("mongodb.denizlg24.com", [PUBLIC]),
            aAnswer("redis.denizlg24.com", []),
          ],
        }),
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.tone)).toEqual(["critical", "critical"]);
  });

  it("warns in the dns area about an endpoint whose A record drifted", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          dns: [
            aAnswer("postgres.denizlg24.com", ["198.51.100.9"]),
            aAnswer("mongodb.denizlg24.com", [PUBLIC]),
            aAnswer("redis.denizlg24.com", [PUBLIC]),
          ],
        }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "dns" }]);
  });

  it("warns in the ports area about an endpoint whose lease is running out", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          upnp: {
            externalAddress: PUBLIC,
            mappings: [
              mapping(5433),
              mapping(27018, { leaseSeconds: 60 }),
              mapping(6380),
            ],
          },
        }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "warning", area: "ports" }]);
  });

  it("raises a critical tailnet finding when tailscale is not running", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({ tailnet: tailnet({ state: "Stopped" }) }),
      }),
    );
    expect(brief(findings)).toEqual([{ tone: "critical", area: "tailnet" }]);
  });

  it("warns about an offline server peer, since its last sighting", () => {
    const lastSeen = "2026-12-18T22:15:00.000Z";
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          tailnet: tailnet({
            peers: [
              peer({ id: "pi", tags: ["tag:server"], online: false, lastSeen }),
            ],
          }),
        }),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.tone).toBe("warning");
    expect(findings[0]?.since).toBe(lastSeen);
  });

  it("ignores offline peers that are not servers and online servers", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          tailnet: tailnet({
            peers: [
              peer({
                id: "phone",
                tags: [],
                online: false,
                lastSeen: "2026-12-18T22:15:00.000Z",
              }),
              peer({ id: "pi", tags: ["tag:server"], online: true }),
            ],
          }),
        }),
      }),
    );
    expect(findings).toEqual([]);
  });

  it("warns once per protocol and port about an exposed listener", () => {
    const base = healthySnapshot();
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          listeners: [
            ...base.listeners,
            listener(8080, { address: "0.0.0.0" }),
            listener(8080, { address: "::" }),
            listener(8080, { protocol: "udp", address: "0.0.0.0" }),
            listener(9000, { address: PUBLIC, exposure: "public" }),
          ],
        }),
      }),
    );
    expect(findings).toHaveLength(3);
    expect(findings.map((f) => f.tone)).toEqual([
      "warning",
      "warning",
      "warning",
    ]);
  });

  it("allows wildcard listeners on the expected ports", () => {
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          listeners: [
            listener(22),
            listener(41641, { protocol: "udp" }),
            listener(5433),
            listener(27018),
            listener(6380),
          ],
        }),
      }),
    );
    expect(findings).toEqual([]);
  });

  function listenerFindings(...extra: ForgeListener[]): NetworkFinding[] {
    return networkFindings(
      overview({
        snapshot: healthySnapshot({
          listeners: [...healthySnapshot().listeners, ...extra],
        }),
      }),
    );
  }

  it("ignores wildcard udp sockets on outgoing ports 32768 through 60999", () => {
    for (const port of [32768, 45000, 60999]) {
      expect(listenerFindings(listener(port, { protocol: "udp" }))).toEqual([]);
      expect(
        listenerFindings(listener(port, { protocol: "udp", address: "::" })),
      ).toEqual([]);
    }
  });

  it("warns about wildcard udp sockets just outside the outgoing ports", () => {
    for (const port of [32767, 61000]) {
      expect(
        brief(listenerFindings(listener(port, { protocol: "udp" }))),
      ).toEqual([{ tone: "warning", area: "listeners" }]);
    }
  });

  it("warns about wildcard tcp listeners on ports 32768 through 60999", () => {
    for (const port of [32768, 45000, 60999]) {
      expect(brief(listenerFindings(listener(port)))).toEqual([
        { tone: "warning", area: "listeners" },
      ]);
    }
  });

  it("ignores the public ssh website on port 2222", () => {
    expect(
      listenerFindings(listener(2222), listener(2222, { address: "::" })),
    ).toEqual([]);
  });

  it("ignores the public minecraft server on port 10024", () => {
    for (const address of ["0.0.0.0", "::"]) {
      expect(
        listenerFindings(listener(10024, { address, process: "java" })),
      ).toEqual([]);
    }
    expect(
      listenerFindings(
        listener(10024, { process: "java" }),
        listener(10024, { address: "::", process: "java" }),
      ),
    ).toEqual([]);
  });

  it("warns when the minecraft process listens on a neighbouring port", () => {
    for (const port of [10023, 10025]) {
      for (const address of ["0.0.0.0", "::"]) {
        expect(
          brief(
            listenerFindings(
              listener(10024, { address, process: "java" }),
              listener(port, { address, process: "java" }),
            ),
          ),
        ).toEqual([{ tone: "warning", area: "listeners" }]);
      }
    }
  });

  it("warns about any other wildcard tcp port", () => {
    for (const port of [2221, 2223, 3012]) {
      expect(brief(listenerFindings(listener(port)))).toEqual([
        { tone: "warning", area: "listeners" },
      ]);
    }
  });

  it("ignores listeners bound to loopback, bridge, tailnet or LAN", () => {
    const base = healthySnapshot();
    const findings = networkFindings(
      overview({
        snapshot: healthySnapshot({
          listeners: [
            ...base.listeners,
            listener(3000, { address: "127.0.0.1", exposure: "loopback" }),
            listener(3001, { address: "172.18.0.1", exposure: "bridge" }),
            listener(3002, { address: "100.64.0.1", exposure: "tailnet" }),
            listener(3003, { address: HOST_LAN, exposure: "lan" }),
          ],
        }),
      }),
    );
    expect(findings).toEqual([]);
  });

  it("orders findings critical, warning, info, grouped by area within a tone", () => {
    const base = healthySnapshot();
    const findings = networkFindings(
      overview({
        routesError: "caddy down",
        routes: [route({ requests: 100, errors5xx: 50 })],
        snapshot: healthySnapshot({
          stale: { stale: true, ageSeconds: 900, reason: null },
          tools: [tool({ name: "ss", state: "failed", exitCode: 1 })],
          tunnels: [
            tunnel({ unit: "a.service", connections: 0 }),
            tunnel({ unit: "b.service", connections: 2 }),
          ],
          tailnet: tailnet({
            state: "NeedsLogin",
            peers: [
              peer({
                id: "pi",
                tags: ["tag:server"],
                online: false,
                lastSeen: "2026-12-18T22:15:00.000Z",
              }),
            ],
          }),
          dns: [
            aAnswer("postgres.denizlg24.com", []),
            aAnswer("mongodb.denizlg24.com", ["198.51.100.9"]),
            aAnswer("redis.denizlg24.com", [PUBLIC]),
          ],
          listeners: [...base.listeners, listener(8080)],
        }),
      }),
    );

    const rank: Record<FindingTone, number> = {
      critical: 0,
      warning: 1,
      info: 2,
    };
    const ranks = findings.map((f) => rank[f.tone]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    for (const tone of ["critical", "warning", "info"] as const) {
      const areas = findings.filter((f) => f.tone === tone).map((f) => f.area);
      const seen = new Set<string>();
      let previous: string | null = null;
      for (const area of areas) {
        if (area !== previous) {
          expect({ tone, area, repeated: seen.has(area) }).toEqual({
            tone,
            area,
            repeated: false,
          });
          seen.add(area);
          previous = area;
        }
      }
    }

    const count = (tone: FindingTone) =>
      findings.filter((f) => f.tone === tone).length;
    // critical: route ≥20%, tunnel down, tailnet not running, postgres broken
    expect(count("critical")).toBe(4);
    // warning: routesError, stale, tunnel degraded, server offline, mongodb dns drift, listener 8080
    expect(count("warning")).toBe(6);
    // info: one failed tool
    expect(count("info")).toBe(1);

    expect(new Set(findings.map((f) => f.id)).size).toBe(findings.length);
  });
});
