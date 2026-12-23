import type { SmbAddress } from "./checks/smb";
import type { MountSpec } from "./checks/storage";

type Env = Record<string, string | undefined>;

/** A secret given inline in the env, or by the name of a systemd credential. */
export type SecretRef = { value: string } | { credential: string };

export interface ChecksConfig {
  credentialsDirectory: string | undefined;
  stateDir: string;
  readToken: SecretRef | null;
  heartbeatUrl: string | null;
  postgres: { credential: string } | null;
  mongo: { credential: string; mongotUrl: string | null } | null;
  redis: { instances: { name: string; credential: string }[] } | null;
  meili: { url: string } | null;
  s3: {
    endpoint: string;
    bucket: string;
    region: string;
    credential: string;
  } | null;
  storage: { metadataSocket: string | null; mounts: MountSpec[] } | null;
  scheduler: { url: string } | null;
  smb: SmbAddress | null;
  platformTunnelUrl: string | null;
  control: { apiUrl: string; token: SecretRef | null } | null;
  sites: { edgeUrl: string | null } | null;
  intervals: {
    engineMs: number;
    sitesMs: number;
    s3Ms: number;
    deepMs: number;
  };
}

function text(env: Env, name: string): string | null {
  return env[name]?.trim() || null;
}

function httpUrl(env: Env, name: string): string | null {
  const raw = text(env, name);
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

function interval(env: Env, name: string, fallback: number): number {
  const raw = text(env, name);
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < 1_000 || value > 3_600_000) {
    throw new Error(`${name} must be an integer from 1000 to 3600000`);
  }
  return value;
}

export function secretRef(env: Env, name: string): SecretRef | null {
  const value = text(env, name);
  if (value) return { value };
  const credential = text(env, `${name}_CREDENTIAL`);
  return credential ? { credential } : null;
}

export function parseRedisInstances(
  raw: string,
): { name: string; credential: string }[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [name, credential, ...rest] = entry.split("=");
      if (!name || !credential || rest.length > 0) {
        throw new Error(
          "REDIS_HEALTH_INSTANCES entries must look like name=credential",
        );
      }
      return { name: name.trim(), credential: credential.trim() };
    });
}

export function parseMounts(raw: string): MountSpec[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.lastIndexOf(":");
      const path = separator === -1 ? entry : entry.slice(0, separator);
      const fstype = separator === -1 ? null : entry.slice(separator + 1);
      if (!path.startsWith("/") || path === "/") {
        throw new Error("HEALTH_MOUNTS paths must be absolute and not /");
      }
      return { path: path.replace(/\/+$/, ""), fstype: fstype || null };
    });
}

export function parseSmbAddress(raw: string): SmbAddress {
  const match =
    /^(?:\[([0-9a-fA-F:]+)\]|([A-Za-z0-9.-]+))(?::(\d{1,5}))?$/.exec(raw);
  const host = match?.[1] ?? match?.[2];
  const port = Number(match?.[3] ?? 445);
  if (!host || port < 1 || port > 65_535) {
    throw new Error("SMB_HEALTH_ADDRESS must be host, host:port or [v6]:port");
  }
  return { host, port };
}

/**
 * Every group is opt-in: it exists only when its own settings are present, so
 * a host that runs no Redis or no S3 canary simply leaves them out.
 */
export function checksConfigFromEnv(env: Env = process.env): ChecksConfig {
  const apiUrl = httpUrl(env, "API_URL");
  const apiToken = secretRef(env, "FORGE_HEALTH_API_TOKEN");
  const redisInstances = parseRedisInstances(
    text(env, "REDIS_HEALTH_INSTANCES") ?? "",
  );
  const mounts = parseMounts(text(env, "HEALTH_MOUNTS") ?? "");
  const metadataSocket = text(env, "STORAGE_METADATA_SOCKET");
  if (metadataSocket && !metadataSocket.startsWith("/")) {
    throw new Error("STORAGE_METADATA_SOCKET must be an absolute path");
  }

  const s3Endpoint = httpUrl(env, "S3_HEALTH_ENDPOINT");
  const s3Bucket = text(env, "S3_HEALTH_BUCKET");
  const s3Credential = text(env, "S3_HEALTH_CREDENTIAL");
  if (s3Endpoint || s3Bucket || s3Credential) {
    if (!s3Endpoint || !s3Bucket || !s3Credential) {
      throw new Error(
        "S3_HEALTH_ENDPOINT, S3_HEALTH_BUCKET and S3_HEALTH_CREDENTIAL go together",
      );
    }
  }

  const postgresCredential = text(env, "POSTGRES_HEALTH_CREDENTIAL");
  const mongoCredential = text(env, "MONGO_HEALTH_CREDENTIAL");
  const mongotUrl = httpUrl(env, "MONGOT_READY_URL");
  const meiliUrl = httpUrl(env, "MEILI_HEALTH_URL");
  const schedulerUrl = httpUrl(env, "PICRON_HEALTH_URL");
  const smbAddress = text(env, "SMB_HEALTH_ADDRESS");
  const stateDir =
    text(env, "FORGE_HEALTH_STATE_DIR") ?? "/var/lib/forge-health";
  if (!stateDir.startsWith("/")) {
    throw new Error("FORGE_HEALTH_STATE_DIR must be an absolute path");
  }

  return {
    credentialsDirectory: text(env, "CREDENTIALS_DIRECTORY") ?? undefined,
    stateDir,
    readToken: secretRef(env, "FORGE_HEALTH_READ_TOKEN"),
    heartbeatUrl: httpUrl(env, "FORGE_HEALTH_HEARTBEAT_URL"),
    postgres: postgresCredential ? { credential: postgresCredential } : null,
    mongo: mongoCredential ? { credential: mongoCredential, mongotUrl } : null,
    redis: redisInstances.length > 0 ? { instances: redisInstances } : null,
    meili: meiliUrl ? { url: meiliUrl } : null,
    s3:
      s3Endpoint && s3Bucket && s3Credential
        ? {
            endpoint: s3Endpoint,
            bucket: s3Bucket,
            region: text(env, "S3_HEALTH_REGION") ?? "us-east-1",
            credential: s3Credential,
          }
        : null,
    storage:
      metadataSocket || mounts.length > 0 ? { metadataSocket, mounts } : null,
    scheduler: schedulerUrl ? { url: schedulerUrl } : null,
    smb: smbAddress ? parseSmbAddress(smbAddress) : null,
    platformTunnelUrl: httpUrl(env, "TUNNEL_PLATFORM_READY_URL"),
    control: apiUrl ? { apiUrl, token: apiToken } : null,
    sites:
      apiUrl && apiToken && env.FORGE_HEALTH_SITES?.trim() !== "off"
        ? {
            edgeUrl: httpUrl(env, "SITES_EDGE_URL") ?? httpUrl(env, "EDGE_URL"),
          }
        : null,
    intervals: {
      engineMs: interval(env, "ENGINE_INTERVAL_MS", 10_000),
      sitesMs: interval(env, "SITES_INTERVAL_MS", 30_000),
      s3Ms: interval(env, "S3_INTERVAL_MS", 60_000),
      deepMs: interval(env, "DEEP_INTERVAL_MS", 60_000),
    },
  };
}
