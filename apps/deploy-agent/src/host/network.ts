import { readdir, readFile } from "node:fs/promises";

import {
  type ForgeDnsAnswer,
  type ForgeLinkAddress,
  type ForgeLinkKind,
  type ForgeListener,
  type ForgeListenerExposure,
  type ForgeNetworkLink,
  type ForgeNetworkSnapshot,
  type ForgeTailnet,
  type ForgeTailnetPeer,
  type ForgeTunnel,
  type ForgeUpnp,
  type ForgeUpnpMapping,
  forgeDnsRecordTypeSchema,
  forgeNetworkSnapshotSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

import { parseCollected } from "./hardware";

export const NETWORK_DIR = "/var/lib/forge-network";
/** The collector runs every minute; five missed runs is a dead timer. */
export const NETWORK_STALE_AFTER_MS = 5 * 60 * 1000;

export interface NetworkFiles {
  collected: string | null;
  ipLink: string | null;
  ipAddr: string | null;
  ss: string | null;
  tailscale: string | null;
  upnpc: string | null;
  publicIp: string | null;
  dns: string | null;
  tunnels: string | null;
  /** Keyed by unit name: `cloudflared-<unit>.prom`. */
  tunnelMetrics: Record<string, string>;
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const statsSideSchema = z
  .object({
    bytes: z.number().default(0),
    errors: z.number().default(0),
    dropped: z.number().default(0),
  })
  .partial();

const ipLinkSchema = z.array(
  z.object({
    ifname: z.string(),
    operstate: z.string().optional(),
    mtu: z.number().optional(),
    link_type: z.string().optional(),
    address: z.string().optional(),
    master: z.string().optional(),
    linkinfo: z.object({ info_kind: z.string().optional() }).optional(),
    stats64: z
      .object({
        rx: statsSideSchema.optional(),
        tx: statsSideSchema.optional(),
      })
      .optional(),
  }),
);

const ipAddrSchema = z.array(
  z.object({
    ifname: z.string(),
    addr_info: z
      .array(
        z.object({
          family: z.string(),
          local: z.string(),
          prefixlen: z.number(),
          scope: z.string().optional(),
        }),
      )
      .default([]),
  }),
);

const TUNNEL_KINDS = new Set([
  "tun",
  "wireguard",
  "ipip",
  "gre",
  "sit",
  "vxlan",
]);

function linkKind(
  linkType: string | undefined,
  infoKind: string | undefined,
  name: string,
): ForgeLinkKind {
  if (linkType === "loopback") return "loopback";
  if (infoKind === "bridge") return "bridge";
  if (infoKind === "veth") return "veth";
  // libvirt's vnet taps are tun devices that carry a guest's ethernet.
  if (infoKind && TUNNEL_KINDS.has(infoKind)) {
    return name.startsWith("vnet") ? "virtual" : "tunnel";
  }
  if (infoKind) return "virtual";
  return linkType === "ether" ? "physical" : "virtual";
}

export function parseLinks(
  linkRaw: string | null,
  addrRaw: string | null,
): ForgeNetworkLink[] {
  const links = ipLinkSchema.safeParse(parseJson(linkRaw));
  if (!links.success) return [];
  const addresses = new Map<string, ForgeLinkAddress[]>();
  const parsedAddr = ipAddrSchema.safeParse(parseJson(addrRaw));
  if (parsedAddr.success) {
    for (const entry of parsedAddr.data) {
      addresses.set(
        entry.ifname,
        entry.addr_info.flatMap((info) =>
          info.family === "inet" || info.family === "inet6"
            ? [
                {
                  family: info.family,
                  address: info.local,
                  prefixLength: info.prefixlen,
                  scope: info.scope ?? null,
                },
              ]
            : [],
        ),
      );
    }
  }
  return links.data.map((link) => ({
    name: link.ifname,
    kind: linkKind(link.link_type, link.linkinfo?.info_kind, link.ifname),
    state: link.operstate ?? "UNKNOWN",
    mac: link.address && link.link_type !== "loopback" ? link.address : null,
    mtu: link.mtu ?? null,
    master: link.master ?? null,
    addresses: addresses.get(link.ifname) ?? [],
    rxBytes: link.stats64?.rx?.bytes ?? 0,
    txBytes: link.stats64?.tx?.bytes ?? 0,
    rxErrors: link.stats64?.rx?.errors ?? 0,
    txErrors: link.stats64?.tx?.errors ?? 0,
    rxDropped: link.stats64?.rx?.dropped ?? 0,
    txDropped: link.stats64?.tx?.dropped ?? 0,
  }));
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map(Number);
  return octets.every(
    (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
  )
    ? octets
    : null;
}

/** Who can reach a socket bound to `address`. */
export function listenerExposure(address: string): ForgeListenerExposure {
  const host = address.replace(/%.*$/, "").toLowerCase();
  if (host === "*" || host === "0.0.0.0" || host === "::") return "wildcard";
  if (host === "::1" || host.startsWith("127.")) return "loopback";
  if (host.startsWith("fd7a:115c:a1e0:")) return "tailnet";
  if (
    host.startsWith("fe80:") ||
    host.startsWith("fd") ||
    host.startsWith("fc")
  ) {
    return "lan";
  }
  const octets = ipv4Octets(host);
  if (!octets) return "public";
  const [a = 0, b = 0] = octets;
  if (a === 100 && b >= 64 && b <= 127) return "tailnet";
  if (a === 172 && b >= 16 && b <= 31) return "bridge";
  if (a === 10 || (a === 192 && b === 168) || (a === 169 && b === 254)) {
    return "lan";
  }
  return "public";
}

const SS_LINE = /^(tcp|udp)\s+\S+\s+\d+\s+\d+\s+(\S+)\s+\S+(?:\s+(.*))?$/;
const SS_PROCESS = /\("([^"]+)",pid=(\d+)/;

function splitHostPort(
  local: string,
): { address: string; zone: string | null; port: number } | null {
  const index = local.lastIndexOf(":");
  if (index <= 0) return null;
  const port = Number(local.slice(index + 1));
  if (!Number.isInteger(port)) return null;
  // The zone sits outside the brackets: `[fe80::1]%eno1:546`.
  const [bare = "", zone = null] = local.slice(0, index).split("%");
  let address = bare;
  if (address.startsWith("[") && address.endsWith("]")) {
    address = address.slice(1, -1);
  }
  return { address, zone, port };
}

/** A wildcard bound to one interface is reachable through that one alone. */
function scopedExposure(
  address: string,
  zone: string | null,
): ForgeListenerExposure {
  const exposure = listenerExposure(address);
  if (exposure !== "wildcard" || zone === null) return exposure;
  if (zone === "lo") return "loopback";
  if (zone.startsWith("tailscale")) return "tailnet";
  if (/^(virbr|br-|docker|veth)/.test(zone)) return "bridge";
  return "lan";
}

export function parseListeners(raw: string | null): ForgeListener[] {
  if (raw === null) return [];
  const seen = new Set<string>();
  const listeners: ForgeListener[] = [];
  for (const line of raw.split("\n")) {
    const match = SS_LINE.exec(line.trim());
    if (!match) continue;
    const [, protocol, local, rest] = match;
    if ((protocol !== "tcp" && protocol !== "udp") || !local) continue;
    const endpoint = splitHostPort(local);
    if (!endpoint) continue;
    const process = rest ? SS_PROCESS.exec(rest) : null;
    const { address, zone } = endpoint;
    const key = `${protocol}|${address}|${zone ?? ""}|${endpoint.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    listeners.push({
      protocol,
      address,
      port: endpoint.port,
      exposure: scopedExposure(address, zone),
      process: process?.[1] ?? null,
      pid: process?.[2] ? Number(process[2]) : null,
    });
  }
  return listeners.sort(
    (a, b) => a.port - b.port || a.address.localeCompare(b.address),
  );
}

const tailscalePeerSchema = z.object({
  ID: z.string().optional(),
  PublicKey: z.string().optional(),
  HostName: z.string().default(""),
  DNSName: z.string().optional(),
  OS: z.string().optional(),
  TailscaleIPs: z.array(z.string()).nullable().optional(),
  Online: z.boolean().optional(),
  LastSeen: z.string().optional(),
  RxBytes: z.number().optional(),
  TxBytes: z.number().optional(),
  Relay: z.string().optional(),
  CurAddr: z.string().optional(),
  ExitNode: z.boolean().optional(),
  Tags: z.array(z.string()).nullable().optional(),
});

const tailscaleStatusSchema = z.object({
  BackendState: z.string().default("Unknown"),
  Self: tailscalePeerSchema.optional(),
  CurrentTailnet: z
    .object({ Name: z.string().optional() })
    .nullable()
    .optional(),
  Peer: z.record(z.string(), tailscalePeerSchema).nullable().optional(),
});

/** tailscaled reports Go's zero time for a peer it is talking to right now. */
function seenAt(value: string | undefined): string | null {
  if (!value || value.startsWith("0001-")) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function tailnetPeer(
  peer: z.infer<typeof tailscalePeerSchema>,
  fallbackId: string,
): ForgeTailnetPeer {
  return {
    id: peer.ID ?? fallbackId,
    hostName: peer.HostName || fallbackId,
    dnsName: peer.DNSName ? peer.DNSName.replace(/\.$/, "") : null,
    os: peer.OS || null,
    addresses: peer.TailscaleIPs ?? [],
    online: peer.Online ?? false,
    lastSeen: seenAt(peer.LastSeen),
    rxBytes: peer.RxBytes ?? 0,
    txBytes: peer.TxBytes ?? 0,
    relay: peer.Relay || null,
    directAddress: peer.CurAddr || null,
    exitNode: peer.ExitNode ?? false,
    tags: peer.Tags ?? [],
  };
}

export function parseTailnet(raw: string | null): ForgeTailnet | null {
  const parsed = tailscaleStatusSchema.safeParse(parseJson(raw));
  if (!parsed.success) return null;
  const status = parsed.data;
  const peers = Object.entries(status.Peer ?? {})
    .map(([key, peer]) => tailnetPeer(peer, key))
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.hostName.localeCompare(b.hostName),
    );
  return {
    state: status.BackendState,
    tailnet: status.CurrentTailnet?.Name ?? null,
    self: status.Self ? tailnetPeer(status.Self, "self") : null,
    peers,
  };
}

const UPNP_MAPPING =
  /^\s*\d+\s+(TCP|UDP)\s+(\d+)->([^:\s]+):(\d+)\s+'([^']*)'\s+'[^']*'\s+(\d+)/;

export function parseUpnp(raw: string | null): ForgeUpnp | null {
  if (raw === null) return null;
  const external = /ExternalIPAddress\s*=\s*(\S+)/.exec(raw)?.[1] ?? null;
  const mappings: ForgeUpnpMapping[] = [];
  for (const line of raw.split("\n")) {
    const match = UPNP_MAPPING.exec(line);
    if (!match) continue;
    const [, protocol, exPort, inAddr, inPort, description, lease] = match;
    if (!protocol || !exPort || !inAddr || !inPort || lease === undefined) {
      continue;
    }
    mappings.push({
      protocol: protocol === "TCP" ? "tcp" : "udp",
      externalPort: Number(exPort),
      internalAddress: inAddr,
      internalPort: Number(inPort),
      description: description || null,
      leaseSeconds: Number(lease),
    });
  }
  if (external === null && mappings.length === 0) return null;
  return { externalAddress: external, mappings };
}

function firstIpv4(raw: string | null): string | null {
  if (raw === null) return null;
  for (const line of raw.split("\n")) {
    const value = line.trim();
    if (ipv4Octets(value)) return value;
  }
  return null;
}

export function parseDns(raw: string | null): ForgeDnsAnswer[] {
  if (raw === null) return [];
  const answers = new Map<string, ForgeDnsAnswer>();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const [name, type, value = ""] = line.split("\t");
    const recordType = forgeDnsRecordTypeSchema.safeParse(type);
    if (!name || !recordType.success) continue;
    const key = `${name}|${recordType.data}`;
    const answer = answers.get(key) ?? {
      name,
      type: recordType.data,
      values: [],
    };
    const cleaned = value.trim().replace(/^"(.*)"$/, "$1");
    if (cleaned) {
      // `dig +short` follows a CNAME chain and prints each hop; only the
      // addresses at the end are the answer for an A lookup.
      if (recordType.data === "A" && !ipv4Octets(cleaned)) continue;
      answer.values.push(cleaned);
    }
    answers.set(key, answer);
  }
  return [...answers.values()];
}

function systemdTime(value: string | undefined): string | null {
  if (!value || value === "n/a") return null;
  const match = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC/.exec(value);
  if (!match) return null;
  const at = new Date(`${match[1]}T${match[2]}Z`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function metricValue(raw: string, name: string): number | null {
  const match = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+(\\S+)`, "m").exec(raw);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function edgeLocations(raw: string): string[] {
  const current = new Set<string>();
  for (const match of raw.matchAll(
    /^cloudflared_tunnel_server_locations\{[^}]*edge_location="([^"]+)"[^}]*\}\s+(\S+)/gm,
  )) {
    if (match[1] && Number(match[2]) === 1) current.add(match[1]);
  }
  return [...current].sort();
}

export function parseTunnels(
  raw: string | null,
  metrics: Record<string, string>,
): ForgeTunnel[] {
  if (raw === null) return [];
  const tunnels: ForgeTunnel[] = [];
  for (const block of raw.split(/\n\s*\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split("\n")) {
      const index = line.indexOf("=");
      if (index > 0) fields.set(line.slice(0, index), line.slice(index + 1));
    }
    const unit = fields.get("Id");
    if (!unit) continue;
    const exec = fields.get("ExecStart") ?? "";
    const metricsAddress = /--metrics[ =]([^\s;]+)/.exec(exec)?.[1] ?? null;
    const scraped = metrics[unit] ?? null;
    const restarts = Number(fields.get("NRestarts") ?? 0);
    tunnels.push({
      unit,
      state: fields.get("ActiveState") ?? "unknown",
      subState: fields.get("SubState") ?? null,
      since: systemdTime(fields.get("ActiveEnterTimestamp")),
      restarts: Number.isInteger(restarts) && restarts >= 0 ? restarts : 0,
      metricsAddress,
      connections: scraped
        ? metricValue(scraped, "cloudflared_tunnel_ha_connections")
        : null,
      edgeLocations: scraped ? edgeLocations(scraped) : [],
      requests: scraped
        ? metricValue(scraped, "cloudflared_tunnel_total_requests")
        : null,
      requestErrors: scraped
        ? metricValue(scraped, "cloudflared_tunnel_request_errors")
        : null,
    });
  }
  return tunnels.sort((a, b) => a.unit.localeCompare(b.unit));
}

const collectedHostSchema = z.object({ host: z.string().optional() });

export function buildNetworkSnapshot(input: {
  files: NetworkFiles;
  now: Date;
  staleAfterMs?: number;
}): ForgeNetworkSnapshot {
  const { files } = input;
  const { collectedAt, tools } = parseCollected(files.collected);
  const host =
    collectedHostSchema.safeParse(parseJson(files.collected)).data?.host ??
    null;
  const upnp = parseUpnp(files.upnpc);

  const ageMs =
    collectedAt === null
      ? null
      : Math.max(0, input.now.getTime() - new Date(collectedAt).getTime());
  const limit = input.staleAfterMs ?? NETWORK_STALE_AFTER_MS;
  const stale =
    ageMs === null
      ? {
          stale: true,
          ageSeconds: null,
          reason: "The network collector has not produced output",
        }
      : {
          stale: ageMs > limit,
          ageSeconds: Math.round(ageMs / 1000),
          reason:
            ageMs > limit
              ? `Last collected ${Math.round(ageMs / 60_000)} minutes ago`
              : null,
        };

  return forgeNetworkSnapshotSchema.parse({
    collectedAt,
    stale,
    host,
    publicAddress: firstIpv4(files.publicIp) ?? upnp?.externalAddress ?? null,
    links: parseLinks(files.ipLink, files.ipAddr),
    listeners: parseListeners(files.ss),
    tailnet: parseTailnet(files.tailscale),
    tunnels: parseTunnels(files.tunnels, files.tunnelMetrics),
    upnp,
    dns: parseDns(files.dns),
    tools,
  });
}

export interface NetworkReaderOptions {
  dir?: string;
  now?: () => Date;
  staleAfterMs?: number;
  readDir?: (path: string) => Promise<string[]>;
  readText?: (path: string) => Promise<string>;
}

const TUNNEL_METRICS_FILE = /^cloudflared-(.+)\.prom$/;

export async function readNetworkFiles(
  options: Pick<NetworkReaderOptions, "dir" | "readDir" | "readText"> = {},
): Promise<NetworkFiles> {
  const dir = options.dir ?? NETWORK_DIR;
  const readDir = options.readDir ?? ((path) => readdir(path));
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const optional = (name: string): Promise<string | null> =>
    readText(`${dir}/${name}`).then(
      (value) => value,
      () => null,
    );

  const [
    collected,
    ipLink,
    ipAddr,
    ss,
    tailscale,
    upnpc,
    publicIp,
    dns,
    tunnels,
  ] = await Promise.all([
    optional("collected.json"),
    optional("ip-link.json"),
    optional("ip-addr.json"),
    optional("ss.txt"),
    optional("tailscale.json"),
    optional("upnpc.txt"),
    optional("public-ip.txt"),
    optional("dns.tsv"),
    optional("tunnels.txt"),
  ]);
  const tunnelMetrics: Record<string, string> = {};
  for (const name of await readDir(dir).catch(() => [] as string[])) {
    const unit = TUNNEL_METRICS_FILE.exec(name)?.[1];
    if (!unit) continue;
    const raw = await optional(name);
    if (raw !== null) tunnelMetrics[unit] = raw;
  }
  return {
    collected,
    ipLink,
    ipAddr,
    ss,
    tailscale,
    upnpc,
    publicIp,
    dns,
    tunnels,
    tunnelMetrics,
  };
}

/** What `GET /network` serves: the collector's directory, parsed. */
export async function readNetwork(
  options: NetworkReaderOptions = {},
): Promise<ForgeNetworkSnapshot> {
  return buildNetworkSnapshot({
    files: await readNetworkFiles(options),
    now: options.now?.() ?? new Date(),
    staleAfterMs: options.staleAfterMs,
  });
}
