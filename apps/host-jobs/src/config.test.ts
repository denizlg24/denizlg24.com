import { describe, expect, test } from "bun:test";
import { configFromEnv, isAllowedListenHost } from "./config";

const TOKEN = "x".repeat(32);
const GB = 1_000_000_000;
const GIB = 1_024 ** 3;

describe("isAllowedListenHost", () => {
  test.each([
    "127.0.0.1",
    "::1",
    "100.64.0.0",
    "100.64.0.1",
    "100.100.1.2",
    "100.127.255.255",
  ])("allows %s", (host) => {
    expect(isAllowedListenHost(host)).toBe(true);
  });

  test.each([
    "",
    "0.0.0.0",
    "::",
    "100.63.255.255",
    "100.128.0.0",
    "192.168.1.10",
    "10.0.0.1",
    "8.8.8.8",
    "100.64.0.256",
    "127.0.0.1.example.com",
    "100.64.0.1.example.com",
    "example.com",
  ])("refuses %p", (host) => {
    expect(isAllowedListenHost(host)).toBe(false);
  });
});

describe("configFromEnv", () => {
  test("has the defaults of a host with only a token", () => {
    const config = configFromEnv({ HOST_JOBS_TOKEN: TOKEN });
    expect(config).toMatchObject({
      token: TOKEN,
      port: 4015,
      root: "/mnt/build/host-jobs",
      cpus: 9,
      memoryGb: 26,
      notify: null,
    });
    expect(isAllowedListenHost(config.host)).toBe(true);
    // 6 and 15 GB, as host-jobs.env.example says.
    expect(config.reserveMemoryBytes).toBeWithin(6 * GB, 6 * GIB + 1);
    expect(config.reserveDiskBytes).toBeWithin(15 * GB, 15 * GIB + 1);
  });

  test("takes what the environment says", () => {
    expect(
      configFromEnv({
        HOST_JOBS_TOKEN: TOKEN,
        HOST_JOBS_HOST: "100.64.0.9",
        HOST_JOBS_PORT: "5000",
        HOST_JOBS_CPUS: "3",
        HOST_JOBS_MEMORY_GB: "12",
      }),
    ).toMatchObject({ host: "100.64.0.9", port: 5_000, cpus: 3, memoryGb: 12 });
  });

  test("reports finished jobs when it is told where", () => {
    const url = "https://api.example.com/api/host-jobs/hooks/finished";
    expect(
      configFromEnv({ HOST_JOBS_TOKEN: TOKEN, HOST_JOBS_NOTIFY_URL: url })
        .notify?.url,
    ).toBe(url);
  });

  test.each([undefined, "", TOKEN.slice(1)])(
    "refuses the token %p",
    (token) => {
      expect(() => configFromEnv({ HOST_JOBS_TOKEN: token })).toThrow();
    },
  );

  test.each([
    ["HOST_JOBS_HOST", "0.0.0.0"],
    ["HOST_JOBS_HOST", "192.168.1.10"],
    ["HOST_JOBS_PORT", "http"],
    ["HOST_JOBS_PORT", "70000"],
    ["HOST_JOBS_PORT", "-1"],
    ["HOST_JOBS_PORT", "40.5"],
    ["HOST_JOBS_CPUS", "0"],
    ["HOST_JOBS_CPUS", "-2"],
    ["HOST_JOBS_CPUS", "many"],
    ["HOST_JOBS_MEMORY_GB", "0"],
    ["HOST_JOBS_MEMORY_GB", "12GB"],
    ["HOST_JOBS_RESERVE_MEMORY_GB", "-1"],
    ["HOST_JOBS_RESERVE_DISK_GB", "x"],
  ])("refuses %s=%s", (name, value) => {
    expect(() =>
      configFromEnv({ HOST_JOBS_TOKEN: TOKEN, [name]: value }),
    ).toThrow();
  });
});
