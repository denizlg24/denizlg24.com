import { afterAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cloudDateTimeSchema,
  type ForgeListener,
  type ForgeNetworkLink,
  type ForgeTailnetPeer,
  type ForgeTunnel,
  forgeNetworkSnapshotSchema,
} from "@repo/schemas/cloud";

import {
  buildNetworkSnapshot,
  listenerExposure,
  NETWORK_STALE_AFTER_MS,
  type NetworkFiles,
  parseDns,
  parseLinks,
  parseListeners,
  parseTailnet,
  parseTunnels,
  parseUpnp,
  readNetwork,
  readNetworkFiles,
} from "./network";

const FIXTURES = join(import.meta.dir, "fixtures", "network");
const EDGE_UNIT = "cloudflared-forge-edge.service";
const PLATFORM_UNIT = "cloudflared-platform.service";
const DR_UNIT = "deniz-dr-tunnel.service";

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

function fixtureMetrics(): Record<string, string> {
  return {
    [EDGE_UNIT]: fixture(`cloudflared-${EDGE_UNIT}.prom`),
    [PLATFORM_UNIT]: fixture(`cloudflared-${PLATFORM_UNIT}.prom`),
  };
}

function fixtureFiles(): NetworkFiles {
  return {
    collected: fixture("collected.json"),
    ipLink: fixture("ip-link.json"),
    ipAddr: fixture("ip-addr.json"),
    ss: fixture("ss.txt"),
    tailscale: fixture("tailscale.json"),
    upnpc: fixture("upnpc.txt"),
    publicIp: fixture("public-ip.txt"),
    dns: fixture("dns.tsv"),
    tunnels: fixture("tunnels.txt"),
    tunnelMetrics: fixtureMetrics(),
  };
}

function emptyFiles(overrides: Partial<NetworkFiles> = {}): NetworkFiles {
  return {
    collected: null,
    ipLink: null,
    ipAddr: null,
    ss: null,
    tailscale: null,
    upnpc: null,
    publicIp: null,
    dns: null,
    tunnels: null,
    tunnelMetrics: {},
    ...overrides,
  };
}

function collectedJson(
  collectedAt: string,
  tools: Record<string, { present: boolean; exitCode: number | null }> = {},
): string {
  return JSON.stringify({ collectedAt, host: "forge", tools });
}

function instant(value: string | null | undefined): number | null {
  return value == null ? null : Date.parse(value);
}

function link(links: ForgeNetworkLink[], name: string): ForgeNetworkLink {
  const found = links.find((entry) => entry.name === name);
  if (!found) throw new Error(`no link named ${name}`);
  return found;
}

function peer(peers: ForgeTailnetPeer[], hostName: string): ForgeTailnetPeer {
  const found = peers.find((entry) => entry.hostName === hostName);
  if (!found) throw new Error(`no peer named ${hostName}`);
  return found;
}

function tunnel(tunnels: ForgeTunnel[], unit: string): ForgeTunnel {
  const found = tunnels.find((entry) => entry.unit === unit);
  if (!found) throw new Error(`no tunnel ${unit}`);
  return found;
}

