import { describe, expect, it } from "bun:test";

import {
  checksConfigFromEnv,
  parseMounts,
  parseRedisInstances,
  secretRef,
} from "./checks-config";

const TOKEN = "t".repeat(40);

/** Whether a base URL keeps a trailing slash is unspecified; compare without it. */
function bare(url: string | undefined): string | undefined {
  return url?.replace(/\/+$/, "");
}

describe("checksConfigFromEnv defaults", () => {
  it("enables no check group on an empty env", () => {
    const config = checksConfigFromEnv({});
    expect(config.postgres).toBeNull();
    expect(config.mongo).toBeNull();
    expect(config.redis).toBeNull();
    expect(config.meili).toBeNull();
    expect(config.s3).toBeNull();
    expect(config.storage).toBeNull();
    expect(config.scheduler).toBeNull();
    expect(config.platformTunnelUrl).toBeNull();
    expect(config.control).toBeNull();
    expect(config.sites).toBeNull();
    expect(config.heartbeatUrl).toBeNull();
    expect(config.readToken).toBeNull();
  });

  it("defaults the intervals to engines 10 s, sites 30 s, S3 60 s, deep 60 s", () => {
    expect(checksConfigFromEnv({}).intervals).toEqual({
      engineMs: 10_000,
      sitesMs: 30_000,
      s3Ms: 60_000,
      deepMs: 60_000,
    });
  });

  it("takes interval overrides from the env", () => {
    expect(
      checksConfigFromEnv({
        ENGINE_INTERVAL_MS: "5000",
        SITES_INTERVAL_MS: "15000",
        S3_INTERVAL_MS: "120000",
        DEEP_INTERVAL_MS: "90000",
      }).intervals,
    ).toEqual({
      engineMs: 5_000,
      sitesMs: 15_000,
      s3Ms: 120_000,
      deepMs: 90_000,
    });
  });

  it("defaults the state directory to /var/lib/forge-health", () => {
    expect(checksConfigFromEnv({}).stateDir).toBe("/var/lib/forge-health");
  });

  it("reads the state and credentials directories from the env", () => {
    const config = checksConfigFromEnv({
      FORGE_HEALTH_STATE_DIR: "/srv/state",
      CREDENTIALS_DIRECTORY: "/run/credentials/forge-health.service",
    });
    expect(config.stateDir).toBe("/srv/state");
    expect(config.credentialsDirectory).toBe(
      "/run/credentials/forge-health.service",
    );
  });

  it("treats an empty heartbeat URL as unset", () => {
    expect(
      checksConfigFromEnv({ FORGE_HEALTH_HEARTBEAT_URL: "" }).heartbeatUrl,
    ).toBeNull();
  });

  it("reads the heartbeat URL when set", () => {
    expect(
      checksConfigFromEnv({
        FORGE_HEALTH_HEARTBEAT_URL: "https://uptime.example.com/hb/abc",
      }).heartbeatUrl,
    ).toBe("https://uptime.example.com/hb/abc");
  });
});

