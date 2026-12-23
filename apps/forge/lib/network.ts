import {
  FORGE_PUBLIC_ENDPOINTS,
  type ForgeDnsAnswer,
  type ForgeEdgeRoute,
  type ForgeListener,
  type ForgeNetworkOverview,
  type ForgeNetworkSnapshot,
  type ForgePublicEndpoint,
  type ForgeTailnetPeer,
  type ForgeTunnel,
  type ForgeUpnpMapping,
} from "@repo/schemas/cloud";

/** cloudflared registers four connections to the edge when it is healthy. */
export const TUNNEL_CONNECTIONS = 4;
/** A UPnP lease the renewal timer should have refreshed well before this. */
export const LEASE_WARN_SECONDS = 300;
/** A route's 5xx share worth a look, once it has served enough to mean it. */
export const ROUTE_ERROR_SHARE = 0.05;
export const ROUTE_ERROR_MIN_REQUESTS = 20;
/**
 * Ports expected to listen on every interface: ssh, the ssh website
 * (the router forwards 22 to it), Minecraft (mc.denizlg24.com) and
 * tailscaled's WireGuard.
 */
export const WILDCARD_EXPECTED_PORTS: ReadonlySet<number> = new Set([
  22,
  2222,
  41641,
  ...FORGE_PUBLIC_ENDPOINTS.map((endpoint) => endpoint.port),
  10024,
]);

/**
 * Linux's `ip_local_port_range`. An unconnected UDP socket up here is a client
 * waiting for its answers (cloudflared holds one per QUIC connection), and `ss`
 * lists it exactly like a server.
 */
const EPHEMERAL_PORT_MIN = 32_768;
const EPHEMERAL_PORT_MAX = 60_999;

function isOutboundSocket(listener: ForgeListener): boolean {
  return (
    listener.protocol === "udp" &&
    listener.port >= EPHEMERAL_PORT_MIN &&
    listener.port <= EPHEMERAL_PORT_MAX
  );
}

export type FindingTone = "critical" | "warning" | "info";
export type FindingArea =
  | "collector"
  | "edge"
  | "tunnels"
  | "ports"
  | "dns"
  | "tailnet"
  | "listeners";

export interface NetworkFinding {
  id: string;
  tone: FindingTone;
  area: FindingArea;
  title: string;
  detail: string | null;
  /** When the condition was last known good, for findings that have one. */
  since?: string | null;
}

/** `host:port`, with IPv6 hosts bracketed so the port reads unambiguously. */
export function formatEndpoint(address: string, port: number): string {
  return address.includes(":") ? `[${address}]:${port}` : `${address}:${port}`;
}

