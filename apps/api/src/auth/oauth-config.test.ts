import { describe, expect, test } from "bun:test";
import { oauthConfigFromEnv } from "./oauth-config";

const PRODUCTION_RESOURCES = {
  api: "https://api.denizlg24.com",
  web: "https://denizlg24.com",
  mcp: "https://mcp.denizlg24.com/mcp",
  status: "https://status.denizlg24.com",
  macros: "https://macros.denizlg24.com",
  speech: "https://speech.denizlg24.com",
};

const DEV_RESOURCES = {
  api: "http://localhost:3001",
  web: "http://localhost:3000",
  mcp: "http://localhost:3009/mcp",
  status: "http://localhost:3007",
  macros: "http://localhost:3000",
  speech: "http://localhost:3013",
};

describe("oauthConfigFromEnv", () => {
  test("the public API URL selects the production identities", () => {
    expect(oauthConfigFromEnv("https://api.denizlg24.com", {})).toEqual({
      authAppUrl: "https://auth.denizlg24.com",
      resources: PRODUCTION_RESOURCES,
    });
  });

  test("a loopback API URL selects the dev ports", () => {
    expect(oauthConfigFromEnv("http://localhost:3001", {})).toEqual({
      authAppUrl: "http://localhost:3008",
      resources: DEV_RESOURCES,
    });
  });

  test("the speech service is a resource in production", () => {
    expect(
      oauthConfigFromEnv("https://api.denizlg24.com", {}).resources.speech,
    ).toBe("https://speech.denizlg24.com");
  });

  test("the speech service runs on port 3013 in dev", () => {
    expect(
      oauthConfigFromEnv("http://localhost:3001", {}).resources.speech,
    ).toBe("http://localhost:3013");
  });

  test("explicit overrides win over either default", () => {
    const config = oauthConfigFromEnv("https://api.denizlg24.com", {
      AUTH_APP_URL: "https://auth.example.test",
      OAUTH_RESOURCE_WEB: "https://www.example.test",
    });
    expect(config.authAppUrl).toBe("https://auth.example.test");
    expect(config.resources.web).toBe("https://www.example.test");
    expect(config.resources.api).toBe("https://api.denizlg24.com");
  });

  test("OAUTH_RESOURCE_SPEECH overrides only the production speech resource", () => {
    const config = oauthConfigFromEnv("https://api.denizlg24.com", {
      OAUTH_RESOURCE_SPEECH: "https://voice.example.test",
    });
    expect(config.resources).toEqual({
      ...PRODUCTION_RESOURCES,
      speech: "https://voice.example.test",
    });
    expect(config.authAppUrl).toBe("https://auth.denizlg24.com");
  });

  test("OAUTH_RESOURCE_SPEECH overrides only the dev speech resource", () => {
    const config = oauthConfigFromEnv("http://localhost:3001", {
      OAUTH_RESOURCE_SPEECH: "http://127.0.0.1:4444",
    });
    expect(config.resources).toEqual({
      ...DEV_RESOURCES,
      speech: "http://127.0.0.1:4444",
    });
    expect(config.authAppUrl).toBe("http://localhost:3008");
  });
});
