import type { NextConfig } from "next";
import { adminOrigin } from "./lib/admin-origin";

const admin = adminOrigin();

/**
 * Sign-in flows that finish in a cookie set on the admin host. Proxying them
 * would answer on this host, where that cookie does not exist.
 */
const signInCallbacks = [
  "/api/admin/calendar/google/callback",
  "/api/admin/ai-connections/vercel/callback",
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
      ...signInCallbacks,
    ].map((source) => ({
      source,
      destination: `${admin}${source}`,
      permanent: false,
    }));
  },
  // Every client built against denizlg24.com/api keeps working.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${admin}/api/:path*` }];
  },
};

export default nextConfig;
