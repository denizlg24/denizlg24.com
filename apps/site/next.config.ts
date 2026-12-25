import type { NextConfig } from "next";
import { adminOrigin } from "./lib/admin-origin";

const admin = adminOrigin();

/**
 * Where third parties send the owner's browser back to. They are registered at
 * Google, Meta, Vercel, Enable Banking and MCP servers with this host, and need
 * the admin host's cookies, so they redirect rather than proxy. A test fails
 * when web gains a callback route missing here.
 */
const browserCallbacks = [
  "/api/admin/calendar/google/callback",
  "/api/admin/ai-connections/vercel/callback",
  "/api/admin/finance/callback",
  "/api/callback/instagram",
  "/api/connectors/oauth/callback",
];

const nextConfig: NextConfig = {
  output: "standalone",
  reactCompiler: true,
  transpilePackages: ["@repo/schemas"],
  // The edge compresses. Doing it here too would hold back the event streams
  // proxied from the admin until a buffer fills.
  compress: false,
  experimental: {
    // Next cuts a rewritten request body off at this size, silently, and
    // clients that still upload through this host send voice notes this big.
    proxyClientMaxBodySize: "260mb",
    // Idle time on a proxied response. Agent runs stay quiet for minutes.
    proxyTimeout: 30 * 60_000,
  },
  images: {
    // Cloudflare ignores `Vary: Accept`, so one format keeps its copy right.
    formats: ["image/webp"],
    minimumCacheTTL: 2_592_000,
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
  async redirects() {
    return [
      "/admin",
      "/admin/:path*",
      "/auth/:path*",
      "/pdf-preview",
      ...browserCallbacks,
    ].map((source) => ({
      source,
      destination: `${admin}${source}`,
      permanent: false,
    }));
  },
  // Every client built against denizlg24.com/api keeps working.
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [
        { source: "/api/:path*", destination: `${admin}/api/:path*` },
      ],
      // Logos and icons that old emails, feeds and stored records point at.
      fallback: [
        "/assets/:path*",
        "/:icon(icon-.+\\.png)",
        "/:icon(apple-touch-icon.*\\.png)",
      ].map((source) => ({
        source,
        destination: `${admin}${source.replace(/\(.*\)$/, "")}`,
      })),
    };
  },
};

export default nextConfig;