function listenerAt(
  listeners: ForgeListener[],
  protocol: "tcp" | "udp",
  port: number,
): ForgeListener[] {
  return listeners.filter(
    (entry) => entry.protocol === protocol && entry.port === port,
  );
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-network-test-"));
  tempDirs.push(dir);
  return dir;
}
function fixtureCopy(): string {
  const dir = tempDir();
  for (const name of readdirSync(FIXTURES)) {
    copyFileSync(join(FIXTURES, name), join(dir, name));
  }
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("listenerExposure", () => {
  it("classifies every-interface binds as wildcard", () => {
    expect(listenerExposure("*")).toBe("wildcard");
    expect(listenerExposure("0.0.0.0")).toBe("wildcard");
    expect(listenerExposure("::")).toBe("wildcard");
  });

  it("classifies the whole 127/8 block and ::1 as loopback", () => {
    expect(listenerExposure("127.0.0.1")).toBe("loopback");
    expect(listenerExposure("127.0.0.53")).toBe("loopback");
    expect(listenerExposure("127.255.255.254")).toBe("loopback");
    expect(listenerExposure("::1")).toBe("loopback");
  });

  it("classifies the CGNAT tailnet range 100.64.0.0/10 at both ends as tailnet", () => {
    expect(listenerExposure("100.64.0.0")).toBe("tailnet");
    expect(listenerExposure("100.88.12.7")).toBe("tailnet");
    expect(listenerExposure("100.127.255.255")).toBe("tailnet");
  });

  it("treats addresses just outside 100.64.0.0/10 as public", () => {
    expect(listenerExposure("100.63.255.255")).toBe("public");
    expect(listenerExposure("100.128.0.0")).toBe("public");
  });

  it("classifies the tailscale IPv6 ULA prefix as tailnet, ahead of the generic fd prefix", () => {
    expect(listenerExposure("fd7a:115c:a1e0::4d01:c07")).toBe("tailnet");
    expect(listenerExposure("fd7a:115c:a1e0:ab12::1")).toBe("tailnet");
  });

  it("classifies 172.16.0.0 through 172.31.255.255 as bridge", () => {
    expect(listenerExposure("172.16.0.1")).toBe("bridge");
    expect(listenerExposure("172.17.0.1")).toBe("bridge");
    expect(listenerExposure("172.18.0.1")).toBe("bridge");
    expect(listenerExposure("172.31.255.255")).toBe("bridge");
  });

  it("treats 172.15.x and 172.32.x as public", () => {
    expect(listenerExposure("172.15.255.255")).toBe("public");
    expect(listenerExposure("172.32.0.1")).toBe("public");
  });

  it("classifies RFC1918 10/8 and 192.168/16 as lan", () => {
    expect(listenerExposure("10.0.0.1")).toBe("lan");
    expect(listenerExposure("10.255.255.255")).toBe("lan");
    expect(listenerExposure("192.168.0.1")).toBe("lan");
    expect(listenerExposure("192.168.122.1")).toBe("lan");
  });

  it("classifies IPv4 link-local 169.254/16 as lan", () => {
    expect(listenerExposure("169.254.0.1")).toBe("lan");
    expect(listenerExposure("169.254.255.254")).toBe("lan");
  });

  it("treats neighbours of the lan blocks as public", () => {
    expect(listenerExposure("192.169.0.1")).toBe("public");
    expect(listenerExposure("192.167.255.255")).toBe("public");
    expect(listenerExposure("169.255.0.1")).toBe("public");
    expect(listenerExposure("11.0.0.1")).toBe("public");
  });

  it("classifies IPv6 link-local and unique-local prefixes as lan", () => {
    expect(listenerExposure("fe80::aaa1:59ff:fe3c:427e")).toBe("lan");
    expect(listenerExposure("fd00::1")).toBe("lan");
    expect(listenerExposure("fd12:3456:789a::1")).toBe("lan");
    expect(listenerExposure("fc00::1")).toBe("lan");
  });

  it("classifies routable IPv4 and IPv6 as public", () => {
    expect(listenerExposure("8.8.8.8")).toBe("public");
    expect(listenerExposure("203.0.113.42")).toBe("public");
    expect(listenerExposure("2001:db8::1")).toBe("public");
  });

  it("ignores a %iface zone suffix", () => {
    expect(listenerExposure("127.0.0.53%lo")).toBe("loopback");
    expect(listenerExposure("0.0.0.0%docker0")).toBe("wildcard");
    expect(listenerExposure("fe80::1%enp4s0")).toBe("lan");
    expect(listenerExposure("192.168.1.50%enp4s0")).toBe("lan");
    expect(listenerExposure("100.88.12.7%tailscale0")).toBe("tailnet");
  });
});

describe("parseListeners", () => {
  it("returns no listeners for null input", () => {
    expect(parseListeners(null)).toEqual([]);
  });

  it("returns no listeners for empty input", () => {
    expect(parseListeners("")).toEqual([]);
  });

  it("reads protocol, address, port, exposure, process and pid from one line", () => {
    const listeners = parseListeners(
      'tcp   LISTEN 0      4096       127.0.0.1:2019       0.0.0.0:*    users:(("caddy",pid=1412,fd=9))\n',
    );
    expect(listeners).toEqual([
      {
        protocol: "tcp",
        address: "127.0.0.1",
        port: 2019,
        exposure: "loopback",
        process: "caddy",
        pid: 1412,
      },
    ]);
  });

  it("unbrackets IPv6 addresses", () => {
    const listeners = parseListeners(
      [
        'tcp   LISTEN 0      128             [::]:22            [::]:*    users:(("sshd",pid=1023,fd=4))',
        'tcp   LISTEN 0      4096  [fd7a:115c:a1e0::4d01:c07]:52001  [::]:*  users:(("tailscaled",pid=812,fd=24))',
      ].join("\n"),
    );
    expect(listeners).toEqual([
      {
        protocol: "tcp",
        address: "::",
        port: 22,
        exposure: "wildcard",
        process: "sshd",
        pid: 1023,
      },
      {
        protocol: "tcp",
        address: "fd7a:115c:a1e0::4d01:c07",
        port: 52001,
        exposure: "tailnet",
        process: "tailscaled",
        pid: 812,
      },
    ]);
  });

  it("reads a udp socket and a * bind", () => {
    const listeners = parseListeners(
      'udp   UNCONN 0      0                  *:5353             *:*    users:(("avahi-daemon",pid=640,fd=12))',
    );
    expect(listeners).toEqual([
      {
        protocol: "udp",
        address: "*",
        port: 5353,
        exposure: "wildcard",
        process: "avahi-daemon",
        pid: 640,
      },
    ]);
  });

  it("leaves process and pid null when ss shows no users column", () => {
    const listeners = parseListeners(
      "tcp   LISTEN 0      4096       10.0.0.5:8443       0.0.0.0:*",
    );
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({
      protocol: "tcp",
      address: "10.0.0.5",
      port: 8443,
      exposure: "lan",
      process: null,
      pid: null,
    });
  });

  it("drops a repeated protocol+address+port", () => {
    const listeners = parseListeners(
      [
        'tcp   LISTEN 0      4096       0.0.0.0:443       0.0.0.0:*    users:(("caddy",pid=1412,fd=7))',
        'tcp   LISTEN 0      4096       0.0.0.0:443       0.0.0.0:*    users:(("caddy",pid=1412,fd=8))',
      ].join("\n"),
    );
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({
      protocol: "tcp",
      address: "0.0.0.0",
      port: 443,
    });
  });

  it("keeps tcp and udp on the same address and port as two listeners", () => {
    const listeners = parseListeners(
      [
        'tcp   LISTEN 0      32     192.168.122.1:53         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=6))',
        'udp   UNCONN 0      0      192.168.122.1:53         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=5))',
      ].join("\n"),
    );
    expect(listeners.map((entry) => entry.protocol).sort()).toEqual([
      "tcp",
      "udp",
    ]);
  });

  it("keeps the same port on two different addresses", () => {
    const listeners = parseListeners(
      [
        'tcp   LISTEN 0      4096       127.0.0.1:3001       0.0.0.0:*    users:(("docker-proxy",pid=2211,fd=4))',
        'tcp   LISTEN 0      4096      172.18.0.1:3001       0.0.0.0:*    users:(("docker-proxy",pid=2219,fd=4))',
      ].join("\n"),
    );
    expect(listeners).toHaveLength(2);
  });

  it("sorts by port numerically, then by address", () => {
    const listeners = parseListeners(
      [
        'tcp   LISTEN 0      4096       127.0.0.1:9090       0.0.0.0:*    users:(("prometheus",pid=3120,fd=7))',
        'tcp   LISTEN 0      4096       127.0.0.1:443        0.0.0.0:*    users:(("a",pid=1,fd=1))',
        'tcp   LISTEN 0      4096       10.0.0.9:443         0.0.0.0:*    users:(("b",pid=2,fd=1))',
        'tcp   LISTEN 0      4096       127.0.0.1:80         0.0.0.0:*    users:(("c",pid=3,fd=1))',
      ].join("\n"),
    );
    expect(listeners.map((entry) => `${entry.address}:${entry.port}`)).toEqual([
      "127.0.0.1:80",
      "10.0.0.9:443",
      "127.0.0.1:443",
      "127.0.0.1:9090",
    ]);
  });

  it("reads every fixture socket once, in port order", () => {
    const listeners = parseListeners(fixture("ss.txt"));
    expect(listeners).toHaveLength(26);
    expect(listeners.map((entry) => entry.port)).toEqual([
      22, 22, 53, 53, 53, 2019, 3001, 3001, 3003, 3012, 3100, 4010, 4011, 5433,
      6380, 7700, 8080, 9090, 9093, 9100, 20241, 20243, 27018, 41641, 41641,
      52001,
    ]);
  });

  it("classifies the fixture's published database ports as wildcard docker-proxy binds", () => {
    const listeners = parseListeners(fixture("ss.txt"));
    for (const port of [5433, 6380, 27018]) {
      expect(listenerAt(listeners, "tcp", port)).toEqual([
        expect.objectContaining({
          address: "0.0.0.0",
          exposure: "wildcard",
          process: "docker-proxy",
        }),
      ]);
    }
  });

  it("classifies the fixture's agent, bridge and resolver binds", () => {
    const listeners = parseListeners(fixture("ss.txt"));
    expect(listenerAt(listeners, "tcp", 4010)).toEqual([
      {
        protocol: "tcp",
        address: "100.88.12.7",
        port: 4010,
        exposure: "tailnet",
        process: "forge-agent",
        pid: 1530,
      },
    ]);
    const bridged = listenerAt(listeners, "tcp", 3001).find(
      (entry) => entry.address === "172.18.0.1",
    );
    expect(bridged).toMatchObject({ exposure: "bridge", pid: 2219 });
    const resolver = listenerAt(listeners, "udp", 53).find(
      (entry) => entry.process === "systemd-resolve",
    );
    expect(resolver).toMatchObject({ exposure: "loopback", pid: 701 });
  });

  it("produces listeners that satisfy the wire schema", () => {
    const listeners = parseListeners(fixture("ss.txt"));
    expect(forgeNetworkSnapshotSchema.safeParse({ listeners }).success).toBe(
      true,
    );
  });
});

describe("parseListeners on interface-bound sockets", () => {
  function parseOne(local: string): ForgeListener {
    const listeners = parseListeners(
      `udp   UNCONN 0      0      ${local}         0.0.0.0:*    users:(("proc",pid=42,fd=5))`,
    );
    const [only] = listeners;
    if (!only || listeners.length !== 1) {
      throw new Error(`expected one listener, got ${listeners.length}`);
    }
    return only;
  }

  it("strips the zone and brackets from the address", () => {
    const parsed = [
      "0.0.0.0%virbr0:67",
      "192.168.1.65%eno1:68",
      "[fe80::1]%eno1:546",
      "[fd7a:115c:a1e0::1]%tailscale0:54362",
      "[::]%eno1:546",
    ].map((local) => {
      const { address, port } = parseOne(local);
      return { address, port };
    });
    expect(parsed).toEqual([
      { address: "0.0.0.0", port: 67 },
      { address: "192.168.1.65", port: 68 },
      { address: "fe80::1", port: 546 },
      { address: "fd7a:115c:a1e0::1", port: 54362 },
      { address: "::", port: 546 },
    ]);
  });

  it("keeps protocol, process and pid of an interface-bound socket", () => {
    expect(
      parseListeners(
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=3))',
      ),
    ).toEqual([
      {
        protocol: "udp",
        address: "0.0.0.0",
        port: 67,
        exposure: "bridge",
        process: "dnsmasq",
        pid: 1880,
      },
    ]);
  });

  const SCOPED_WILDCARDS: Array<[string, ForgeListener["exposure"]]> = [
    ["lo", "loopback"],
    ["tailscale0", "tailnet"],
    ["tailscale1", "tailnet"],
    ["virbr0", "bridge"],
    ["virbr12", "bridge"],
    ["br-3f2a9c1d7e40", "bridge"],
    ["docker0", "bridge"],
    ["veth3a91c2e", "bridge"],
    ["eno1", "lan"],
    ["enp4s0", "lan"],
    ["wlan0", "lan"],
  ];

  it.each(SCOPED_WILDCARDS)(
    "classifies a wildcard bound to %s as %s",
    (iface, exposure) => {
      expect(parseOne(`0.0.0.0%${iface}:67`).exposure).toBe(exposure);
      expect(parseOne(`[::]%${iface}:67`).exposure).toBe(exposure);
      expect(parseOne(`*%${iface}:67`).exposure).toBe(exposure);
    },
  );

  it("does not take an interface merely starting with lo for loopback", () => {
    expect(parseOne("0.0.0.0%lowpan0:67").exposure).toBe("lan");
  });

  it("classifies a non-wildcard address by the address, not its interface", () => {
    expect(parseOne("192.168.1.65%eno1:68").exposure).toBe("lan");
    expect(parseOne("[fe80::1]%eno1:546").exposure).toBe("lan");
    expect(parseOne("[fd7a:115c:a1e0::1]%tailscale0:54362").exposure).toBe(
      "tailnet",
    );
    expect(parseOne("[fe80::1]%tailscale0:546").exposure).toBe("lan");
    expect(parseOne("[fe80::1]%virbr0:546").exposure).toBe("lan");
    expect(parseOne("[fd7a:115c:a1e0::1]%eno1:54362").exposure).toBe("tailnet");
    expect(parseOne("127.0.0.53%lo:53").exposure).toBe("loopback");
  });

  it("still classifies an unscoped wildcard as wildcard", () => {
    expect(parseOne("0.0.0.0:67").exposure).toBe("wildcard");
    expect(parseOne("[::]:67").exposure).toBe("wildcard");
    expect(parseOne("*:67").exposure).toBe("wildcard");
  });

  it("keeps the same wildcard address and port on two interfaces apart", () => {
    const listeners = parseListeners(
      [
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=3))',
        'udp   UNCONN 0      0      0.0.0.0%eno1:67           0.0.0.0:*    users:(("dhcpd",pid=1900,fd=3))',
      ].join("\n"),
    );
    expect(listeners).toHaveLength(2);
    expect(
      listeners
        .map(({ address, port, exposure, pid }) => ({
          address,
          port,
          exposure,
          pid,
        }))
        .sort((a, b) => (a.pid ?? 0) - (b.pid ?? 0)),
    ).toEqual([
      { address: "0.0.0.0", port: 67, exposure: "bridge", pid: 1880 },
      { address: "0.0.0.0", port: 67, exposure: "lan", pid: 1900 },
    ]);
  });

  it("keeps two interfaces of the same exposure apart", () => {
    const listeners = parseListeners(
      [
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=3))',
        'udp   UNCONN 0      0      0.0.0.0%virbr1:67         0.0.0.0:*    users:(("dnsmasq",pid=1881,fd=3))',
      ].join("\n"),
    );
    expect(listeners).toHaveLength(2);
  });

  it("keeps an unscoped wildcard apart from a scoped one on the same port", () => {
    const listeners = parseListeners(
      [
        'udp   UNCONN 0      0      0.0.0.0:67                0.0.0.0:*    users:(("dhcpd",pid=1900,fd=3))',
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=3))',
      ].join("\n"),
    );
    expect(listeners.map((entry) => entry.exposure).sort()).toEqual([
      "bridge",
      "wildcard",
    ]);
  });

  it("collapses exact duplicates on one interface", () => {
    const listeners = parseListeners(
      [
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=3))',
        'udp   UNCONN 0      0      0.0.0.0%virbr0:67         0.0.0.0:*    users:(("dnsmasq",pid=1880,fd=4))',
      ].join("\n"),
    );
    expect(listeners).toHaveLength(1);
  });
});

