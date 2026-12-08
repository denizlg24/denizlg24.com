import type { NextConfig } from "next";

// Host infrastructure lives in Forge. The old `/infra/*` pages stay on disk
// until Forge's redesign absorbs them, but nothing routes to them.
const FORGE_URL =
  process.env.NEXT_PUBLIC_FORGE_URL ?? "https://forge.denizlg24.com";

// `/settings` is not among them: it is the console's own settings now.
const LEGACY_INFRA_PAGES = [
  "engines",
  "disks",
  "storage",
  "tasks",
  "terminal",
  "users",
];

const nextConfig: NextConfig = {
  output: "standalone",
  crossOrigin: "anonymous",
  transpilePackages: ["@repo/ui", "@repo/cloud-ui", "dz"],
  async redirects() {
    return [
      // Deployables live in Forge now. Anything still pointing at a project
      // route here lands on the console rather than a 404.
      // `/deployments` itself is the console's deployment feed now.
      {
        source: "/deployments/:path+",
        destination: "/",
        permanent: false,
      },
      {
        source: "/projects/:path*",
        destination: "/",
        permanent: false,
      },
      { source: "/infra", destination: FORGE_URL, permanent: false },
      { source: "/infra/:path*", destination: FORGE_URL, permanent: false },
      { source: "/databases/:path*", destination: FORGE_URL, permanent: false },
      // `/activity` itself is the console's activity log; only its old
      // sub-pages were host pages.
      { source: "/activity/:path+", destination: FORGE_URL, permanent: false },
      ...LEGACY_INFRA_PAGES.map((page) => ({
        source: `/${page}/:path*`,
        destination: FORGE_URL,
        permanent: false,
      })),
    ];
  },
};

export default nextConfig;
