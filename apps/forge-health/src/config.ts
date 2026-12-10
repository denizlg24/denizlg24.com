import { PROBE_SPECS } from "./probes";

export interface ForgeHealthConfig {
  host: string;
  port: number;
  agentHealthUrl: string;
  dockerSocket: string;
  edgeUrl: string | null;
  tunnelReadyUrl: string | null;
  sampleIntervalMs: number;
}

/**
 * Same rule as the deploy agent's listener: loopback or the CGNAT range
 * Tailscale assigns, nothing wider. The sentinel is read over the tailnet, so
 * RFC1918 is deliberately not accepted here.
 */
export function isAllowedListenHost(host: string): boolean {
  if (host === "127.0.0.1" || host === "::1") return true;
  const octets = host.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = octets;
  if (a === 127) return true;
  return a === 100 && b >= 64 && b <= 127;
}

type Env = Record<string, string | undefined>;

function integerEnv(
  env: Env,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function urlEnv(env: Env, name: string): string | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be http or https`);
  }
  return parsed.toString();
}

export function forgeHealthConfigFromEnv(
  env: Env = process.env,
): ForgeHealthConfig {
  const host = env.FORGE_HEALTH_HOST?.trim();
  if (!host) throw new Error("FORGE_HEALTH_HOST is required");
  if (host === "0.0.0.0" || host === "::" || host === "*") {
    throw new Error("FORGE_HEALTH_HOST must not be a wildcard address");
  }
  if (!isAllowedListenHost(host)) {
    throw new Error(
      "FORGE_HEALTH_HOST must be a loopback or Tailscale CGNAT (100.64.0.0/10) address",
    );
  }

  const agentHealthUrl = urlEnv(env, "AGENT_HEALTH_URL");
  if (!agentHealthUrl) throw new Error("AGENT_HEALTH_URL is required");

  const dockerSocket = env.DOCKER_SOCKET?.trim() || "/var/run/docker.sock";
  if (!dockerSocket.startsWith("/")) {
    throw new Error("DOCKER_SOCKET must be an absolute path");
  }

  return {
    host,
    port: integerEnv(env, "FORGE_HEALTH_PORT", 4_011, 1, 65_535),
    agentHealthUrl,
    dockerSocket,
    edgeUrl: urlEnv(env, "EDGE_URL"),
    tunnelReadyUrl: urlEnv(env, "TUNNEL_READY_URL"),
    sampleIntervalMs: integerEnv(
      env,
      "SAMPLE_INTERVAL_MS",
      10_000,
      PROBE_SPECS.agent.timeoutMs,
      300_000,
    ),
  };
}