describe("parseLinks", () => {
  const links = parseLinks(fixture("ip-link.json"), fixture("ip-addr.json"));

  it("returns one link per fixture interface", () => {
    expect(links.map((entry) => entry.name).sort()).toEqual(
      [
        "lo",
        "enp4s0",
        "enp5s0",
        "docker0",
        "forge-apps",
        "tailscale0",
        "virbr0",
        "vnet0",
        "veth3a91c2e",
        "veth7b02d4f",
        "veth9e15a60",
        "vethc2f8b31",
      ].sort(),
    );
  });

  it("reads the loopback with no MAC and its host-scope addresses", () => {
    expect(link(links, "lo")).toEqual({
      name: "lo",
      kind: "loopback",
      state: "UNKNOWN",
      mac: null,
      mtu: 65536,
      master: null,
      addresses: [
        {
          family: "inet",
          address: "127.0.0.1",
          prefixLength: 8,
          scope: "host",
        },
        { family: "inet6", address: "::1", prefixLength: 128, scope: "host" },
      ],
      rxBytes: 912345678901,
      txBytes: 912345678901,
      rxErrors: 0,
      txErrors: 0,
      rxDropped: 0,
      txDropped: 0,
    });
  });

  it("reads an ether link with no info_kind as physical, with its counters", () => {
    expect(link(links, "enp4s0")).toEqual({
      name: "enp4s0",
      kind: "physical",
      state: "UP",
      mac: "a8:a1:59:3c:42:7e",
      mtu: 1500,
      master: null,
      addresses: [
        {
          family: "inet",
          address: "192.168.1.50",
          prefixLength: 24,
          scope: "global",
        },
        {
          family: "inet6",
          address: "fe80::aaa1:59ff:fe3c:427e",
          prefixLength: 64,
          scope: "link",
        },
      ],
      rxBytes: 3843987654321,
      txBytes: 1876543210987,
      rxErrors: 0,
      txErrors: 0,
      rxDropped: 1287,
      txDropped: 0,
    });
  });

  it("reads a down physical link with no addresses", () => {
    expect(link(links, "enp5s0")).toMatchObject({
      kind: "physical",
      state: "DOWN",
      addresses: [],
    });
  });

  it("reads bridges by info_kind", () => {
    expect(link(links, "docker0").kind).toBe("bridge");
    expect(link(links, "forge-apps").kind).toBe("bridge");
    expect(link(links, "virbr0").kind).toBe("bridge");
  });

  it("reads tailscale0 (tun) as a tunnel with its tailnet addresses", () => {
    expect(link(links, "tailscale0")).toMatchObject({
      kind: "tunnel",
      mtu: 1280,
      addresses: [
        {
          family: "inet",
          address: "100.88.12.7",
          prefixLength: 32,
          scope: "global",
        },
        {
          family: "inet6",
          address: "fd7a:115c:a1e0::4d01:c07",
          prefixLength: 128,
          scope: "global",
        },
      ],
    });
  });

  it("reads a vnet-named tun as virtual, with its master bridge", () => {
    expect(link(links, "vnet0")).toMatchObject({
      kind: "virtual",
      master: "virbr0",
      mac: "fe:54:00:c4:21:9b",
    });
  });

  it("reads veths with their bridge master", () => {
    for (const name of [
      "veth3a91c2e",
      "veth7b02d4f",
      "veth9e15a60",
      "vethc2f8b31",
    ]) {
      expect(link(links, name)).toMatchObject({
        kind: "veth",
        master: "forge-apps",
      });
    }
  });

  function single(
    entry: Record<string, unknown>,
    name: string,
  ): ForgeNetworkLink {
    const parsed = parseLinks(
      JSON.stringify([{ ifindex: 9, ifname: name, operstate: "UP", ...entry }]),
      JSON.stringify([]),
    );
    expect(parsed).toHaveLength(1);
    return link(parsed, name);
  }

  it("maps every tunnel info_kind to tunnel", () => {
    for (const kind of ["tun", "wireguard", "ipip", "gre", "sit", "vxlan"]) {
      expect(
        single({ link_type: "none", linkinfo: { info_kind: kind } }, "t0").kind,
      ).toBe("tunnel");
    }
  });

  it("maps a vnet-named link of any tunnel kind to virtual", () => {
    for (const kind of ["tun", "wireguard", "vxlan"]) {
      expect(
        single({ link_type: "ether", linkinfo: { info_kind: kind } }, "vnet3")
          .kind,
      ).toBe("virtual");
    }
  });

  it("maps any other info_kind to virtual, even on an ether link", () => {
    for (const kind of ["macvlan", "bond", "dummy", "vlan"]) {
      expect(
        single({ link_type: "ether", linkinfo: { info_kind: kind } }, "x0")
          .kind,
      ).toBe("virtual");
    }
  });

  it("maps a link with no info_kind and a non-ether link_type to virtual", () => {
    expect(single({ link_type: "none" }, "x1").kind).toBe("virtual");
  });

  it("maps link_type loopback to loopback regardless of name", () => {
    expect(single({ link_type: "loopback" }, "weird-lo").kind).toBe("loopback");
  });

  it("defaults every counter to 0 when stats64 is absent", () => {
    expect(single({ link_type: "ether" }, "nostats")).toMatchObject({
      rxBytes: 0,
      txBytes: 0,
      rxErrors: 0,
      txErrors: 0,
      rxDropped: 0,
      txDropped: 0,
    });
  });

  it("reads error counters from stats64", () => {
    const parsed = single(
      {
        link_type: "ether",
        stats64: {
          rx: { bytes: 10, errors: 3, dropped: 4 },
          tx: { bytes: 20, errors: 5, dropped: 6 },
        },
      },
      "errs",
    );
    expect(parsed).toMatchObject({
      rxBytes: 10,
      txBytes: 20,
      rxErrors: 3,
      txErrors: 5,
      rxDropped: 4,
      txDropped: 6,
    });
  });

  it("keeps only inet and inet6 addresses", () => {
    const parsed = parseLinks(
      JSON.stringify([
        { ifindex: 2, ifname: "eth0", operstate: "UP", link_type: "ether" },
      ]),
      JSON.stringify([
        {
          ifindex: 2,
          ifname: "eth0",
          addr_info: [
            {
              family: "inet",
              local: "10.1.2.3",
              prefixlen: 24,
              scope: "global",
            },
            { family: "link", local: "aa:bb", prefixlen: 0, scope: "link" },
            { family: "mpls", local: "100", prefixlen: 0, scope: "global" },
          ],
        },
      ]),
    );
    expect(link(parsed, "eth0").addresses).toEqual([
      {
        family: "inet",
        address: "10.1.2.3",
        prefixLength: 24,
        scope: "global",
      },
    ]);
  });

  it("returns no links for invalid link JSON", () => {
    expect(parseLinks("not json", fixture("ip-addr.json"))).toEqual([]);
  });

  it("returns no links for null link input", () => {
    expect(parseLinks(null, null)).toEqual([]);
  });

  it("produces links that satisfy the wire schema", () => {
    expect(forgeNetworkSnapshotSchema.safeParse({ links }).success).toBe(true);
  });
});

