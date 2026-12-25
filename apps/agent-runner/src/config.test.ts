import { describe, expect, test } from "bun:test";
import {
  assertRuntimeSupported,
  ConfigError,
  configFromEnv,
  heldCredentials,
  RUNSC_WRAPPER_PATH,
} from "./config";

const DIGEST = `ghcr.io/denizlg24/agent-runner-runtime@sha256:${"a".repeat(64)}`;

const base = {
  AGENT_RUNNER_OAUTH_CLIENT_ID: "agent-runner",
  AGENT_RUNNER_OAUTH_CLIENT_SECRET: "secret",
  AGENT_RUNNER_FORGE_HEALTH_URL: "http://100.64.0.2:4010/healthz",
  AGENT_RUNNER_RUNTIME_IMAGE: DIGEST,
  AGENT_RUNNER_GIT_NAME: "Sprint Agent",
  AGENT_RUNNER_GIT_EMAIL: "sprint@denizlg24.com",
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x",
};

describe("configFromEnv", () => {
  test("defaults to the production endpoints and runsc", () => {
    const config = configFromEnv(base);
    expect(config.web.url).toBe("https://denizlg24.com");
    expect(config.api.resource).toBe("https://api.denizlg24.com");
    expect(config.oauth.issuer).toBe("https://api.denizlg24.com/api/auth");
    expect(config.containerRuntime).toBe("runsc");
    expect(config.maxConcurrent).toBe(2);
    expect(config.root).toBe("/mnt/build/agent-runs");
  });

  test("an explicit root wins over the default", () => {
    expect(
      configFromEnv({ ...base, AGENT_RUNNER_ROOT: "/srv/agent-runs" }).root,
    ).toBe("/srv/agent-runs");
  });

  test("refuses an image pinned by tag", () => {
    expect(() =>
      configFromEnv({
        ...base,
        AGENT_RUNNER_RUNTIME_IMAGE:
          "ghcr.io/denizlg24/agent-runner-runtime:latest",
      }),
    ).toThrow(ConfigError);
  });

  test("accepts a tag alongside the digest", () => {
    const image = `ghcr.io/denizlg24/agent-runner-runtime:abc@sha256:${"b".repeat(64)}`;
    expect(
      configFromEnv({ ...base, AGENT_RUNNER_RUNTIME_IMAGE: image }).image,
    ).toBe(image);
  });

  test("refuses an unknown runtime", () => {
    expect(() =>
      configFromEnv({ ...base, AGENT_RUNNER_CONTAINER_RUNTIME: "kata" }),
    ).toThrow(ConfigError);
  });

  test("refuses to start with no model credential", () => {
    const { CLAUDE_CODE_OAUTH_TOKEN: _, ...rest } = base;
    expect(() => configFromEnv(rest)).toThrow(ConfigError);
  });

  test("an empty line in the env file reads as unset", () => {
    const config = configFromEnv({
      ...base,
      AI_GATEWAY_API_KEY: "",
      AGENT_RUNNER_MAX_CONCURRENT: " ",
    });
    expect(config.maxConcurrent).toBe(2);
    expect(() =>
      configFromEnv({ ...base, CLAUDE_CODE_OAUTH_TOKEN: "" }),
    ).toThrow(ConfigError);
  });

  test("parses extra blocked addresses", () => {
    expect(
      configFromEnv({
        ...base,
        AGENT_RUNNER_BLOCKED_ADDRESSES: "203.0.113.7, 198.51.100.0/24",
      }).blockedAddresses,
    ).toEqual(["203.0.113.7", "198.51.100.0/24"]);
  });
});

describe("the local model's key", () => {
  const { CLAUDE_CODE_OAUTH_TOKEN: _token, ...none } = base;
  const LLM_GATEWAY_API_KEY = `llms_${"aB3-_xYz9Q".repeat(4)}k7P`;

  test("is enough on its own, against the production gateway", () => {
    const { credentials } = configFromEnv({ ...none, LLM_GATEWAY_API_KEY });
    expect(credentials.localKey).toBe(LLM_GATEWAY_API_KEY);
    expect(credentials.localBaseUrl).toBe("https://llms.denizlg24.com");
    expect(credentials.subscriptionToken).toBeUndefined();
    expect(credentials.gatewayKey).toBeUndefined();
  });

  test("goes to the gateway the environment names", () => {
    expect(
      configFromEnv({
        ...none,
        LLM_GATEWAY_API_KEY,
        AGENT_RUNNER_LLM_GATEWAY_URL: "https://llms.example.test",
      }).credentials.localBaseUrl,
    ).toBe("https://llms.example.test");
  });

  test.each([
    ["another provider's key", "sk-ant-oat01-x"],
    ["the prefix alone", "llms_"],
    ["one character short", LLM_GATEWAY_API_KEY.slice(0, -1)],
    ["one character long", `${LLM_GATEWAY_API_KEY}a`],
    ["another alphabet", `llms_+${LLM_GATEWAY_API_KEY.slice(6)}`],
    ["two keys", `${LLM_GATEWAY_API_KEY} ${LLM_GATEWAY_API_KEY}`],
  ])("is refused when it is %s", (_name, key) => {
    expect(() => configFromEnv({ ...none, LLM_GATEWAY_API_KEY: key })).toThrow(
      ConfigError,
    );
    expect(() => configFromEnv({ ...base, LLM_GATEWAY_API_KEY: key })).toThrow(
      ConfigError,
    );
  });

  test("the runner holds exactly the credentials it is given", () => {
    const given = {
      subscription: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x" },
      gateway: { AI_GATEWAY_API_KEY: "vck_gateway" },
      local: { LLM_GATEWAY_API_KEY },
    };
    const sets: (keyof typeof given)[][] = [
      ["subscription"],
      ["gateway"],
      ["local"],
      ["subscription", "gateway"],
      ["subscription", "local"],
      ["gateway", "local"],
      ["subscription", "gateway", "local"],
    ];
    for (const names of sets) {
      const env: Record<string, string> = Object.assign(
        { ...none },
        ...names.map((name) => given[name]),
      );
      expect(heldCredentials(configFromEnv(env).credentials).sort()).toEqual(
        [...names].sort(),
      );
    }
  });
});

describe("assertRuntimeSupported", () => {
  test("accepts runsc through the scoped wrapper", () => {
    expect(() =>
      assertRuntimeSupported(
        "runsc",
        JSON.stringify({
          runc: { path: "runc" },
          runsc: { path: RUNSC_WRAPPER_PATH },
        }),
      ),
    ).not.toThrow();
  });

  test("refuses plain runsc", () => {
    expect(() =>
      assertRuntimeSupported(
        "runsc",
        JSON.stringify({ runsc: { path: "/usr/bin/runsc" } }),
      ),
    ).toThrow(/silently ignored/);
  });

  test("runc needs no wrapper", () => {
    expect(() =>
      assertRuntimeSupported(
        "runc",
        JSON.stringify({
          runc: { path: "runc" },
          runsc: { path: "/usr/bin/runsc" },
        }),
      ),
    ).not.toThrow();
  });

  test("refuses a runtime the daemon lacks", () => {
    expect(() =>
      assertRuntimeSupported(
        "runsc",
        JSON.stringify({ runc: { path: "runc" } }),
      ),
    ).toThrow(ConfigError);
  });
});
