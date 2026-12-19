import { z } from "zod";

import { cloudDateTimeSchema } from "./common";
import { deploymentKindSchema } from "./deploy";
import {
  forgeHardwareStaleSchema,
  forgeHardwareToolSchema,
} from "./forge-hardware";

/**
 * The Forge host's network: the edge routes, tunnels, public ports, DNS and the
 * tailnet.
 *
 * Everything but the routes comes from a root collector that writes raw tool
 * output for the unprivileged agent, as the hardware inventory does; every field
 * a host might not be able to supply is nullable with a default so an older
 * agent's snapshot still parses.
 */

/**
 * The directly published database ports and the names their consumers dial.
 * The router forwards them by UPnP and home DDNS points the names at the
 * public address, so all three facts have to agree for a consumer to connect.
 */
export const FORGE_PUBLIC_ENDPOINTS = [
  { service: "postgres", hostname: "postgres.denizlg24.com", port: 5433 },
  { service: "mongodb", hostname: "mongodb.denizlg24.com", port: 27018 },
  { service: "redis", hostname: "redis.denizlg24.com", port: 6380 },
] as const;
export type ForgePublicEndpoint = (typeof FORGE_PUBLIC_ENDPOINTS)[number];

export const FORGE_LINK_KINDS = [
  "physical",
  "bridge",
  "veth",
  "tunnel",
  "loopback",
  "virtual",
] as const;
export const forgeLinkKindSchema = z.enum(FORGE_LINK_KINDS);
export type ForgeLinkKind = z.infer<typeof forgeLinkKindSchema>;

export const forgeLinkAddressSchema = z.object({
  family: z.enum(["inet", "inet6"]),
  address: z.string(),
  prefixLength: z.number().int().nonnegative(),
  scope: z.string().nullable().default(null),
});
export type ForgeLinkAddress = z.infer<typeof forgeLinkAddressSchema>;

export const forgeNetworkLinkSchema = z.object({
  name: z.string(),
  kind: forgeLinkKindSchema,
  /** The kernel's operstate as `ip` prints it: UP, DOWN, UNKNOWN, LOWERLAYERDOWN. */
  state: z.string(),
  mac: z.string().nullable().default(null),
  mtu: z.number().int().nullable().default(null),
  /** The bridge a veth or port is enslaved to. */
  master: z.string().nullable().default(null),
  addresses: z.array(forgeLinkAddressSchema).default([]),
  rxBytes: z.number().nonnegative().default(0),
  txBytes: z.number().nonnegative().default(0),
  rxErrors: z.number().nonnegative().default(0),
  txErrors: z.number().nonnegative().default(0),
  rxDropped: z.number().nonnegative().default(0),
  txDropped: z.number().nonnegative().default(0),
});
export type ForgeNetworkLink = z.infer<typeof forgeNetworkLinkSchema>;

/**
 * Who can reach a listening socket, read off the address it is bound to.
 * `wildcard` is every interface, the LAN and any forwarded port included.
 */
export const FORGE_LISTENER_EXPOSURES = [
  "loopback",
  "bridge",
  "tailnet",
  "lan",
  "wildcard",
  "public",
] as const;
export const forgeListenerExposureSchema = z.enum(FORGE_LISTENER_EXPOSURES);
export type ForgeListenerExposure = z.infer<typeof forgeListenerExposureSchema>;

export const forgeListenerSchema = z.object({
  protocol: z.enum(["tcp", "udp"]),
  address: z.string(),
  port: z.number().int().nonnegative(),
  exposure: forgeListenerExposureSchema,
  process: z.string().nullable().default(null),
  pid: z.number().int().nullable().default(null),
});
export type ForgeListener = z.infer<typeof forgeListenerSchema>;

export const forgeTailnetPeerSchema = z.object({
  id: z.string(),
  hostName: z.string(),
  dnsName: z.string().nullable().default(null),
  os: z.string().nullable().default(null),
  addresses: z.array(z.string()).default([]),
  online: z.boolean(),
  lastSeen: cloudDateTimeSchema.nullable().default(null),
  rxBytes: z.number().nonnegative().default(0),
  txBytes: z.number().nonnegative().default(0),
  /** The DERP region the connection falls back to. */
  relay: z.string().nullable().default(null),
  /** The peer's endpoint when the path is direct; null while it is relayed. */
  directAddress: z.string().nullable().default(null),
  exitNode: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
});
export type ForgeTailnetPeer = z.infer<typeof forgeTailnetPeerSchema>;