describe("parseTailnet", () => {
  const tailnet = parseTailnet(fixture("tailscale.json"));

  it("reads the backend state and tailnet name", () => {
    expect(tailnet?.state).toBe("Running");
    expect(tailnet?.tailnet).toBe("owner@github");
  });

  it("reads self with the trailing dot stripped and Go zero time as null", () => {
    expect(tailnet?.self).toMatchObject({
      id: "n1CNTRL",
      hostName: "forge",
      dnsName: "forge.tail4c1e2.ts.net",
      os: "linux",
      addresses: ["100.88.12.7", "fd7a:115c:a1e0::4d01:c07"],
      online: true,
      lastSeen: null,
      relay: "mad",
      directAddress: null,
      exitNode: false,
      tags: ["tag:server"],
    });
  });

  it("orders peers online first, then by host name", () => {
    expect(tailnet?.peers.map((entry) => entry.hostName)).toEqual([
      "denizs-iphone",
      "denizs-macbook-pro",
      "hetzner-dr",
      "living-room-tv",
      "pi-cloud",
      "recovery-drive",
    ]);
  });

  it("reads a direct peer with its endpoint and counters", () => {
    expect(peer(tailnet?.peers ?? [], "denizs-macbook-pro")).toEqual({
      id: "n2CNTRL",
      hostName: "denizs-macbook-pro",
      dnsName: "denizs-macbook-pro.tail4c1e2.ts.net",
      os: "macOS",
      addresses: ["100.101.44.18", "fd7a:115c:a1e0::e801:2c12"],
      online: true,
      lastSeen: null,
      rxBytes: 4321098765,
      txBytes: 987654321,
      relay: "mad",
      directAddress: "198.51.100.23:41641",
      exitNode: false,
      tags: [],
    });
  });

  it("reports a relayed peer (empty CurAddr) with a null direct address", () => {
    expect(peer(tailnet?.peers ?? [], "denizs-iphone")).toMatchObject({
      directAddress: null,
      relay: "fra",
    });
  });

  it("keeps a real LastSeen on an offline peer", () => {
    const pi = peer(tailnet?.peers ?? [], "pi-cloud");
    expect(pi.online).toBe(false);
    expect(instant(pi.lastSeen)).toBe(Date.parse("2026-12-17T21:42:03Z"));
    expect(pi.tags).toEqual(["tag:server"]);
  });

  it("reads multiple tags", () => {
    expect(peer(tailnet?.peers ?? [], "hetzner-dr").tags).toEqual([
      "tag:server",
      "tag:dr",
    ]);
  });

  it("returns null for null input", () => {
    expect(parseTailnet(null)).toBeNull();
  });

  it("returns null for text that is not JSON", () => {
    expect(parseTailnet("Tailscale is stopped.")).toBeNull();
  });

  it("returns null for JSON that is not a status object", () => {
    expect(parseTailnet("[1,2,3]")).toBeNull();
  });

  it("reads a logged-out daemon with no self and no peers", () => {
    expect(
      parseTailnet(JSON.stringify({ BackendState: "NeedsLogin" })),
    ).toEqual({ state: "NeedsLogin", tailnet: null, self: null, peers: [] });
  });

  it("produces a tailnet that satisfies the wire schema", () => {
    expect(forgeNetworkSnapshotSchema.safeParse({ tailnet }).success).toBe(
      true,
    );
  });
});

