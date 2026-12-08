/**
 * The browser service for `just platform-dev`: the real `/screenshot` route,
 * service and pool, on a local headless Chromium instead of Chrome on Xvfb.
 * Deployment hostnames of the seeded estate do not resolve, so a capture of one
 * is pointed at a stand-in page served here; any other URL is captured as is.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { BrowserPool } from "../src/browser-pool";
import { startEgressProxy } from "../src/egress-proxy";
import { ScreenshotService } from "../src/screenshot";
import { screenshotRoute } from "../src/screenshot-route";

const SEEDED_HOST_SUFFIX = ".sites.denizlg24.com";

function chromiumPath(): string | null {
  const explicit = process.env.PLATFORM_DEV_CHROMIUM;
  if (explicit) return explicit;
  const cache = join(homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cache)) return null;
  const revisions = readdirSync(cache)
    .filter((entry) => /^chromium-\d+$/.test(entry))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const revision of revisions) {
    const dir = join(cache, revision, "chrome-mac-arm64");
    if (!existsSync(dir)) continue;
    const app = readdirSync(dir).find((entry) => entry.endsWith(".app"));
    if (!app) continue;
    const binary = join(
      dir,
      app,
      "Contents",
      "MacOS",
      app.replace(/\.app$/, ""),
    );
    if (existsSync(binary)) return binary;
  }
  return null;
}

function standInPage(host: string): string {
  const label = host.slice(0, -SEEDED_HOST_SUFFIX.length);
  let hash = 0;
  for (const char of host) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  const hue = hash;
  return `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 96px;font-family:ui-sans-serif,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,hsl(${hue} 55% 22%),hsl(${(hue + 50) % 360} 60% 12%))"><div style="font-size:22px;letter-spacing:.2em;text-transform:uppercase;opacity:.6">${host}</div><div style="font-size:120px;font-weight:700;line-height:1.05;margin-top:16px">${label}</div><div style="margin-top:32px;height:10px;width:320px;border-radius:5px;background:hsl(${(hue + 25) % 360} 80% 60%)"></div></body>`;
}

const executablePath = chromiumPath();
if (!executablePath) {
  console.error(
    "no local Playwright Chromium found; set PLATFORM_DEV_CHROMIUM",
  );
  process.exit(2);
}
const token = process.env.BROWSER_SCREENSHOT_TOKEN;
if (!token) {
  console.error("BROWSER_SCREENSHOT_TOKEN is required");
  process.exit(2);
}

const standIn = Bun.serve({
  port: 0,
  fetch: (request) => {
    const host = new URL(request.url).searchParams.get("host") ?? "";
    return new Response(standInPage(host), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
});

const proxy = startEgressProxy({
  port: 0,
  allowPrivate: true,
  onRefused: () => undefined,
  onError: (error) => console.error("[dev-browser]", error),
});
const pool = new BrowserPool({
  proxyServer: `http://127.0.0.1:${proxy.port}`,
  viewport: { width: 1280, height: 720 },
  screen: { width: 1920, height: 1080 },
  headless: true,
  locale: "en-US",
  maxSessions: 1,
  sessionIdleMs: 60_000,
  executablePath,
  onError: (error) => console.error("[dev-browser]", error),
});
const service = new ScreenshotService(pool, {
  onError: (error) => console.error("[dev-browser]", error),
});

const app = new Hono();
app.get("/healthz", (c) => c.json({ ok: true }));
app.route(
  "/",
  screenshotRoute({
    token,
    screenshots: {
      capture: (request) => {
        const url = new URL(request.url);
        return service.capture(
          url.hostname.endsWith(SEEDED_HOST_SUFFIX)
            ? {
                ...request,
                url: `http://127.0.0.1:${standIn.port}/?host=${encodeURIComponent(url.hostname)}`,
              }
            : request,
        );
      },
    },
  }),
);

const server = Bun.serve({
  port: Number(process.env.PORT ?? 0),
  fetch: app.fetch,
  idleTimeout: 0,
});
console.log(`dev browser listening on :${server.port}`);

const shutdown = async () => {
  await pool.close();
  await proxy.close();
  standIn.stop(true);
  server.stop(true);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
