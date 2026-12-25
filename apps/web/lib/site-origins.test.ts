import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { adminSiteUrl, publicSiteUrl } from "./site-origins";

const original = {
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  WEB_PUBLIC_URL: process.env.WEB_PUBLIC_URL,
};

function setEnv(name: keyof typeof original, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  setEnv("NEXT_PUBLIC_SITE_URL", undefined);
  setEnv("WEB_PUBLIC_URL", undefined);
});

afterAll(() => {
  setEnv("NEXT_PUBLIC_SITE_URL", original.NEXT_PUBLIC_SITE_URL);
  setEnv("WEB_PUBLIC_URL", original.WEB_PUBLIC_URL);
});

describe("publicSiteUrl", () => {
  test("defaults to the public domain", () => {
    expect(publicSiteUrl()).toBe("https://denizlg24.com");
  });

  test.each([
    "https://site.example",
    "https://site.example/",
    "https://site.example///",
  ])("drops trailing slashes from %s", (configured) => {
    setEnv("NEXT_PUBLIC_SITE_URL", configured);
    expect(publicSiteUrl()).toBe("https://site.example");
  });

  test("is not affected by the admin's address", () => {
    setEnv("WEB_PUBLIC_URL", "https://admin.example");
    expect(publicSiteUrl()).toBe("https://denizlg24.com");
  });
});

describe("adminSiteUrl", () => {
  test.each([
    "https://admin.example",
    "https://admin.example/",
    "https://admin.example///",
  ])("drops trailing slashes from %s", (configured) => {
    setEnv("NEXT_PUBLIC_SITE_URL", "https://site.example");
    setEnv("WEB_PUBLIC_URL", configured);
    expect(adminSiteUrl()).toBe("https://admin.example");
  });

  test("defaults to the configured public site", () => {
    setEnv("NEXT_PUBLIC_SITE_URL", "https://site.example/");
    expect(adminSiteUrl()).toBe("https://site.example");
  });

  test("defaults to the public domain when nothing is configured", () => {
    expect(adminSiteUrl()).toBe("https://denizlg24.com");
  });
});