describe("parseUpnp", () => {
  it("reads the external address and every mapping from the fixture", () => {
    expect(parseUpnp(fixture("upnpc.txt"))).toEqual({
      externalAddress: "203.0.113.42",
      mappings: [
        {
          protocol: "tcp",
          externalPort: 5433,
          internalAddress: "192.168.1.50",
          internalPort: 5433,
          description: "deniz-cloud postgres",
          leaseSeconds: 3412,
        },
        {
          protocol: "tcp",
          externalPort: 27018,
          internalAddress: "192.168.1.50",
          internalPort: 27018,
          description: "deniz-cloud mongodb",
          leaseSeconds: 3409,
        },
        {
          protocol: "tcp",
          externalPort: 6380,
          internalAddress: "192.168.1.50",
          internalPort: 6380,
          description: "deniz-cloud redis",
          leaseSeconds: 118,
        },
        {
          protocol: "udp",
          externalPort: 41641,
          internalAddress: "192.168.1.50",
          internalPort: 41641,
          description: "Tailscale",
          leaseSeconds: 0,
        },
        {
          protocol: "tcp",
          externalPort: 8096,
          internalAddress: "192.168.1.64",
          internalPort: 8096,
          description: "Jellyfin",
          leaseSeconds: 0,
        },
      ],
    });
  });

  it("reads differing external and internal ports", () => {
    const upnp = parseUpnp(
      "ExternalIPAddress = 198.51.100.9\n 0 TCP  2222->192.168.1.50:22  'ssh' '' 600\n",
    );
    expect(upnp?.mappings).toEqual([
      {
        protocol: "tcp",
        externalPort: 2222,
        internalAddress: "192.168.1.50",
        internalPort: 22,
        description: "ssh",
        leaseSeconds: 600,
      },
    ]);
  });

  it("returns null for null input", () => {
    expect(parseUpnp(null)).toBeNull();
  });

  it("returns null when there is no external address and no mapping", () => {
    expect(
      parseUpnp(
        "upnpc : miniupnpc library test client, version 2.2.6.\nNo IGD UPnP Device found on the network !\n",
      ),
    ).toBeNull();
  });

  it("returns the external address alone when the router has no mappings", () => {
    expect(
      parseUpnp(
        "Found valid IGD : http://192.168.1.1:5000/ctl/IPConn\nExternalIPAddress = 203.0.113.42\n i protocol exPort->inAddr:inPort description remoteHost leaseTime\nGetGenericPortMappingEntry() returned 713 (SpecifiedArrayIndexInvalid)\n",
      ),
    ).toEqual({ externalAddress: "203.0.113.42", mappings: [] });
  });

  it("returns mappings with a null external address when none was reported", () => {
    const upnp = parseUpnp(
      " 0 UDP 41641->192.168.1.50:41641 'Tailscale' '' 0\n",
    );
    expect(upnp?.externalAddress).toBeNull();
    expect(upnp?.mappings).toHaveLength(1);
    expect(upnp?.mappings[0]).toMatchObject({
      protocol: "udp",
      externalPort: 41641,
      leaseSeconds: 0,
    });
  });
});

