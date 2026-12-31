/**
 * Films the clips and stills of the What's new window from a running app with
 * DEMO_MODE on:
 *
 *   bun scripts/changelog-media.ts [scene …]
 *
 * It uses the preview account on purpose: signed-in accounts show IBKR's live
 * data, which must not end up in files anyone can download.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";

const ORIGIN = process.env.STOCKWATCHER_URL ?? "http://localhost:3013";
const OUT = join(import.meta.dir, "../public/changelog/2026-12");
const only = process.argv.slice(2);

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function glide(page: Page, target: Locator, click = true) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error(`Nothing to point at: ${target}`);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y, { steps: 18 });
  await pause(200);
  if (click) await page.mouse.click(x, y);
}
const press = (page: Page, name: string, within = "main") =>
  glide(
    page,
    page.locator(within).getByRole("button", { name, exact: true }).first(),
  );
async function sweep(page: Page, chart: Locator) {
  const box = await chart.boundingBox();
  if (!box) throw new Error("No chart to sweep.");
  const y = box.y + box.height * 0.45;
  await page.mouse.move(box.x + box.width * 0.25, y, { steps: 12 });
  await page.mouse.move(box.x + box.width * 0.85, y, { steps: 60 });
  await pause(500);
}

type Scene = {
  hash: string;
  ready: string;
  /** Before the camera runs. */
  prepare?: (page: Page) => Promise<void>;
  /** A clip when given, a still otherwise. */
  play?: (page: Page) => Promise<void>;
};
const chain = ".opt-chain td[data-side]:visible";
const widest = (page: Page) =>
  page
    .locator("[role=dialog] svg:visible")
    .filter({ has: page.locator("path") });

const ask = async (page: Page, text: string) => {
  await page.locator(".chat-panel textarea").first().click();
  await page.keyboard.type(text, { delay: 35 });
  await page.keyboard.press("Enter");
};

