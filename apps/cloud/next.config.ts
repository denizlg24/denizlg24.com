import type { NextConfig } from "next";

const INFRA_PAGES = [
  "engines",
  "disks",
  "storage",
  "tasks",
  "terminal",
  "users",
  "activity",
  "settings",
];

const nextConfig: NextConfig = {
  output: "standalone",
  crossOrigin: "anonymous",
  transpilePackages: ["@repo/ui", "@repo/cloud-ui"],
  async redirects() {
    return [
      // Deployables live in Forge now. Anything still pointing at a project
      // route here lands on the console rather than a 404.
      {
        source: "/deployments/:path*",
        destination: "/",
        permanent: false,
      },
      {
        source: "/projects/:path*",
        destination: "/",
        permanent: false,
      },
      // `/databases` narrowed to `/engines`: the per-database create, drop and
      // credentials went to Forge with the resource model.
      {
        source: "/databases/:path*",
        destination: "/infra/engines",
        permanent: false,
      },
      // The host pages moved under /infra when / became the resource console.
      ...INFRA_PAGES.map((page) => ({
        source: `/${page}/:path*`,
        destination: `/infra/${page}/:path*`,
        permanent: false,
      })),
    ];
  },
};

export default nextConfig;
