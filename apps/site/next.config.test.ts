import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import type { NextConfig } from "next";
import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";

const original = process.env.ADMIN_ORIGIN;

process.env.ADMIN_ORIGIN = "https://admin.example/";
const { default: nextConfig } = await import("./next.config");

const ADMIN = "https://admin.example";
const SITE = "https://site.example";

beforeEach(() => {
  process.env.ADMIN_ORIGIN = "https://admin.example/";
});

afterAll(() => {
  if (original === undefined) delete process.env.ADMIN_ORIGIN;
  else process.env.ADMIN_ORIGIN = original;
});

/** Next's own matcher: redirects first, then rewrites. */
function request(path: string, config: NextConfig = nextConfig) {
  return unstable_getResponseFromNextConfig({
    url: `${SITE}${path}`,
    nextConfig: config,
  });
}

async function rewritePhases() {
  const rewrites = await nextConfig.rewrites?.();
  if (!rewrites || Array.isArray(rewrites)) {
    throw new Error("rewrites() must return beforeFiles/afterFiles/fallback");
  }
  return {
    beforeFiles: rewrites.beforeFiles ?? [],
    afterFiles: rewrites.afterFiles ?? [],
    fallback: rewrites.fallback ?? [],
  };
}

type Phase = keyof Awaited<ReturnType<typeof rewritePhases>>;

async function rewrittenBy(phase: Phase, path: string) {
  const phases = await rewritePhases();
  const response = await request(path, {
    rewrites: async () => ({
      beforeFiles: [],
      afterFiles: [],
      fallback: [],
      [phase]: phases[phase],
    }),
  });
  return getRewrittenUrl(response);
}

interface CallbackRoute {
  file: string;
  /** The route as a Next `source` pattern. */
  source: string;
  /** A concrete path the route answers. */
  path: string;
}

/** Every callback route in web, except /auth/*, which redirects as a whole. */
function scanCallbackRoutes(): CallbackRoute[] {
  const appDirectory = join(import.meta.dir, "../web/app");
  return [...new Glob("**/route.ts").scanSync({ cwd: appDirectory })]
    .map((file) => ({
      file,
      segments: file
        .split("/")
        .slice(0, -1)
        .filter((segment) => !/^\(.*\)$/.test(segment)),
    }))
    .filter(
      ({ segments }) =>
        segments[0] !== "auth" &&
        segments.some((segment) => segment.toLowerCase().includes("callback")),
    )
    .map(({ file, segments }) => ({
      file: `apps/web/app/${file}`,
      source: `/${segments
        .map((segment) =>
          segment
            .replace(/^\[?\[\.\.\.(.+?)\]\]?$/, ":$1*")
            .replace(/^\[(.+)\]$/, ":$1"),
        )
        .join("/")}`,
      path: `/${segments
        .map((segment) => segment.replace(/^\[.+\]$/, "sample"))
        .join("/")}`,
    }))
    .sort((a, b) => a.source.localeCompare(b.source));
}

const callbackRoutes = scanCallbackRoutes();

describe("redirects", () => {
  test.each([
    "/admin",
    "/admin/:path*",
    "/auth/:path*",
    "/pdf-preview",
    "/api/admin/calendar/google/callback",
    "/api/admin/ai-connections/vercel/callback",
    "/api/admin/finance/callback",
    "/api/callback/instagram",
    "/api/connectors/oauth/callback",
  ])("sends %s to the same path on the admin, temporarily", async (source) => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    const matching = redirects.filter((entry) => entry.source === source);

    expect(matching).toEqual([
      {
        source,
        destination: `https://admin.example${source}`,
        permanent: false,
      },
    ]);
  });

  test("leaves the rest of the API to the rewrite", async () => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    const api = redirects
      .map((entry) => entry.source)
      .filter((source) => source.startsWith("/api"));

    expect(api.sort()).toEqual([
      "/api/admin/ai-connections/vercel/callback",
      "/api/admin/calendar/google/callback",
      "/api/admin/finance/callback",
      "/api/callback/instagram",
      "/api/connectors/oauth/callback",
    ]);
  });
});

describe("web's callback routes", () => {
  test("are found by the scan", () => {
    expect(callbackRoutes.length).toBeGreaterThanOrEqual(5);
  });

  test("are all in the redirects list", async () => {
    const sources = new Set(
      ((await nextConfig.redirects?.()) ?? []).map((entry) => entry.source),
    );
    const missing = callbackRoutes
      .filter(({ source }) => !sources.has(source))
      .map(({ source, file }) => `${source} (${file})`);

    expect(missing, `no redirect for ${missing.join(", ")}`).toEqual([]);
  });

  test.each(callbackRoutes.map(({ path }) => path))(
    "%s redirects with its query instead of being rewritten",
    async (path) => {
      const response = await request(`${path}?code=abc&state=xyz`);

      expect(response.status).toBe(307);
      expect(getRedirectUrl(response)).toBe(
        `${ADMIN}${path}?code=abc&state=xyz`,
      );
      expect(getRewrittenUrl(response)).toBeNull();
    },
  );
});

describe("rewrites", () => {
  test("sends the API to the admin's after the site's own files", async () => {
    const { afterFiles } = await rewritePhases();

    expect(
      afterFiles.map(({ source, destination }) => ({ source, destination })),
    ).toEqual([
      {
        source: "/api/:path*",
        destination: "https://admin.example/api/:path*",
      },
    ]);
  });

  test.each([
    "/api/admin/finance",
    "/api/admin/finance/callback/extra",
    "/api/public/site",
  ])("rewrites %s rather than redirecting it", async (path) => {
    const response = await request(path);

    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBe(`${ADMIN}${path}`);
  });

  test.each([
    "/assets/DenizGunesCV2025.pdf",
    "/assets/logos/nested/mark.svg",
    "/icon-192.png",
    "/icon-maskable-512.png",
    "/icon-transparent-1024.png",
    "/apple-touch-icon.png",
    "/apple-touch-icon-180x180.png",
    "/apple-touch-icon-precomposed.png",
  ])("falls back to the admin's %s when the site has none", async (path) => {
    expect(await rewrittenBy("fallback", path)).toBe(`${ADMIN}${path}`);
    expect(await rewrittenBy("beforeFiles", path)).toBeNull();
    expect(await rewrittenBy("afterFiles", path)).toBeNull();
  });

  test.each([
    "/",
    "/no-such-page",
    "/projects/no-such-project",
    "/favicon.ico",
    "/robots.txt",
    "/headshot-square.png",
    "/hours-icon-192.png",
    "/hours-apple-touch-icon-180x180.png",
    "/icon-192.svg",
    "/icon-192",
    "/icon-192.png/extra",
    "/apple-touch-icon.svg",
    "/nested/icon-192.png",
    "/nested/apple-touch-icon.png",
    "/nested/assets/file.pdf",
    "/assets-old/file.pdf",
    "/apiary",
  ])("leaves %s to the site, so an unknown page is a 404", async (path) => {
    const response = await request(path);

    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBeNull();
  });
});

test("leaves compression to the edge", () => {
  expect(nextConfig.compress).toBe(false);
});
