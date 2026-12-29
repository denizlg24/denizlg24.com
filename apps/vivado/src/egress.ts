import type { Exec } from "./exec";
import { execOk } from "./exec";

export const EGRESS_NETWORK = "vivado-egress";
const BRIDGE = "br-vivado";
const CHAIN = "VIVADO-EGRESS";
const HELPER = "vivado-egress-rules";

/** Loopback, private, tailnet, link-local and unroutable: the host and its neighbours. */
const BLOCKED = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "224.0.0.0/4",
  "240.0.0.0/4",
];

// Refilled in one commit, so a helper killed halfway leaves no empty chain.
const RULES = `set -eu
bridge="$1"; shift
{ echo "*filter"; echo ":${CHAIN} - [0:0]"; for cidr in "$@"; do echo "-A ${CHAIN} -d $cidr -j DROP"; done; echo COMMIT; } | iptables-restore --noflush
iptables -C DOCKER-USER -i "$bridge" -j ${CHAIN} 2>/dev/null || iptables -I DOCKER-USER 1 -i "$bridge" -j ${CHAIN}
iptables -C INPUT -i "$bridge" -j DROP 2>/dev/null || iptables -I INPUT 1 -i "$bridge" -j DROP
ip6tables -C FORWARD -i "$bridge" -j DROP 2>/dev/null || ip6tables -I FORWARD 1 -i "$bridge" -j DROP
ip6tables -C INPUT -i "$bridge" -j DROP 2>/dev/null || ip6tables -I INPUT 1 -i "$bridge" -j DROP
iptables -S ${CHAIN}; iptables -S DOCKER-USER; iptables -S INPUT
`;

/** What the read-back lacks; empty when the boundary holds. */
export function missingRules(output: string): string[] {
  const rules = new Set(output.split("\n").map((line) => line.trim()));
  return [
    ...BLOCKED.map((cidr) => `-A ${CHAIN} -d ${cidr} -j DROP`),
    `-A DOCKER-USER -i ${BRIDGE} -j ${CHAIN}`,
    `-A INPUT -i ${BRIDGE} -j DROP`,
  ].filter((rule) => !rules.has(rule));
}

/**
 * The shell runs whatever a repository holds, from an address the LAN and the
 * tailnet trust. It may reach the Internet and nothing private.
 */
export async function ensureEgress(run: Exec, image: string): Promise<void> {
  const network = await run([
    "docker",
    "network",
    "inspect",
    "--format",
    '{{index .Options "com.docker.network.bridge.name"}}',
    EGRESS_NETWORK,
  ]);
  // On any other bridge the rules below would match nothing.
  if (network.code === 0 && network.stdout.trim() !== BRIDGE) {
    await execOk(run, ["docker", "network", "rm", EGRESS_NETWORK]);
  }
  if (network.code !== 0 || network.stdout.trim() !== BRIDGE) {
    await execOk(run, [
      "docker",
      "network",
      "create",
      "-o",
      `com.docker.network.bridge.name=${BRIDGE}`,
      EGRESS_NETWORK,
    ]);
  }
  await run(["docker", "rm", "-f", HELPER]);
  const output = await execOk(
    run,
    [
      "docker",
      "run",
      "--rm",
      "--name",
      HELPER,
      "--network=host",
      "--user=0:0",
      "--cap-drop=ALL",
      "--cap-add=NET_ADMIN",
      "--cap-add=NET_RAW",
      image,
      "sh",
      "-c",
      RULES,
      "sh",
      BRIDGE,
      ...BLOCKED,
    ],
    { timeoutMs: 60_000 },
  );
  const missing = missingRules(output);
  if (missing.length > 0) {
    throw new Error(`egress rules did not apply: ${missing.join("; ")}`);
  }
}