const scenes: Record<string, Scene> = {
  economics: {
    hash: "monitor?fn=ECO",
    ready: ".macro-table .macro-range",
    play: async (page) => {
      await press(page, "Core CPI");
      await pause(900);
      await sweep(page, page.locator(".macro-detail .macro-chart"));
      await press(page, "Compare");
      await pause(1200);
      await press(page, "Z-scores");
      await pause(1100);
    },
  },
  fed: { hash: "monitor?fn=FED", ready: ".fed-matrix td[data-top]" },
  compute: { hash: "monitor?fn=AIX", ready: ".macro-gpus tbody tr" },
  groups: {
    hash: "markets?fn=SECT",
    ready: ".mkt-source",
    play: async (page) => {
      await press(page, "Whole market");
      await page.locator(".group-screen tbody tr").first().waitFor();
      await pause(700);
      await press(page, "Valuation");
      await pause(900);
      await page.locator(".group-map").scrollIntoViewIfNeeded();
      await pause(500);
      await sweep(page, page.locator(".group-map"));
    },
  },
  setup: {
    hash: "setup",
    ready: ".setup-intro",
    play: async (page) => {
      await glide(page, page.locator(".setup-example").last());
      await pause(650);
      await press(page, "Preview layout");
      await pause(1000);
      await glide(
        page,
        page
          .locator(".desk-cell")
          .nth(1)
          .getByRole("button", { name: /Move .* up/ }),
      );
      await pause(900);
      await glide(
        page,
        page.getByRole("button", { name: "Save and open desk" }),
        false,
      );
    },
  },
  // Never film the posts: they are other people's, and this is public.
  stocktwits: {
    hash: "monitor?fn=STWT",
    ready: ".bull-bar",
    play: async (page) => {
      await pause(1500);
      await press(page, "Watchers");
      await pause(1700);
      await press(page, "Bullish");
      await pause(1800);
    },
  },
  calendar: {
    hash: "monitor?fn=EVTS",
    ready: "main button[aria-label='Previous week']",
    // Few companies report around the year's end, so it opens on a busy week.
    prepare: async (page) => {
      for (let week = 0; week < 9; week++) await press(page, "Previous week");
      await page.locator(".evts-reaction").first().waitFor();
      await page.mouse.move(5, 5);
    },
    play: async (page) => {
      await pause(1800);
      for (const tab of ["Season preview", "Economy", "Dividends"]) {
        await press(page, tab);
        await pause(1700);
      }
    },
  },
  universe: {
    hash: "monitor?fn=MOST",
    ready: ".monitor-table",
    play: async (page) => {
      for (const choice of ["Europe", "US", "Mega"]) {
        await press(page, choice);
        await pause(1300);
      }
      await press(page, "Losers");
      await pause(1300);
    },
  },
  "us-etfs": {
    hash: "monitor?fn=ETFS",
    ready: ".fund-table",
    prepare: async (page) => {
      await press(page, "US");
      await page.mouse.move(5, 5);
      await pause(1500);
    },
    play: async (page) => {
      const pick = async (label: string, value: string | { label: string }) => {
        const field = page.getByLabel(label, { exact: true });
        await glide(page, field, false);
        await field.selectOption(value);
        await pause(1300);
      };
      await pick("Dividend yield", { label: "Over 4%" });
      await press(page, "ETF");
      await pick("Category", "High Yield Bond");
      await pick("Fee", { label: "Up to 0.5%" });
      await press(page, "Performance");
      await pause(1800);
    },
  },
  // Needs DEMO_AI=1 and a gateway key: the assistant really answers.
  tables: {
    hash: "desk",
    ready: "main",
    prepare: async (page) => {
      await page.keyboard.press("ControlOrMeta+j");
      await ask(
        page,
        "Table of AAPL, MSFT, NVDA, AMZN, META and AVGO with price, market cap and net margin. No comment.",
      );
      await page.locator(".table-view").waitFor({ timeout: 90_000 });
      await pause(8000);
    },
    play: async (page) => {
      await ask(page, "Add P/E and PEG. No comment.");
      await page.locator(".table-older").waitFor({ timeout: 90_000 });
      await pause(1500);
      await glide(page, page.getByRole("button", { name: "Expand table" }));
      await pause(1200);
      await glide(
        page,
        page.locator("[role=dialog]").getByRole("button", { name: "PEG" }),
      );
      await pause(2000);
    },
  },
  contracts: {
    hash: "security?ticker=NVDA&fn=OMON",
    ready: chain,
    play: async (page) => {
      const row = page.locator(".opt-chain tr:visible", { hasText: "145" });
      await glide(page, row.first().locator("td[data-side]").first());
      await page.locator("[role=dialog]").waitFor();
      await pause(2500);
      const charts = widest(page);
      let best = charts.first();
      let width = 0;
      for (const chart of await charts.all()) {
        const box = await chart.boundingBox();
        if (box && box.width > width) [best, width] = [chart, box.width];
      }
      await sweep(page, best);
      await glide(page, page.getByRole("button", { name: "Higher strike" }));
      await pause(2500);
    },
  },
  volatility: {
    hash: "security?ticker=NVDA&fn=IVOL",
    ready: ".recharts-surface",
    prepare: async (page) => {
      await page.getByText("One expiry over the past year").waitFor();
      await pause(5000);
      await page
        .locator(".recharts-surface:visible")
        .first()
        .evaluate((node) =>
          node.closest("section")?.scrollIntoView({ block: "start" }),
        );
    },
    play: async (page) => {
      await sweep(page, page.locator(".recharts-surface:visible").first());
      const expiry = page
        .locator("section", { hasText: "One expiry over the past year" })
        .last();
      await expiry.evaluate((node) =>
        node.scrollIntoView({ block: "start", behavior: "smooth" }),
      );
      await pause(1200);
      await sweep(page, expiry.locator(".recharts-surface").first());
    },
  },
  strategy: {
    hash: "security?ticker=NVDA&fn=OMON",
    ready: chain,
    prepare: async (page) => {
      await press(page, "Strategy");
      await page.locator(".opt-presets button").first().waitFor();
      await page
        .locator(".opt-presets")
        .evaluate((node) => node.scrollIntoView({ block: "start" }));
      await pause(1500);
    },
    play: async (page) => {
      const presets = page.locator(".opt-presets button");
      const count = Math.min(await presets.count(), 8);
      for (const index of [2, 4, 6].filter((item) => item < count)) {
        await glide(page, presets.nth(index));
        await pause(1300);
      }
    },
  },
  positioning: {
    hash: "security?ticker=NVDA&fn=OMON",
    ready: chain,
    prepare: async (page) => {
      await press(page, "Positioning");
      await page.locator(".recharts-surface").first().waitFor();
      await page.mouse.move(5, 5);
      await pause(4000);
    },
  },
  europe: {
    hash: "markets?fn=SECT",
    ready: ".mkt-sectors",
    prepare: async (page) => {
      await press(page, "US");
      await pause(2500);
    },
    play: async (page) => {
      await press(page, "Europe");
      await pause(1400);
      await press(page, "Universe");
      await pause(1300);
      await press(page, "Performance");
      await pause(1500);
    },
  },
  etfs: {
    hash: "markets?fn=ETFS",
    ready: ".fund-table",
    play: async (page) => {
      const search = page.getByRole("searchbox", {
        name: "Search fund or ticker",
      });
      await glide(page, search);
      await search.pressSequentially("msci world", { delay: 90 });
      await pause(1100);
      await press(page, "Fee");
      await pause(500);
      await press(page, "Fee");
      await pause(1200);
      await search.fill("");
    },
  },
  fundamentals: {
    hash: "markets?fn=LIST",
    ready: ".stock-table",
    prepare: async (page) => {
      await press(page, "US");
      await press(page, "Growth");
      await page.mouse.move(5, 5);
      await pause(1500);
    },
  },
};