describe("parseDns", () => {
  const answers = parseDns(fixture("dns.tsv"));
  const values = (name: string, type: string) =>
    answers.find((entry) => entry.name === name && entry.type === type)?.values;

  it("groups the fixture into one answer per name and type", () => {
    expect(answers).toHaveLength(9);
  });

  it("collects several A values for one name in order", () => {
    expect(values("api.denizlg24.com", "A")).toEqual([
      "104.21.48.12",
      "172.67.161.30",
    ]);
    expect(values("forge.denizlg24.com", "A")).toEqual([
      "104.21.48.12",
      "172.67.161.30",
    ]);
  });

  it("reads single A answers", () => {
    expect(values("postgres.denizlg24.com", "A")).toEqual(["203.0.113.42"]);
    expect(values("redis.denizlg24.com", "A")).toEqual(["198.51.100.7"]);
  });

  it("strips the quotes off TXT values", () => {
    expect(values("_active-site-forge.denizlg24.com", "TXT")).toEqual(["home"]);
  });

  it("reports an empty value as an empty values list", () => {
    expect(values("_active-site-pi.denizlg24.com", "TXT")).toEqual([]);
  });

  it("drops CNAME hops from A answers", () => {
    const parsed = parseDns(
      [
        "www.example.com\tA\texample.cdn.cloudflare.net.",
        "www.example.com\tA\t104.16.1.1",
        "www.example.com\tA\t104.16.2.2",
      ].join("\n"),
    );
    expect(parsed).toEqual([
      {
        name: "www.example.com",
        type: "A",
        values: ["104.16.1.1", "104.16.2.2"],
      },
    ]);
  });

  it("keeps the same name's A and AAAA answers apart", () => {
    const parsed = parseDns(
      ["h.example.com\tA\t192.0.2.1", "h.example.com\tAAAA\t2001:db8::1"].join(
        "\n",
      ),
    );
    expect(parsed).toHaveLength(2);
    expect(parsed.find((entry) => entry.type === "AAAA")?.values).toEqual([
      "2001:db8::1",
    ]);
    expect(parsed.find((entry) => entry.type === "A")?.values).toEqual([
      "192.0.2.1",
    ]);
  });

  it("keeps CNAME answers", () => {
    expect(parseDns("w.example.com\tCNAME\tother.example.net.")).toEqual([
      expect.objectContaining({ name: "w.example.com", type: "CNAME" }),
    ]);
  });

  it("skips unknown record types", () => {
    expect(
      parseDns(
        [
          "m.example.com\tMX\t10 mail.example.com.",
          "m.example.com\tSRV\t1 1 1 x.",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("returns no answers for null input", () => {
    expect(parseDns(null)).toEqual([]);
  });
});

describe("parseTunnels", () => {
  const tunnels = parseTunnels(fixture("tunnels.txt"), fixtureMetrics());

  it("reads one tunnel per systemd block, sorted by unit", () => {
    expect(tunnels.map((entry) => entry.unit)).toEqual([
      EDGE_UNIT,
      PLATFORM_UNIT,
      DR_UNIT,
    ]);
  });

  it("reads a running tunnel with its metrics", () => {
    const edge = tunnel(tunnels, EDGE_UNIT);
    expect(edge).toMatchObject({
      state: "active",
      subState: "running",
      restarts: 0,
      metricsAddress: "127.0.0.1:20241",
      connections: 4,
      requests: 1_842_377,
      requestErrors: 214,
      edgeLocations: ["lis01", "mad05", "mad06"],
    });
    expect(instant(edge.since)).toBe(Date.parse("2026-12-17T08:02:11Z"));
    expect(cloudDateTimeSchema.safeParse(edge.since).success).toBe(true);
  });

  it("reads NRestarts and the second unit's own metrics", () => {
    const platform = tunnel(tunnels, PLATFORM_UNIT);
    expect(platform).toMatchObject({
      restarts: 3,
      metricsAddress: "127.0.0.1:20243",
      connections: 2,
      requests: 412_088,
      requestErrors: 9,
      edgeLocations: ["lis01", "mad05"],
    });
    expect(instant(platform.since)).toBe(Date.parse("2026-12-19T06:41:57Z"));
  });

  it("reads a dead unit with no metrics file: n/a since, null counters, no edges", () => {
    expect(tunnel(tunnels, DR_UNIT)).toEqual({
      unit: DR_UNIT,
      state: "inactive",
      subState: "dead",
      since: null,
      restarts: 0,
      metricsAddress: "127.0.0.1:20242",
      connections: null,
      edgeLocations: [],
      requests: null,
      requestErrors: null,
    });
  });

  it("sorts by unit whatever the input order", () => {
    const reversed = fixture("tunnels.txt")
      .split(/\n\s*\n/)
      .filter((block) => block.trim() !== "")
      .reverse()
      .join("\n\n");
    expect(
      parseTunnels(reversed, fixtureMetrics()).map((entry) => entry.unit),
    ).toEqual([EDGE_UNIT, PLATFORM_UNIT, DR_UNIT]);
  });

  it("ignores metrics when they are not supplied at all", () => {
    const bare = parseTunnels(fixture("tunnels.txt"), {});
    for (const entry of bare) {
      expect(entry.connections).toBeNull();
      expect(entry.requests).toBeNull();
      expect(entry.requestErrors).toBeNull();
      expect(entry.edgeLocations).toEqual([]);
    }
  });

  it("counts only edge locations whose current value is 1, distinct and sorted", () => {
    const parsed = parseTunnels(
      [
        "Id=t.service",
        "ActiveState=active",
        "SubState=running",
        "ActiveEnterTimestamp=n/a",
        "NRestarts=0",
        "ExecStart={ path=/usr/bin/cloudflared ; argv[]=/usr/bin/cloudflared --metrics 127.0.0.1:20250 tunnel run ; }",
      ].join("\n"),
      {
        "t.service": [
          'cloudflared_tunnel_server_locations{connection_id="0",edge_location="zrh01"} 1',
          'cloudflared_tunnel_server_locations{connection_id="1",edge_location="ams02"} 1',
          'cloudflared_tunnel_server_locations{connection_id="2",edge_location="zrh01"} 1',
          'cloudflared_tunnel_server_locations{connection_id="3",edge_location="fra10"} 0',
        ].join("\n"),
      },
    );
    expect(parsed[0]?.edgeLocations).toEqual(["ams02", "zrh01"]);
  });

  it("leaves the metrics address null when ExecStart has no --metrics", () => {
    const parsed = parseTunnels(
      [
        "Id=plain.service",
        "ActiveState=active",
        "SubState=running",
        "ActiveEnterTimestamp=Fri 2026-12-19 06:41:57 UTC",
        "NRestarts=1",
        "ExecStart={ path=/usr/bin/cloudflared ; argv[]=/usr/bin/cloudflared tunnel run ; }",
      ].join("\n"),
      {},
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      unit: "plain.service",
      metricsAddress: null,
      restarts: 1,
    });
  });

  it("produces tunnels that satisfy the wire schema", () => {
    expect(forgeNetworkSnapshotSchema.safeParse({ tunnels }).success).toBe(
      true,
    );
  });
});

describe("buildNetworkSnapshot", () => {
  const collectedAt = "2026-12-19T10:00:00Z";
  const at = (ms: number) => new Date(Date.parse(collectedAt) + ms);

  it("uses a five minute stale window", () => {
    expect(NETWORK_STALE_AFTER_MS).toBe(5 * 60 * 1000);
  });

  it("builds a schema-valid snapshot from the fixture files", () => {
    const snapshot = buildNetworkSnapshot({
      files: fixtureFiles(),
      now: at(60_000),
    });
    expect(forgeNetworkSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });

  it("carries the collector's host, time and the parsed sections", () => {
    const snapshot = buildNetworkSnapshot({
      files: fixtureFiles(),
      now: at(60_000),
    });
    expect(snapshot.host).toBe("forge");
    expect(instant(snapshot.collectedAt)).toBe(Date.parse(collectedAt));
    expect(snapshot.publicAddress).toBe("203.0.113.42");
    expect(snapshot.links).toHaveLength(12);
    expect(snapshot.listeners).toHaveLength(26);
    expect(snapshot.tailnet?.peers).toHaveLength(6);
    expect(snapshot.upnp?.mappings).toHaveLength(5);
    expect(snapshot.dns).toHaveLength(9);
    expect(snapshot.tunnels.map((entry) => entry.unit)).toEqual([
      EDGE_UNIT,
      PLATFORM_UNIT,
      DR_UNIT,
    ]);
    expect(tunnel(snapshot.tunnels, EDGE_UNIT).connections).toBe(4);
  });

  it("reports every fixture tool as ok", () => {
    const snapshot = buildNetworkSnapshot({
      files: fixtureFiles(),
      now: at(60_000),
    });
    expect(
      snapshot.tools.map((tool) => [tool.name, tool.state]).sort(),
    ).toEqual(
      [
        ["dig", "ok"],
        ["ip-addr", "ok"],
        ["ip-link", "ok"],
        ["public-ip", "ok"],
        ["ss", "ok"],
        ["systemctl", "ok"],
        ["tailscale", "ok"],
        ["upnpc", "ok"],
      ].sort(),
    );
  });

  it("reports absent tools as missing and non-zero exits as failed", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({
        collected: collectedJson(collectedAt, {
          ss: { present: true, exitCode: 0 },
          upnpc: { present: true, exitCode: 1 },
          tailscale: { present: false, exitCode: null },
        }),
      }),
      now: at(0),
    });
    const state = (name: string) =>
      snapshot.tools.find((tool) => tool.name === name)?.state;
    expect(state("ss")).toBe("ok");
    expect(state("upnpc")).toBe("failed");
    expect(state("tailscale")).toBe("missing");
  });

  it("is fresh one minute after collection", () => {
    const snapshot = buildNetworkSnapshot({
      files: fixtureFiles(),
      now: at(60_000),
    });
    expect(snapshot.stale.stale).toBe(false);
    expect(snapshot.stale.ageSeconds).toBe(60);
  });

  it("is still fresh at exactly five minutes", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      now: at(5 * 60 * 1000),
    });
    expect(snapshot.stale.stale).toBe(false);
  });

  it("is stale past five minutes, naming the age in minutes", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      now: at(6 * 60 * 1000),
    });
    expect(snapshot.stale).toEqual({
      stale: true,
      ageSeconds: 360,
      reason: "Last collected 6 minutes ago",
    });
  });

  it("flags a snapshot with no collected.json as stale with the collector reason", () => {
    const snapshot = buildNetworkSnapshot({ files: emptyFiles(), now: at(0) });
    expect(snapshot.collectedAt).toBeNull();
    expect(snapshot.stale.stale).toBe(true);
    expect(snapshot.stale.reason).toBe(
      "The network collector has not produced output",
    );
    expect(forgeNetworkSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });

  it("takes the first IPv4 line of public-ip.txt as the public address", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({
        collected: collectedJson(collectedAt),
        publicIp:
          ";; communications error to 1.1.1.1#53: timed out\n2001:db8::42\n198.51.100.77\n203.0.113.1\n",
        upnpc: fixture("upnpc.txt"),
      }),
      now: at(0),
    });
    expect(snapshot.publicAddress).toBe("198.51.100.77");
  });

  it("falls back to the UPnP external address when public-ip.txt is absent", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({
        collected: collectedJson(collectedAt),
        upnpc: fixture("upnpc.txt"),
      }),
      now: at(0),
    });
    expect(snapshot.publicAddress).toBe("203.0.113.42");
  });

  it("falls back to the UPnP external address when public-ip.txt has no IPv4", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({
        collected: collectedJson(collectedAt),
        publicIp: ";; connection timed out; no servers could be reached\n",
        upnpc: "ExternalIPAddress = 198.51.100.200\n",
      }),
      now: at(0),
    });
    expect(snapshot.publicAddress).toBe("198.51.100.200");
  });

  it("has no public address when neither source has one", () => {
    const snapshot = buildNetworkSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      now: at(0),
    });
    expect(snapshot.publicAddress).toBeNull();
  });
});

