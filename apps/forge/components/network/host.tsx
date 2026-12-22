"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import { ConsoleSection, EmptyLine } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import type {
  ForgeLinkKind,
  ForgeListener,
  ForgeListenerExposure,
  ForgeNetworkInterface,
  ForgeNetworkLink,
  ForgeTailnet,
  ForgeUpnp,
} from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { Ago, Dot, formatRate, TONE_TEXT, type Tone } from "@/components/marks";
import {
  formatEndpoint,
  formatLease,
  isServerPeer,
  LEASE_WARN_SECONDS,
  peerPath,
  WILDCARD_EXPECTED_PORTS,
} from "@/lib/network";

const HEAD =
  "h-8 min-h-0 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase";

const PATH_TONE = { direct: "good", relay: "info", offline: "muted" } as const;
const PATH_LABEL = { direct: "Direct", relay: "Relayed", offline: "Offline" };

const PEER_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.4fr)_5rem_minmax(0,1fr)_minmax(0,1fr)_6rem_5rem]";

export function Tailnet({ tailnet }: { tailnet: ForgeTailnet | null }) {
  const url = useUrlState();
  const query = url.get("tq");
  const paths = url.getAll("tpath");
  const systems = url.getAll("tos");
  if (!tailnet) {
    return (
      <ConsoleSection label="Tailnet">
        <EmptyLine label="tailscale status unavailable" />
      </ConsoleSection>
    );
  }
  const peers = tailnet.peers;
  const filtered = peers.filter(
    (peer) =>
      (paths.length === 0 || paths.includes(peerPath(peer))) &&
      (systems.length === 0 ||
        (peer.os !== null && systems.includes(peer.os))) &&
      matchesQuery(query, [
        peer.hostName,
        peer.dnsName,
        peer.os,
        peer.relay,
        ...peer.addresses,
        ...peer.tags,
      ]),
  );
  const online = peers.filter((peer) => peer.online).length;
  const systemsPresent = [
    ...new Set(peers.flatMap((peer) => (peer.os ? [peer.os] : []))),
  ].sort();

  return (
    <ConsoleSection label="Tailnet" count={`${online}/${peers.length}`}>
      <FilterBar
        compact
        query={query}
        onQueryChange={(value) => url.set({ tq: value })}
        placeholder="Search peers, addresses, tags"
        shown={filtered.length}
        total={peers.length}
        facets={[
          {
            key: "tpath",
            label: "Path",
            options: (["direct", "relay", "offline"] as const)
              .filter((path) => peers.some((peer) => peerPath(peer) === path))
              .map((path) => ({
                value: path,
                label: PATH_LABEL[path],
                icon: <Dot tone={PATH_TONE[path]} />,
                hint: peers.filter((peer) => peerPath(peer) === path).length,
              })),
            selected: paths,
            onChange: (value) => url.set({ tpath: value }),
          },
          {
            key: "tos",
            label: "OS",
            options: systemsPresent.map((os) => ({
              value: os,
              label: os,
              hint: peers.filter((peer) => peer.os === os).length,
            })),
            selected: systems,
            onChange: (value) => url.set({ tos: value }),
          },
        ]}
      >
        <span className="font-mono text-xs text-muted-foreground">
          {[tailnet.tailnet, tailnet.self?.addresses[0]]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </FilterBar>
      {filtered.length === 0 ? (
        <EmptyLine label={peers.length === 0 ? "No peers" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(PEER_ROW, HEAD)}>
            <span>Peer</span>
            <span className="hidden md:block">OS</span>
            <span className="hidden md:block">Address</span>
            <span className="hidden md:block">Path</span>
            <span className="hidden text-right md:block">In / out</span>
            <span className="text-right">Seen</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {filtered.map((peer) => {
              const path = peerPath(peer);
              const tone: Tone =
                path === "offline" && isServerPeer(peer)
                  ? "warning"
                  : PATH_TONE[path];
              return (
                <li key={peer.id} className={cn(PEER_ROW, "py-2")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={tone} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium text-accent-strong">
                        {peer.hostName}
                      </span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {[peer.dnsName, ...peer.tags]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {peer.os ?? "—"}
                  </span>
                  <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                    {peer.addresses[0] ?? "—"}
                  </span>
                  <span
                    className={cn(
                      "hidden truncate font-mono text-xs md:block",
                      path === "relay"
                        ? "text-status-info"
                        : "text-muted-foreground",
                    )}
                  >
                    {path === "direct"
                      ? peer.directAddress
                      : path === "relay"
                        ? `DERP ${peer.relay ?? "?"}`
                        : "—"}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {peer.rxBytes + peer.txBytes === 0
                      ? "—"
                      : `${formatBytes(peer.rxBytes)} / ${formatBytes(peer.txBytes)}`}
                  </span>
                  <span
                    className={cn(
                      "text-right text-xs",
                      tone === "warning"
                        ? TONE_TEXT.warning
                        : "text-muted-foreground",
                    )}
                  >
                    {peer.online ? "now" : <Ago value={peer.lastSeen} />}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

const LINK_KIND_LABEL: Record<ForgeLinkKind, string> = {
  physical: "Physical",
  bridge: "Bridge",
  veth: "veth",
  tunnel: "Tunnel",
  loopback: "Loopback",
  virtual: "Virtual",
};

function linkTone(link: ForgeNetworkLink): Tone {
  if (link.state === "UP" || link.state === "UNKNOWN") {
    return link.rxErrors + link.txErrors > 0 ? "warning" : "good";
  }
  return link.kind === "physical" && link.addresses.length > 0
    ? "critical"
    : "muted";
}

const LINK_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)_5.5rem_5.5rem_6.5rem_5rem]";

export function Interfaces({
  links,
  rates,
}: {
  links: readonly ForgeNetworkLink[];
  rates: readonly ForgeNetworkInterface[];
}) {
  const url = useUrlState();
  const query = url.get("iq");
  const selectedKinds = url.getAll("ikind");
  const kinds =
    selectedKinds.length > 0
      ? selectedKinds
      : (["physical", "bridge", "tunnel", "virtual"] as const).filter((kind) =>
          links.some((link) => link.kind === kind),
        );
  const filtered = links.filter(
    (link) =>
      kinds.includes(link.kind) &&
      matchesQuery(query, [
        link.name,
        link.mac,
        link.master,
        ...link.addresses.map((address) => address.address),
      ]),
  );
  const rateOf = new Map(rates.map((rate) => [rate.name, rate]));

  return (
    <ConsoleSection label="Interfaces" count={links.length}>
      <FilterBar
        compact
        query={query}
        onQueryChange={(value) => url.set({ iq: value })}
        placeholder="Search names, addresses, MACs"
        shown={filtered.length}
        total={links.length}
        facets={[
          {
            key: "ikind",
            label: "Kind",
            options: (Object.keys(LINK_KIND_LABEL) as ForgeLinkKind[])
              .filter((kind) => links.some((link) => link.kind === kind))
              .map((kind) => ({
                value: kind,
                label: LINK_KIND_LABEL[kind],
                hint: links.filter((link) => link.kind === kind).length,
              })),
            selected: selectedKinds,
            onChange: (value) => url.set({ ikind: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label="No matches" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(LINK_ROW, HEAD)}>
            <span>Interface</span>
            <span className="hidden md:block">Addresses</span>
            <span className="text-right">In</span>
            <span className="text-right">Out</span>
            <span className="hidden text-right md:block">Total</span>
            <span className="hidden text-right md:block">Errors</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {filtered.map((link) => {
              const rate = rateOf.get(link.name);
              const errors = link.rxErrors + link.txErrors;
              const drops = link.rxDropped + link.txDropped;
              return (
                <li key={link.name} className={cn(LINK_ROW, "py-2")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={linkTone(link)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-mono text-[13px] text-accent-strong">
                        {link.name}
                      </span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {[
                          LINK_KIND_LABEL[link.kind],
                          link.state.toLowerCase(),
                          link.mtu ? `mtu ${link.mtu}` : null,
                          link.master ? `in ${link.master}` : null,
                          rate?.speedMbit ? `${rate.speedMbit} Mb/s` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </span>
                  <span className="hidden min-w-0 flex-col md:flex">
                    {link.addresses.length === 0 ? (
                      <span className="font-mono text-xs text-muted-foreground">
                        {link.mac ?? "—"}
                      </span>
                    ) : (
                      link.addresses
                        .filter((address) => address.scope !== "link")
                        .slice(0, 2)
                        .map((address) => (
                          <span
                            key={address.address}
                            className="truncate font-mono text-xs text-muted-foreground"
                          >
                            {address.address}/{address.prefixLength}
                          </span>
                        ))
                    )}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {rate ? formatRate(rate.rxBytesPerSecond) : "—"}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {rate ? formatRate(rate.txBytesPerSecond) : "—"}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {formatBytes(link.rxBytes + link.txBytes)}
                  </span>
                  <span
                    className={cn(
                      "hidden text-right font-mono text-xs tabular-nums md:block",
                      errors > 0
                        ? "text-status-warning"
                        : "text-muted-foreground",
                    )}
                    title={`${drops} dropped`}
                  >
                    {errors > 0 ? errors : drops > 0 ? `${drops} drop` : "0"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

const EXPOSURE_LABEL: Record<ForgeListenerExposure, string> = {
  loopback: "Loopback",
  bridge: "Bridge",
  tailnet: "Tailnet",
  lan: "LAN",
  wildcard: "All interfaces",
  public: "Public",
};

function exposureTone(listener: ForgeListener): Tone {
  if (listener.exposure === "public") return "critical";
  if (listener.exposure === "wildcard") {
    return WILDCARD_EXPECTED_PORTS.has(listener.port) ? "info" : "warning";
  }
  if (listener.exposure === "loopback") return "muted";
  return "good";
}

const LISTENER_ROW =
  "grid min-h-10 grid-cols-[4.5rem_minmax(0,1fr)_6.5rem] items-center gap-x-5 md:grid-cols-[4.5rem_3rem_minmax(0,1fr)_7.5rem_minmax(0,1fr)]";

export function Listeners({
  listeners,
}: {
  listeners: readonly ForgeListener[];
}) {
  const url = useUrlState();
  const query = url.get("lq");
  const exposures = url.getAll("lexp");
  const protocols = url.getAll("lproto");
  const filtered = listeners.filter(
    (listener) =>
      (exposures.length === 0 || exposures.includes(listener.exposure)) &&
      (protocols.length === 0 || protocols.includes(listener.protocol)) &&
      matchesQuery(query, [
        String(listener.port),
        listener.address,
        listener.process,
      ]),
  );
  return (
    <ConsoleSection label="Listening" count={listeners.length}>
      <FilterBar
        compact
        query={query}
        onQueryChange={(value) => url.set({ lq: value })}
        placeholder="Search ports, processes, addresses"
        shown={filtered.length}
        total={listeners.length}
        facets={[
          {
            key: "lexp",
            label: "Reachable from",
            options: (Object.keys(EXPOSURE_LABEL) as ForgeListenerExposure[])
              .filter((exposure) =>
                listeners.some((listener) => listener.exposure === exposure),
              )
              .map((exposure) => ({
                value: exposure,
                label: EXPOSURE_LABEL[exposure],
                hint: listeners.filter(
                  (listener) => listener.exposure === exposure,
                ).length,
              })),
            selected: exposures,
            onChange: (value) => url.set({ lexp: value }),
          },
          {
            key: "lproto",
            label: "Protocol",
            options: (["tcp", "udp"] as const)
              .filter((protocol) =>
                listeners.some((listener) => listener.protocol === protocol),
              )
              .map((protocol) => ({
                value: protocol,
                label: protocol.toUpperCase(),
                hint: listeners.filter(
                  (listener) => listener.protocol === protocol,
                ).length,
              })),
            selected: protocols,
            onChange: (value) => url.set({ lproto: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine
          label={listeners.length === 0 ? "ss unavailable" : "No matches"}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {filtered.map((listener) => {
            const tone = exposureTone(listener);
            return (
              <li
                key={`${listener.protocol}|${listener.address}|${listener.port}`}
                className={cn(LISTENER_ROW, "py-1.5")}
              >
                <span className="flex items-center gap-2.5">
                  <Dot tone={tone} />
                  <span className="font-mono text-[13px] tabular-nums text-accent-strong">
                    {listener.port}
                  </span>
                </span>
                <span className="hidden font-mono text-xs text-muted-foreground uppercase md:block">
                  {listener.protocol}
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {formatEndpoint(listener.address, listener.port)}
                </span>
                <span
                  className={cn(
                    "text-xs",
                    tone === "warning" || tone === "critical"
                      ? TONE_TEXT[tone]
                      : "text-muted-foreground",
                  )}
                >
                  {EXPOSURE_LABEL[listener.exposure]}
                </span>
                <span className="hidden truncate font-mono text-xs text-accent-strong md:block">
                  {listener.process ?? "—"}
                  {listener.pid ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · {listener.pid}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </ConsoleSection>
  );
}

const MAPPING_ROW =
  "grid min-h-10 grid-cols-[6rem_minmax(0,1fr)_5rem] items-center gap-x-5 md:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)_5rem]";

export function Router({
  upnp,
  hostAddresses,
}: {
  upnp: ForgeUpnp | null;
  hostAddresses: ReadonlySet<string>;
}) {
  const url = useUrlState();
  const query = url.get("rq");
  const targets = url.getAll("rtarget");
  if (!upnp) return null;
  const mappings = upnp.mappings;
  const target = (address: string) =>
    hostAddresses.has(address) ? "host" : "other";
  const filtered = mappings.filter(
    (mapping) =>
      (targets.length === 0 ||
        targets.includes(target(mapping.internalAddress))) &&
      matchesQuery(query, [
        String(mapping.externalPort),
        mapping.internalAddress,
        mapping.description,
      ]),
  );
  return (
    <ConsoleSection label="Router forwards" count={mappings.length}>
      <FilterBar
        compact
        query={query}
        onQueryChange={(value) => url.set({ rq: value })}
        placeholder="Search ports, targets, descriptions"
        shown={filtered.length}
        total={mappings.length}
        facets={[
          {
            key: "rtarget",
            label: "Target",
            options: (["host", "other"] as const)
              .filter((value) =>
                mappings.some(
                  (mapping) => target(mapping.internalAddress) === value,
                ),
              )
              .map((value) => ({
                value,
                label: value === "host" ? "This host" : "Other devices",
                hint: mappings.filter(
                  (mapping) => target(mapping.internalAddress) === value,
                ).length,
              })),
            selected: targets,
            onChange: (value) => url.set({ rtarget: value }),
          },
        ]}
      >
        <span className="font-mono text-xs text-muted-foreground">
          {upnp.externalAddress ?? "—"}
        </span>
      </FilterBar>
      {filtered.length === 0 ? (
        <EmptyLine
          label={mappings.length === 0 ? "No forwards" : "No matches"}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {filtered.map((mapping) => {
            const expiring =
              mapping.leaseSeconds !== null &&
              mapping.leaseSeconds > 0 &&
              mapping.leaseSeconds < LEASE_WARN_SECONDS;
            return (
              <li
                key={`${mapping.protocol}:${mapping.externalPort}`}
                className={cn(MAPPING_ROW, "py-1.5")}
              >
                <span className="flex items-center gap-2.5">
                  <Dot
                    tone={
                      expiring
                        ? "warning"
                        : target(mapping.internalAddress) === "host"
                          ? "good"
                          : "muted"
                    }
                  />
                  <span className="font-mono text-[13px] tabular-nums text-accent-strong">
                    {mapping.externalPort}
                    <span className="text-muted-foreground">
                      /{mapping.protocol}
                    </span>
                  </span>
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  → {mapping.internalAddress}:{mapping.internalPort}
                </span>
                <span className="hidden truncate text-xs text-muted-foreground md:block">
                  {mapping.description ?? "—"}
                </span>
                <span
                  className={cn(
                    "text-right font-mono text-xs tabular-nums",
                    expiring ? "text-status-warning" : "text-muted-foreground",
                  )}
                >
                  {formatLease(mapping.leaseSeconds)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </ConsoleSection>
  );
}