export function formatLease(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds === 0) return "permanent";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3_600)}h`;
}

/** Cloudflare's published IPv4 ranges: what a proxied name resolves to. */
const CLOUDFLARE_V4 = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
] as const;

function ipv4ToNumber(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255 || part === "") {
      return null;
    }
    value = value * 256 + octet;
  }
  return value;
}

export function isCloudflareAddress(address: string): boolean {
  const value = ipv4ToNumber(address);
  if (value === null) return false;
  return CLOUDFLARE_V4.some((cidr) => {
    const [base = "", bits = "32"] = cidr.split("/");
    const start = ipv4ToNumber(base) ?? -1;
    const size = 2 ** (32 - Number(bits));
    return value >= start && value < start + size;
  });
}

export type DnsAnswerState =
  | "home"
  | "proxied"
  | "drift"
  | "empty"
  | "resolved";

/**
 * An A record either points home (the public address), at Cloudflare's edge
 * (a proxied app name), or somewhere else, which for this zone is drift.
 */
export function dnsAnswerState(
  answer: ForgeDnsAnswer,
  publicAddress: string | null,
): DnsAnswerState {
  if (answer.values.length === 0) return "empty";
  if (answer.type !== "A") return "resolved";
  if (answer.values.every(isCloudflareAddress)) return "proxied";
  if (publicAddress === null) return "resolved";
  return answer.values.every((value) => value === publicAddress)
    ? "home"
    : "drift";
}

export type TunnelHealth = "healthy" | "degraded" | "down" | "idle";

/** An inactive unit is idle, not down: the DR tunnel only runs during a recovery. */
export function tunnelHealth(tunnel: ForgeTunnel): TunnelHealth {
  if (tunnel.state === "failed") return "down";
  if (tunnel.state !== "active") {
    return tunnel.state === "activating" || tunnel.state === "reloading"
      ? "degraded"
      : "idle";
  }
  if (tunnel.connections === 0) return "down";
  if (tunnel.connections !== null && tunnel.connections < TUNNEL_CONNECTIONS) {
    return "degraded";
  }
  return "healthy";
}

export type EndpointState = "ok" | "drift" | "broken" | "unknown";

export interface PublicEndpointRow {
  endpoint: ForgePublicEndpoint;
  /** What the public resolver answered for the name; null when it was not asked. */
  resolved: string[] | null;
  dnsMatches: boolean | null;
  mapping: ForgeUpnpMapping | null;
  /** The mapping forwards to an address this host holds. */
  mappingToHost: boolean | null;
  listener: ForgeListener | null;
  state: EndpointState;
  problems: string[];
}

function hostAddresses(snapshot: ForgeNetworkSnapshot): Set<string> {
  return new Set(
    snapshot.links.flatMap((link) =>
      link.addresses.map((address) => address.address),
    ),
  );
}

/**
 * Whether each published database port can actually be reached: its name
 * resolves to the public address, the router forwards the port to this host,
 * and something here listens on it beyond loopback.
 */
export function publicEndpointRows(
  snapshot: ForgeNetworkSnapshot,
): PublicEndpointRow[] {
  const addresses = hostAddresses(snapshot);
  return FORGE_PUBLIC_ENDPOINTS.map((endpoint) => {
    const answer = snapshot.dns.find(
      (entry) => entry.name === endpoint.hostname && entry.type === "A",
    );
    const resolved = answer ? answer.values : null;
    const dnsMatches =
      resolved === null || snapshot.publicAddress === null
        ? null
        : resolved.length > 0 &&
          resolved.every((value) => value === snapshot.publicAddress);
    const mapping =
      snapshot.upnp?.mappings.find(
        (entry) =>
          entry.protocol === "tcp" && entry.externalPort === endpoint.port,
      ) ?? null;
    const mappingToHost = mapping
      ? addresses.has(mapping.internalAddress)
      : null;
    const listener =
      snapshot.listeners.find(
        (entry) =>
          entry.protocol === "tcp" &&
          entry.port === endpoint.port &&
          entry.exposure !== "loopback",
      ) ?? null;

    const problems: string[] = [];
    let broken = false;
    if (resolved !== null && resolved.length === 0) {
      problems.push(`${endpoint.hostname} does not resolve`);
      broken = true;
    } else if (dnsMatches === false) {
      problems.push(
        `${endpoint.hostname} → ${resolved?.join(", ")}, host is ${snapshot.publicAddress}`,
      );
    }
    if (snapshot.upnp !== null) {
      if (!mapping) {
        problems.push(`port ${endpoint.port} is not forwarded`);
        broken = true;
      } else if (mappingToHost === false) {
        problems.push(
          `port ${endpoint.port} forwards to ${mapping.internalAddress}`,
        );
        broken = true;
      } else if (
        mapping.leaseSeconds !== null &&
        mapping.leaseSeconds > 0 &&
        mapping.leaseSeconds < LEASE_WARN_SECONDS
      ) {
        problems.push(`lease ends in ${formatLease(mapping.leaseSeconds)}`);
      }
    }
    if (snapshot.listeners.length > 0 && !listener) {
      problems.push(`nothing listens on ${endpoint.port}`);
      broken = true;
    }

    const known =
      resolved !== null ||
      snapshot.upnp !== null ||
      snapshot.listeners.length > 0;
    const state: EndpointState = broken
      ? "broken"
      : problems.length > 0
        ? "drift"
        : known
          ? "ok"
          : "unknown";
    return {
      endpoint,
      resolved,
      dnsMatches,
      mapping,
      mappingToHost,
      listener,
      state,
      problems,
    };
  });
}

/** Forge's generated per-deployment names carry an 8-hex-digit suffix. */
const GENERATED_HOST = /-[0-9a-f]{8}\./;

/** The name a person knows a route by: its canonical, else a non-generated one. */
export function routeDisplayHost(route: ForgeEdgeRoute): string {
  return (
    route.canonical ??
    route.hostnames.find((hostname) => !GENERATED_HOST.test(hostname)) ??
    route.hostnames[0] ??
    route.project
  );
}

export function routeErrorShare(route: ForgeEdgeRoute): number | null {
  if (route.requests === null || route.errors5xx === null) return null;
  if (route.requests === 0) return 0;
  return route.errors5xx / route.requests;
}

export type RouteTraffic = "errors" | "serving" | "idle" | "unknown";

export function routeTraffic(route: ForgeEdgeRoute): RouteTraffic {
  if (route.requests === null) return "unknown";
  if (route.requests === 0) return "idle";
  const share = routeErrorShare(route) ?? 0;
  return route.requests >= ROUTE_ERROR_MIN_REQUESTS &&
    share >= ROUTE_ERROR_SHARE
    ? "errors"
    : "serving";
}

/** A peer worth chasing when it drops: a server, not a phone that went to sleep. */
export function isServerPeer(peer: ForgeTailnetPeer): boolean {
  return peer.tags.some((tag) => tag === "tag:server");
}

export function peerPath(
  peer: ForgeTailnetPeer,
): "direct" | "relay" | "offline" {
  if (!peer.online) return "offline";
  return peer.directAddress ? "direct" : "relay";
}

const TONE_ORDER: Record<FindingTone, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

/** Everything on the page that wants attention, worst first. */
export function networkFindings(
  overview: ForgeNetworkOverview,
): NetworkFinding[] {
  const findings: NetworkFinding[] = [];
  const snapshot = overview.snapshot;

  if (overview.error) {
    findings.push({
      id: "collector:error",
      tone: "critical",
      area: "collector",
      title: "No network snapshot",
      detail: overview.error,
    });
  }
  if (overview.routesError) {
    findings.push({
      id: "edge:error",
      tone: "warning",
      area: "edge",
      title: "Routing table unavailable",
      detail: overview.routesError,
    });
  }

  for (const route of overview.routes) {
    if (routeTraffic(route) !== "errors") continue;
    const share = routeErrorShare(route) ?? 0;
    findings.push({
      id: `edge:${route.deploymentId}`,
      tone: share >= 0.2 ? "critical" : "warning",
      area: "edge",
      title: `${routeDisplayHost(route)} answers ${Math.round(share * 100)}% 5xx`,
      detail: `${route.errors5xx} of ${route.requests} requests in ${overview.trafficWindowMinutes}m`,
    });
  }

  if (!snapshot) return sortFindings(findings);

  if (snapshot.stale.stale) {
    findings.push({
      id: "collector:stale",
      tone: "warning",
      area: "collector",
      title: "Network collector is stale",
      detail: snapshot.stale.reason,
    });
  }
  for (const tool of snapshot.tools) {
    if (tool.state === "ok") continue;
    findings.push({
      id: `collector:${tool.name}`,
      tone: "info",
      area: "collector",
      title:
        tool.state === "missing"
          ? `${tool.name} is not installed`
          : `${tool.name} exited ${tool.exitCode ?? "abnormally"}`,
      detail: null,
    });
  }

  for (const tunnel of snapshot.tunnels) {
    const health = tunnelHealth(tunnel);
    if (health === "down") {
      findings.push({
        id: `tunnels:${tunnel.unit}`,
        tone: "critical",
        area: "tunnels",
        title: `${tunnel.unit} is down`,
        detail:
          tunnel.state === "failed" ? "unit failed" : "no edge connections",
      });
    } else if (health === "degraded") {
      findings.push({
        id: `tunnels:${tunnel.unit}`,
        tone: "warning",
        area: "tunnels",
        title:
          tunnel.connections !== null
            ? `${tunnel.unit} holds ${tunnel.connections}/${TUNNEL_CONNECTIONS} edge connections`
            : `${tunnel.unit} is ${tunnel.state}`,
        detail: tunnel.restarts > 0 ? `${tunnel.restarts} restarts` : null,
      });
    }
  }

  for (const row of publicEndpointRows(snapshot)) {
    if (row.state !== "broken" && row.state !== "drift") continue;
    findings.push({
      id: `ports:${row.endpoint.service}`,
      tone: row.state === "broken" ? "critical" : "warning",
      area: row.dnsMatches === false && row.state === "drift" ? "dns" : "ports",
      title: `${row.endpoint.service} :${row.endpoint.port}`,
      detail: row.problems.join(" · "),
    });
  }

  const tailnet = snapshot.tailnet;
  if (tailnet && tailnet.state !== "Running") {
    findings.push({
      id: "tailnet:state",
      tone: "critical",
      area: "tailnet",
      title: `Tailscale is ${tailnet.state}`,
      detail: null,
    });
  }
  for (const peer of tailnet?.peers ?? []) {
    if (peer.online || !isServerPeer(peer)) continue;
    findings.push({
      id: `tailnet:${peer.id}`,
      tone: "warning",
      area: "tailnet",
      title: `${peer.hostName} is offline`,
      detail: peer.addresses[0] ?? null,
      since: peer.lastSeen,
    });
  }

  const wildcard = new Map<string, ForgeListener>();
  for (const listener of snapshot.listeners) {
    if (
      (listener.exposure === "wildcard" || listener.exposure === "public") &&
      !WILDCARD_EXPECTED_PORTS.has(listener.port) &&
      !isOutboundSocket(listener)
    ) {
      wildcard.set(`${listener.protocol}:${listener.port}`, listener);
    }
  }
  for (const listener of wildcard.values()) {
    findings.push({
      id: `listeners:${listener.protocol}:${listener.port}`,
      tone: "warning",
      area: "listeners",
      title: `${listener.process ?? "Unknown process"} listens on every interface`,
      detail: `${listener.protocol} ${formatEndpoint(listener.address, listener.port)}`,
    });
  }

  return sortFindings(findings);
}

function sortFindings(findings: NetworkFinding[]): NetworkFinding[] {
  return findings.sort(
    (a, b) =>
      TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || a.area.localeCompare(b.area),
  );
}
