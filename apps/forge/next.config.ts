import type { NextConfig } from "next";

// Deployables, keys and resources moved to the resource console; Forge keeps
// the host. Deployment links GitHub check runs carry resolve on
// `/deployments/[id]`.
const CLOUD_URL = (
  process.env.NEXT_PUBLIC_CLOUD_URL ?? "https://cloud.denizlg24.com"
).replace(/\/$/, "");

const nextConfig: NextConfig = {
  crossOrigin: "anonymous",
  output: "standalone",
  transpilePackages: ["@repo/ui", "@repo/cloud-ui", "@repo/console"],
  async redirects() {
    return [
      {
        source: "/deployments",
        destination: `${CLOUD_URL}/deployments`,
        permanent: false,
      },
      {
        source: "/resources/:path*",
        destination: `${CLOUD_URL}/resources`,
        permanent: false,
      },
      {
        source: "/keys",
        destination: `${CLOUD_URL}/resources`,
        permanent: false,
      },
      {
        source: "/new/:path*",
        destination: `${CLOUD_URL}/new`,
        permanent: false,
      },
      { source: "/observability", destination: "/", permanent: false },
    ];
  },
};

export default nextConfig;
