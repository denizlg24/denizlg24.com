import { afterAll, beforeEach, describe, expect, test } from "bun:test";

const original = process.env.ADMIN_ORIGIN;

process.env.ADMIN_ORIGIN = "https://admin.example/";
const { default: nextConfig } = await import("./next.config");

beforeEach(() => {
  process.env.ADMIN_ORIGIN = "https://admin.example/";
});

afterAll(() => {
  if (original === undefined) delete process.env.ADMIN_ORIGIN;
  else process.env.ADMIN_ORIGIN = original;
});

describe("redirects", () => {
  test.each([
    "/admin",
    "/admin/:path*",
    "/auth/:path*",
    "/pdf-preview",
    "/api/admin/calendar/google/callback",
    "/api/admin/ai-connections/vercel/callback",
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
      "/api/callback/instagram",
      "/api/connectors/oauth/callback",
    ]);
  });
});

test("rewrites the API to the admin's", async () => {
  const rewrites = (await nextConfig.rewrites?.()) ?? [];
  const entries = Array.isArray(rewrites)
    ? rewrites
    : [
        ...(rewrites.beforeFiles ?? []),
        ...(rewrites.afterFiles ?? []),
        ...(rewrites.fallback ?? []),
      ];

  expect(
    entries.map(({ source, destination }) => ({ source, destination })),
  ).toContainEqual({
    source: "/api/:path*",
    destination: "https://admin.example/api/:path*",
  });
});

test("leaves compression to the edge", () => {
  expect(nextConfig.compress).toBe(false);
});
