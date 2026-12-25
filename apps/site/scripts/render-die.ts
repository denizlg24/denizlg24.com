/**
 * Renders the die's posters and the link preview with the same code the page
 * runs: `bun run die:render`, after a change to the floorplan or the shader.
 */
import { join } from "node:path";

const site = join(import.meta.dir, "..");
const chrome =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, "render-die.page.ts")],
  target: "browser",
});
if (!bundle.success) throw new AggregateError(bundle.logs, "Bundle failed");
const script = await bundle.outputs[0]?.text();

const done = Promise.withResolvers<void>();
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST") {
      if (pathname === "/done") done.resolve();
      else if (pathname === "/failed") {
        done.reject(new Error(await request.text()));
      } else {
        const bytes = await Bun.write(join(site, pathname), request);
        console.log(`${pathname.slice(1)} ${Math.round(bytes / 1024)} KB`);
      }
      return new Response();
    }
    if (pathname === "/page.js") {
      return new Response(script, {
        headers: { "Content-Type": "text/javascript" },
      });
    }
    if (pathname === "/font.woff2") {
      return new Response(
        Bun.file(join(site, "public/die/saira-condensed-600.woff2")),
      );
    }
    return new Response(
      `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@500&display=block"><script type="module" src="/page.js"></script>`,
      { headers: { "Content-Type": "text/html" } },
    );
  },
});

const profile = join(process.env.TMPDIR ?? "/tmp", `die-${process.pid}`);
const browser = Bun.spawn(
  [
    chrome,
    "--headless=new",
    "--no-first-run",
    "--enable-unsafe-swiftshader",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    String(server.url),
  ],
  { stdout: "ignore", stderr: "ignore" },
);
const timeout = setTimeout(
  () => done.reject(new Error("Chrome did not finish in 3 minutes")),
  180_000,
);
try {
  await done.promise;
} finally {
  clearTimeout(timeout);
  browser.kill();
  await browser.exited;
  server.stop(true);
}