describe("readNetwork", () => {
  const collectedAt = "2026-12-19T10:00:00Z";
  const oneMinuteLater = () => new Date(Date.parse(collectedAt) + 60_000);

  it("reads the fixture directory into a schema-valid snapshot", async () => {
    const snapshot = await readNetwork({
      dir: fixtureCopy(),
      now: oneMinuteLater,
    });
    expect(forgeNetworkSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.stale.stale).toBe(false);
  });

  it("matches buildNetworkSnapshot over the same files", async () => {
    const snapshot = await readNetwork({
      dir: fixtureCopy(),
      now: oneMinuteLater,
    });
    expect(snapshot).toEqual(
      buildNetworkSnapshot({ files: fixtureFiles(), now: oneMinuteLater() }),
    );
  });

  it("attaches each cloudflared-<unit>.prom file to its unit", async () => {
    const snapshot = await readNetwork({
      dir: fixtureCopy(),
      now: oneMinuteLater,
    });
    expect(tunnel(snapshot.tunnels, EDGE_UNIT)).toMatchObject({
      connections: 4,
      requests: 1_842_377,
    });
    expect(tunnel(snapshot.tunnels, PLATFORM_UNIT)).toMatchObject({
      connections: 2,
      requests: 412_088,
    });
    expect(tunnel(snapshot.tunnels, DR_UNIT).connections).toBeNull();
  });

  it("keys the metrics files by unit name", async () => {
    const files = await readNetworkFiles({ dir: fixtureCopy() });
    expect(Object.keys(files.tunnelMetrics).sort()).toEqual([
      EDGE_UNIT,
      PLATFORM_UNIT,
    ]);
  });

  it("returns an empty, schema-valid, stale snapshot for a missing directory", async () => {
    const snapshot = await readNetwork({
      dir: join(tempDir(), "does-not-exist"),
      now: oneMinuteLater,
    });
    expect(forgeNetworkSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot).toMatchObject({
      collectedAt: null,
      host: null,
      publicAddress: null,
      links: [],
      listeners: [],
      tailnet: null,
      tunnels: [],
      upnp: null,
      dns: [],
      tools: [],
    });
    expect(snapshot.stale.stale).toBe(true);
    expect(snapshot.stale.reason).toBe(
      "The network collector has not produced output",
    );
  });

  it("reports staleness against the injected clock", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "collected.json"), collectedJson(collectedAt));
    const snapshot = await readNetwork({
      dir,
      now: () => new Date(Date.parse(collectedAt) + 12 * 60 * 1000),
    });
    expect(snapshot.stale).toEqual({
      stale: true,
      ageSeconds: 720,
      reason: "Last collected 12 minutes ago",
    });
  });

  it("survives garbage in every file and still validates", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "collected.json"), collectedJson(collectedAt));
    for (const name of [
      "ip-link.json",
      "ip-addr.json",
      "tailscale.json",
      "ss.txt",
      "upnpc.txt",
      "dns.tsv",
      "tunnels.txt",
      "public-ip.txt",
    ]) {
      writeFileSync(join(dir, name), "{{{ not what you expected");
    }
    const snapshot = await readNetwork({ dir, now: oneMinuteLater });
    expect(forgeNetworkSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.links).toEqual([]);
    expect(snapshot.tailnet).toBeNull();
  });
});
