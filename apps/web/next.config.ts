import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/*": ["./node_modules/@anthropic-ai/claude-agent-sdk/**/*"],
  },
  /* config options here */
  crossOrigin: "anonymous",
  reactCompiler: true,
  transpilePackages: [
    "@repo/admin",
    "@repo/agent-terminal",
    "@repo/latex-editor",
    "@repo/schemas",
    "@repo/tts",
    "@repo/utils",
    "@repo/ui",
    "@repo/vivado-ui",
  ],
  experimental: {
    authInterrupts: true,
    // proxy.ts matches /api/admin, and Next clones a proxied body only up to
    // this size, silently cutting the rest off. At the 10 MB default every
    // voice note over ~27 minutes arrived truncated and failed to parse.
    // VOICE_NOTE_MAX_BYTES plus multipart overhead.
    proxyClientMaxBodySize: "260mb",
  },
  images: {
    // Cloudflare caches /_next/image by rule, and the free plan ignores
    // `Vary: Accept`: offering AVIF too would hand AVIF to browsers that
    // asked for WebP. One format keeps the edge copy right for everyone.
    formats: ["image/webp"],
    // Upload keys carry a random UUID, so a stored image never changes in place.
    minimumCacheTTL: 2_592_000,
    remotePatterns: [
      new URL("https://rose-acceptable-bee-887.mypinata.cloud/**"),
      new URL("https://scontent.cdninstagram.com/**"),
      new URL("https://*.cdninstagram.com/**"),
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
  serverExternalPackages: [
    "@anthropic-ai/claude-agent-sdk",
    "node-latex-compiler",
    "imapflow",
    "mailparser",
    "pino",
    "thread-stream",
    "pino-pretty",
    "@resvg/resvg-js",
  ],
};

export default nextConfig;