describe("checksConfigFromEnv groups", () => {
  it("enables postgres from its credential name", () => {
    expect(
      checksConfigFromEnv({ POSTGRES_HEALTH_CREDENTIAL: "postgres-url" })
        .postgres,
    ).toEqual({ credential: "postgres-url" });
  });

  it("enables mongo with mongot when both are set", () => {
    expect(
      checksConfigFromEnv({
        MONGO_HEALTH_CREDENTIAL: "mongo-url",
        MONGOT_READY_URL: "http://127.0.0.1:8080/ready",
      }).mongo,
    ).toEqual({
      credential: "mongo-url",
      mongotUrl: "http://127.0.0.1:8080/ready",
    });
  });

  it("enables mongo without mongot", () => {
    expect(
      checksConfigFromEnv({ MONGO_HEALTH_CREDENTIAL: "mongo-url" }).mongo,
    ).toEqual({ credential: "mongo-url", mongotUrl: null });
  });

  it("enables redis from its instance list", () => {
    expect(
      checksConfigFromEnv({
        REDIS_HEALTH_INSTANCES: "shared=redis-shared,shortn=redis-shortn",
      }).redis,
    ).toEqual({
      instances: [
        { name: "shared", credential: "redis-shared" },
        { name: "shortn", credential: "redis-shortn" },
      ],
    });
  });

  it("enables meili from its URL", () => {
    const meili = checksConfigFromEnv({
      MEILI_HEALTH_URL: "http://127.0.0.1:7700",
    }).meili;
    expect(meili).not.toBeNull();
    expect(bare(meili?.url)).toBe("http://127.0.0.1:7700");
  });

  it("enables the S3 canary from its endpoint, bucket, region and credential", () => {
    const s3 = checksConfigFromEnv({
      S3_HEALTH_ENDPOINT: "http://127.0.0.1:9000",
      S3_HEALTH_BUCKET: "platform-health",
      S3_HEALTH_REGION: "us-east-1",
      S3_HEALTH_CREDENTIAL: "s3-canary",
    }).s3;
    expect(s3).not.toBeNull();
    expect({ ...s3, endpoint: bare(s3?.endpoint) }).toEqual({
      endpoint: "http://127.0.0.1:9000",
      bucket: "platform-health",
      region: "us-east-1",
      credential: "s3-canary",
    });
  });

  it("enables storage with the metadata socket and mounts", () => {
    expect(
      checksConfigFromEnv({
        STORAGE_METADATA_SOCKET: "/run/storage-metadata/metadata.sock",
        HEALTH_MOUNTS: "/mnt/ssd,/mnt/hdd:mergerfs",
      }).storage,
    ).toEqual({
      metadataSocket: "/run/storage-metadata/metadata.sock",
      mounts: [
        { path: "/mnt/ssd", fstype: null },
        { path: "/mnt/hdd", fstype: "mergerfs" },
      ],
    });
  });

  it("enables storage with mounts only", () => {
    expect(checksConfigFromEnv({ HEALTH_MOUNTS: "/mnt/ssd" }).storage).toEqual({
      metadataSocket: null,
      mounts: [{ path: "/mnt/ssd", fstype: null }],
    });
  });

  it("enables the scheduler from picron's health URL", () => {
    expect(
      checksConfigFromEnv({
        PICRON_HEALTH_URL: "http://127.0.0.1:3012/api/health",
      }).scheduler,
    ).toEqual({ url: "http://127.0.0.1:3012/api/health" });
  });

  it("reads the platform tunnel URL", () => {
    expect(
      checksConfigFromEnv({
        TUNNEL_PLATFORM_READY_URL: "http://127.0.0.1:20242/ready",
      }).platformTunnelUrl,
    ).toBe("http://127.0.0.1:20242/ready");
  });

  it("enables the control plane with a credential-named token", () => {
    const control = checksConfigFromEnv({
      API_URL: "http://127.0.0.1:3000",
      FORGE_HEALTH_API_TOKEN_CREDENTIAL: "api-token",
    }).control;
    expect(control).not.toBeNull();
    expect(bare(control?.apiUrl)).toBe("http://127.0.0.1:3000");
    expect(control?.token).toEqual({ credential: "api-token" });
  });

  it("enables the control plane with an inline token", () => {
    const control = checksConfigFromEnv({
      API_URL: "http://127.0.0.1:3000",
      FORGE_HEALTH_API_TOKEN: TOKEN,
    }).control;
    expect(control).not.toBeNull();
    expect(bare(control?.apiUrl)).toBe("http://127.0.0.1:3000");
    expect(control?.token).toEqual({ value: TOKEN });
  });

  it("enables sites through SITES_EDGE_URL when the control plane is set", () => {
    const sites = checksConfigFromEnv({
      API_URL: "http://127.0.0.1:3000",
      FORGE_HEALTH_API_TOKEN: TOKEN,
      EDGE_URL: "http://127.0.0.1:8080/",
      SITES_EDGE_URL: "http://127.0.0.1:8443/",
    }).sites;
    expect(sites).not.toBeNull();
    expect(bare(sites?.edgeUrl ?? undefined)).toBe("http://127.0.0.1:8443");
  });

  it("probes sites through EDGE_URL when SITES_EDGE_URL is unset", () => {
    const sites = checksConfigFromEnv({
      API_URL: "http://127.0.0.1:3000",
      FORGE_HEALTH_API_TOKEN: TOKEN,
      EDGE_URL: "http://127.0.0.1:8080/",
    }).sites;
    expect(sites).not.toBeNull();
    expect(bare(sites?.edgeUrl ?? undefined)).toBe("http://127.0.0.1:8080");
  });

  it("disables sites with FORGE_HEALTH_SITES=off", () => {
    expect(
      checksConfigFromEnv({
        API_URL: "http://127.0.0.1:3000",
        FORGE_HEALTH_API_TOKEN: TOKEN,
        EDGE_URL: "http://127.0.0.1:8080/",
        FORGE_HEALTH_SITES: "off",
      }).sites,
    ).toBeNull();
  });

  it("reads the snapshot read token inline or by credential name", () => {
    expect(
      checksConfigFromEnv({ FORGE_HEALTH_READ_TOKEN: TOKEN }).readToken,
    ).toEqual({ value: TOKEN });
    expect(
      checksConfigFromEnv({ FORGE_HEALTH_READ_TOKEN_CREDENTIAL: "read-token" })
        .readToken,
    ).toEqual({ credential: "read-token" });
  });

  it("enables only the group whose env is set", () => {
    const config = checksConfigFromEnv({ MEILI_HEALTH_URL: "http://m:7700" });
    expect(config.meili).not.toBeNull();
    expect(config.postgres).toBeNull();
    expect(config.redis).toBeNull();
    expect(config.s3).toBeNull();
    expect(config.storage).toBeNull();
    expect(config.control).toBeNull();
  });
});

