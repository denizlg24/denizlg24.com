import { describe, expect, test } from "bun:test";
import { configFromEnv, isAllowedListenHost } from "./config";

const TOKEN = "t".repeat(32);

describe("isAllowedListenHost", () => {
  test.each([
    "127.0.0.1",
    "::1",
    "100.64.0.0",
    "100.64.0.1",
    "100.100.7.9",
    "100.127.255.255",
  ])("allows %s", (host) => {
    expect(isAllowedListenHost(host)).toBe(true);
  });

  test.each([
    "",
    "0.0.0.0",
    "::",
    "192.168.1.5",
    "10.0.0.1",
    "100.63.255.255",
    "100.128.0.0",
    "100.6.0.1",
    "100.64.0.999",
    "100.64.0",
    "100.64.0.1.example.com",
    "127.0.0.1.example.com",
    "example.com",
  ])("refuses %p", (host) => {
    expect(isAllowedListenHost(host)).toBe(false);
  });
});

describe("configFromEnv", () => {
  test("listens on loopback port 4014 by default", () => {
    expect(configFromEnv({ VIVADO_TOKEN: TOKEN })).toMatchObject({
      host: "127.0.0.1",
      port: 4014,
      token: TOKEN,
    });
  });

  test("reads the host and port", () => {
    expect(
      configFromEnv({
        VIVADO_TOKEN: TOKEN,
        VIVADO_HOST: "100.64.0.7",
        VIVADO_PORT: "5000",
      }),
    ).toMatchObject({ host: "100.64.0.7", port: 5000 });
  });

  test("refuses a missing or short token", () => {
    expect(() => configFromEnv({})).toThrow();
    expect(() => configFromEnv({ VIVADO_TOKEN: "" })).toThrow();
    expect(() => configFromEnv({ VIVADO_TOKEN: "t".repeat(31) })).toThrow();
  });

  test.each(["0.0.0.0", "192.168.1.5", "100.128.0.1"])(
    "refuses to listen on %s",
    (host) => {
      expect(() =>
        configFromEnv({ VIVADO_TOKEN: TOKEN, VIVADO_HOST: host }),
      ).toThrow();
    },
  );

  test.each(["1", "65535"])("accepts port %s", (port) => {
    expect(configFromEnv({ VIVADO_TOKEN: TOKEN, VIVADO_PORT: port }).port).toBe(
      Number(port),
    );
  });

  test.each(["0", "65536", "-1", "http", "4014.5", "4014x"])(
    "refuses port %s",
    (port) => {
      expect(() =>
        configFromEnv({ VIVADO_TOKEN: TOKEN, VIVADO_PORT: port }),
      ).toThrow();
    },
  );
});
