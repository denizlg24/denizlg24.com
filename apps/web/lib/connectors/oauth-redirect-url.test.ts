import { afterAll, beforeEach, describe, expect, test } from "bun:test";

const original = {
  OAUTH_RESOURCE_WEB: process.env.OAUTH_RESOURCE_WEB,
  WEB_PUBLIC_URL: process.env.WEB_PUBLIC_URL,
};

function setEnv(name: keyof typeof original, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

setEnv("OAUTH_RESOURCE_WEB", "https://denizlg24.com");
setEnv("WEB_PUBLIC_URL", undefined);
const { connectorOAuthRedirectUrl } = await import("./oauth-provider");
const { siteResourceConfig } = await import("../cloud-oauth");

beforeEach(() => {
  setEnv("OAUTH_RESOURCE_WEB", "https://denizlg24.com");
  setEnv("WEB_PUBLIC_URL", undefined);
});

afterAll(() => {
  setEnv("OAUTH_RESOURCE_WEB", original.OAUTH_RESOURCE_WEB);
  setEnv("WEB_PUBLIC_URL", original.WEB_PUBLIC_URL);
});

describe("connectorOAuthRedirectUrl", () => {
  test("is the callback path on the site resource", () => {
    expect(connectorOAuthRedirectUrl()).toBe(
      "https://denizlg24.com/api/connectors/oauth/callback",
    );
    expect(connectorOAuthRedirectUrl()).toBe(
      `${siteResourceConfig().resource}/api/connectors/oauth/callback`,
    );
  });

  test("stays the same when the admin moves to its own address", () => {
    setEnv("WEB_PUBLIC_URL", "https://admin.denizlg24.com");

    expect(connectorOAuthRedirectUrl()).toBe(
      "https://denizlg24.com/api/connectors/oauth/callback",
    );
  });
});