describe("secretRef", () => {
  it("returns an inline value", () => {
    expect(secretRef({ SOME_TOKEN: "abc" }, "SOME_TOKEN")).toEqual({
      value: "abc",
    });
  });

  it("returns a credential name from the _CREDENTIAL key", () => {
    expect(
      secretRef({ SOME_TOKEN_CREDENTIAL: "some-token" }, "SOME_TOKEN"),
    ).toEqual({ credential: "some-token" });
  });

  it("returns null when neither is set", () => {
    expect(secretRef({}, "SOME_TOKEN")).toBeNull();
  });
});

describe("parseRedisInstances", () => {
  it("parses name=credential pairs", () => {
    expect(
      parseRedisInstances("shared=redis-shared,shortn=redis-shortn"),
    ).toEqual([
      { name: "shared", credential: "redis-shared" },
      { name: "shortn", credential: "redis-shortn" },
    ]);
  });

  it("parses a single pair", () => {
    expect(parseRedisInstances("shared=redis-shared-url")).toEqual([
      { name: "shared", credential: "redis-shared-url" },
    ]);
  });

  for (const raw of [
    "shared",
    "=redis-shared",
    "shared=",
    "shared=redis-shared,shortn",
  ]) {
    it(`rejects the malformed entry ${JSON.stringify(raw)}`, () => {
      expect(() => parseRedisInstances(raw)).toThrow();
    });
  }
});

describe("parseMounts", () => {
  it("parses paths with an optional fstype", () => {
    expect(parseMounts("/mnt/hdd:mergerfs,/mnt/ssd")).toEqual([
      { path: "/mnt/hdd", fstype: "mergerfs" },
      { path: "/mnt/ssd", fstype: null },
    ]);
  });

  it("parses a single path without fstype", () => {
    expect(parseMounts("/mnt/ssd")).toEqual([
      { path: "/mnt/ssd", fstype: null },
    ]);
  });
});