export const forgeTailnetSchema = z.object({
  /** tailscaled's BackendState: Running, Stopped, NeedsLogin, Starting. */
  state: z.string(),
  tailnet: z.string().nullable().default(null),
  self: forgeTailnetPeerSchema.nullable().default(null),
  peers: z.array(forgeTailnetPeerSchema).default([]),
});
export type ForgeTailnet = z.infer<typeof forgeTailnetSchema>;

export const forgeTunnelSchema = z.object({
  unit: z.string(),
  /** systemd's ActiveState and SubState. */
  state: z.string(),
  subState: z.string().nullable().default(null),
  since: cloudDateTimeSchema.nullable().default(null),
  restarts: z.number().int().nonnegative().default(0),
  /** `--metrics` from the unit's command line; null when it publishes none. */
  metricsAddress: z.string().nullable().default(null),
  /** Registered edge connections; cloudflared holds four when healthy. */
  connections: z.number().int().nonnegative().nullable().default(null),
  edgeLocations: z.array(z.string()).default([]),
  requests: z.number().nonnegative().nullable().default(null),
  requestErrors: z.number().nonnegative().nullable().default(null),
});
export type ForgeTunnel = z.infer<typeof forgeTunnelSchema>;

export const forgeUpnpMappingSchema = z.object({
  protocol: z.enum(["tcp", "udp"]),
  externalPort: z.number().int().nonnegative(),
  internalAddress: z.string(),
  internalPort: z.number().int().nonnegative(),
  description: z.string().nullable().default(null),
  /** Seconds left on the lease; 0 is a permanent mapping. */
  leaseSeconds: z.number().int().nonnegative().nullable().default(null),
});
export type ForgeUpnpMapping = z.infer<typeof forgeUpnpMappingSchema>;

export const forgeUpnpSchema = z.object({
  externalAddress: z.string().nullable().default(null),
  mappings: z.array(forgeUpnpMappingSchema).default([]),
});
export type ForgeUpnp = z.infer<typeof forgeUpnpSchema>;

export const FORGE_DNS_RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT"] as const;
export const forgeDnsRecordTypeSchema = z.enum(FORGE_DNS_RECORD_TYPES);
export type ForgeDnsRecordType = z.infer<typeof forgeDnsRecordTypeSchema>;

export const forgeDnsAnswerSchema = z.object({
  name: z.string(),
  type: forgeDnsRecordTypeSchema,
  /** Empty when the name did not resolve. */
  values: z.array(z.string()).default([]),
});
export type ForgeDnsAnswer = z.infer<typeof forgeDnsAnswerSchema>;

export const forgeNetworkSnapshotSchema = z.object({
  collectedAt: cloudDateTimeSchema.nullable().default(null),
  stale: forgeHardwareStaleSchema.default({
    stale: false,
    ageSeconds: null,
    reason: null,
  }),
  host: z.string().nullable().default(null),
  /** What the internet sees this host as, asked of a public resolver. */
  publicAddress: z.string().nullable().default(null),
  links: z.array(forgeNetworkLinkSchema).default([]),
  listeners: z.array(forgeListenerSchema).default([]),
  tailnet: forgeTailnetSchema.nullable().default(null),
  tunnels: z.array(forgeTunnelSchema).default([]),
  upnp: forgeUpnpSchema.nullable().default(null),
  dns: z.array(forgeDnsAnswerSchema).default([]),
  tools: z.array(forgeHardwareToolSchema).default([]),
});
export type ForgeNetworkSnapshot = z.infer<typeof forgeNetworkSnapshotSchema>;

/** One Caddy route with the last hour of the traffic it served. */
export const forgeEdgeRouteSchema = z.object({
  deploymentId: z.string(),
  project: z.string(),
  kind: deploymentKindSchema.nullable().default(null),
  hostnames: z.array(z.string()),
  redirectHostnames: z.array(z.string()).default([]),
  canonical: z.string().nullable().default(null),
  upstream: z.string(),
  requests: z.number().nonnegative().nullable().default(null),
  errors5xx: z.number().nonnegative().nullable().default(null),
  p95Ms: z.number().nonnegative().nullable().default(null),
});
export type ForgeEdgeRoute = z.infer<typeof forgeEdgeRouteSchema>;

export const forgeNetworkOverviewSchema = z.object({
  snapshot: forgeNetworkSnapshotSchema.nullable(),
  /** Why there is no snapshot (agent unreachable, bad payload). */
  error: z.string().nullable(),
  routes: z.array(forgeEdgeRouteSchema),
  routesError: z.string().nullable(),
  /** The window `requests`, `errors5xx` and `p95Ms` cover. */
  trafficWindowMinutes: z.number().int().positive(),
});
export type ForgeNetworkOverview = z.infer<typeof forgeNetworkOverviewSchema>;