const ffmpeg = (...args: string[]) =>
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
const SIZE =
  "scale=1600:1000:flags=lanczos:in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv";

async function film(
  page: Page,
  name: string,
  play: (page: Page) => Promise<void>,
) {
  const folder = mkdtempSync(join(tmpdir(), "changelog-"));
  const client = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  let filming = true;
  client.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    if (!filming) return;
    const file = join(folder, `${frames.length}.jpg`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, at: metadata.timestamp ?? Date.now() / 1000 });
    void client.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await client.send("Page.startScreencast", { format: "jpeg", quality: 95 });
  await pause(500);
  await play(page);
  filming = false;
  await client.send("Page.stopScreencast");
  const list = frames
    .map(({ file, at }, index) => {
      const next = frames[index + 1]?.at ?? at + 1.2;
      return `file '${file}'\nduration ${Math.max(0.01, next - at).toFixed(3)}`;
    })
    .join("\n");
  writeFileSync(
    join(folder, "list.txt"),
    `${list}\nfile '${frames.at(-1)?.file}'\n`,
  );
  ffmpeg(
    ...["-f", "concat", "-safe", "0", "-i", join(folder, "list.txt")],
    ...[
      "-vf",
      `${SIZE},fps=24,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
      "-c:v",
      "libx264",
    ],
    ...["-crf", "25", "-preset", "slow", "-movflags", "+faststart", "-an"],
    join(OUT, `${name}.mp4`),
  );
  rmSync(folder, { recursive: true });
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const wanted = Object.entries(scenes).filter(
  ([name]) => !only.length || only.includes(name),
);
async function shoot(name: string, { hash, ready, prepare, play }: Scene) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("stockwatcher.assistant", "0");
    addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent =
        "nextjs-portal{display:none!important}#film-cursor{position:fixed;z-index:99999;width:22px;height:22px;margin:-11px;border-radius:50%;background:rgb(255 255 255/.35);border:2px solid #fff;box-shadow:0 0 6px #000;pointer-events:none}";
      const dot = document.createElement("div");
      dot.id = "film-cursor";
      document.documentElement.append(style, dot);
      dot.style.left = "-50px";
      document.addEventListener(
        "mousemove",
        (event) => {
          dot.style.left = `${event.clientX}px`;
          dot.style.top = `${event.clientY}px`;
        },
        true,
      );
    });
  });
  try {
    const signedIn = await context.request.post(`${ORIGIN}/auth/demo`, {
      headers: { origin: ORIGIN },
      maxRedirects: 0,
    });
    if (signedIn.status() >= 400)
      throw new Error(`The preview account is off (${signedIn.status()}).`);
    await page.goto(`${ORIGIN}/#${hash}`);
    await page.locator(ready).first().waitFor({ timeout: 30_000 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await pause(2500);
    await prepare?.(page);
    if (play) await film(page, name, play);
    const poster = join(OUT, `${name}.jpg`);
    if (play)
      ffmpeg(
        ...["-ss", "0.2", "-i", join(OUT, `${name}.mp4`), "-frames:v", "1"],
        ...["-vf", "scale=in_color_matrix=bt709:in_range=tv:out_range=pc"],
        ...["-q:v", "3", poster],
      );
    else {
      const still = join(tmpdir(), `${name}.png`);
      await page.screenshot({ path: still });
      ffmpeg(
        ...["-i", still, "-frames:v", "1"],
        ...["-vf", "scale=1600:1000:flags=lanczos", "-q:v", "3", poster],
      );
    }
    console.log("filmed", name);
  } catch (error) {
    console.error("failed", name, String(error).slice(0, 400));
    await page.screenshot({ path: join(tmpdir(), `failed-${name}.png`) });
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
for (let at = 0; at < wanted.length; at += 3)
  await Promise.all(
    wanted.slice(at, at + 3).map(([name, scene]) => shoot(name, scene)),
  );
await browser.close();
