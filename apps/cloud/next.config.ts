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
      // `/databases` narrowed to `/engines`: the per-database create, drop and
      // credentials went to Forge with the resource model.
      {
        source: "/databases/:path*",
        destination: "/infra/engines",
        permanent: false,
      },
      // The host pages moved under /infra when / became the resource console.
      // `/activity` itself is the console's activity log now.
      ...INFRA_PAGES.map((page) => ({
        source: page === "activity" ? `/${page}/:path+` : `/${page}/:path*`,
        destination: `/infra/${page}/:path*`,
        permanent: false,
      })),
    ];
  },
};

export default nextConfig;
