import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

/**
 * Scripts stay on this origin. The one address outside it that the page may
 * call is Ollama, on the reader's own computer. Only the checkout lets Stripe
 * in, which is why it is opened and left with a full page load.
 */
const policyWith = (stripe: boolean) => {
  const also = (sources: string) => (stripe ? ` ${sources}` : "");
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}${also("https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${also("https://*.stripe.com")}`,
    "font-src 'self' data:",
    `connect-src 'self' ws: wss: http://localhost:11434${also("https://api.stripe.com https://checkout.stripe.com")}`,
    `frame-src 'self'${also("https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com https://hooks.stripe.com")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
};
const CHECKOUT = "/credits/checkout";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  allowedDevOrigins: ["localhost"],
  serverExternalPackages: ["pg", "node-latex-compiler"],
  transpilePackages: ["@repo/latex-editor", "@repo/schemas"],
  experimental: { proxyClientMaxBodySize: "55mb" },
  turbopack: {
    // @denizlg24/auth imports `next/navigation.js` (Node ESM needs the
    // extension), which skips Next's react-server alias.
    resolveAlias: {
      "next/headers.js": "next/headers",
      "next/navigation.js": "next/navigation",
      "next/server.js": "next/server",
    },
  },
  async headers() {
    return [
      {
        source: "/((?!api/|credits/checkout).*)",
        headers: [{ key: "Content-Security-Policy", value: policyWith(false) }],
      },
      {
        source: CHECKOUT,
        headers: [{ key: "Content-Security-Policy", value: policyWith(true) }],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default config;
