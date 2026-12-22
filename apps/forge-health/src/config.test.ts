import { describe, expect, it } from "bun:test";

import { forgeHealthConfigFromEnv, isAllowedListenHost } from "./config";

const AGENT = "http://127.0.0.1:4010/healthz";

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    FORGE_HEALTH_HOST: "127.0.0.1",
    AGENT_HEALTH_URL: AGENT,
    ...overrides,
  };
}

describe("forgeHealthConfigFromEnv", () => {
  it("fills every default from the two required variables", () => {
    expect(forgeHealthConfigFromEnv(env())).toEqual({
      host: "127.0.0.1",
      port: 4011,
      agentHealthUrl: AGENT,
      dockerSocket: "/var/run/docker.sock",
      edgeUrl: null,
      tunnelReadyUrl: null,
      sampleIntervalMs: 10_000,
    });
  });

  it("takes every optional variable when set", () => {
    expect(
      forgeHealthConfigFromEnv(
        env({
          FORGE_HEALTH_HOST: "100.101.102.103",
          FORGE_HEALTH_PORT: "4100",
          DOCKER_SOCKET: "/run/docker.sock",
          EDGE_URL: "http://127.0.0.1:8080/",
          TUNNEL_READY_URL: "http://127.0.0.1:2000/ready",
          SAMPLE_INTERVAL_MS: "15000",
        }),
      ),
    ).toEqual({
      host: "100.101.102.103",
      port: 4100,
      agentHealthUrl: AGENT,
      dockerSocket: "/run/docker.sock",
      edgeUrl: "http://127.0.0.1:8080/",
      tunnelReadyUrl: "http://127.0.0.1:2000/ready",
      sampleIntervalMs: 15_000,
    });
  });

  it("accepts the IPv6 loopback", () => {
    expect(
      forgeHealthConfigFromEnv(env({ FORGE_HEALTH_HOST: "::1" })).host,
    ).toBe("::1");
  });

  it("requires FORGE_HEALTH_HOST", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ FORGE_HEALTH_HOST: undefined })),
    ).toThrow();
  });

  for (const host of [
    "0.0.0.0",
    "192.168.1.10",
    "10.0.0.5",
    "172.16.0.1",
    "8.8.8.8",
  ]) {
    it(`refuses to listen on ${host}`, () => {
      expect(() =>
        forgeHealthConfigFromEnv(env({ FORGE_HEALTH_HOST: host })),
      ).toThrow();
    });
  }

  it("requires AGENT_HEALTH_URL", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ AGENT_HEALTH_URL: undefined })),
    ).toThrow();
  });

  it("requires AGENT_HEALTH_URL to be a URL", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ AGENT_HEALTH_URL: "not a url" })),
    ).toThrow();
  });

  it("refuses a non-numeric port", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ FORGE_HEALTH_PORT: "abc" })),
    ).toThrow();
  });

  it("refuses a negative port", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ FORGE_HEALTH_PORT: "-1" })),
    ).toThrow();
  });

  it("refuses a sample interval below 8000 ms", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "7999" })),
    ).toThrow();
  });

  it("refuses a sample interval of 5000 ms", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "5000" })),
    ).toThrow();
  });

  it("accepts a sample interval of exactly 8000 ms", () => {
    expect(
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "8000" }))
        .sampleIntervalMs,
    ).toBe(8000);
  });

  it("accepts a sample interval of exactly 20000 ms", () => {
    expect(
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "20000" }))
        .sampleIntervalMs,
    ).toBe(20_000);
  });

  it("refuses a sample interval of 20001 ms", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "20001" })),
    ).toThrow();
  });

  it("refuses a sample interval far above 20000 ms", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "60000" })),
    ).toThrow();
  });

  it("refuses a non-numeric sample interval", () => {
    expect(() =>
      forgeHealthConfigFromEnv(env({ SAMPLE_INTERVAL_MS: "soon" })),
    ).toThrow();
  });
});

describe("isAllowedListenHost", () => {
  const allowed = [
    "127.0.0.1",
    "::1",
    "100.64.0.0",
    "100.64.0.1",
    "100.100.100.100",
    "100.127.255.255",
  ];
  const refused = [
    "0.0.0.0",
    "::",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "8.8.8.8",
    "1.1.1.1",
    "100.63.255.255",
    "100.128.0.0",
    "",
  ];

  for (const host of allowed) {
    it(`allows ${host}`, () => {
      expect(isAllowedListenHost(host)).toBe(true);
    });
  }

  for (const host of refused) {
    it(`refuses ${host || "an empty host"}`, () => {
      expect(isAllowedListenHost(host)).toBe(false);
    });
  }
});
