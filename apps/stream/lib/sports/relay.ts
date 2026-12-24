import "server-only";

import { randomUUID } from "node:crypto";
import { type Browser, type BrowserContext, chromium } from "playwright-core";

const providers = new Set(["gooz.aapmains.net", "streamec.st"]);
const sessions = new Map<string, { owner: string; close: () => void }>();
const viewport = { width: 960, height: 540 };
let browser: Promise<Browser> | undefined;

export function sportsRelayEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.STREAM_SPORTS_RELAY === "1"
  );
}

function relayBrowser() {
  browser ??= chromium
    .launch({
      channel: "chrome",
      chromiumSandbox: true,
      args: ["--mute-audio"],
    })
    .then((instance) => {
      instance.once("disconnected", () => {
        browser = undefined;
      });
      return instance;
    })
    .catch((error: unknown) => {
      browser = undefined;
      throw error;
    });
  return browser;
}

export async function startSportsRelay(
  owner: string,
  url: string,
  offer: string,
) {
  const provider = new URL(url);
  if (provider.protocol !== "https:" || !providers.has(provider.hostname)) {
    return null;
  }
  if (sessions.size >= 3) return null;

  const id = randomUUID();
  let context: BrowserContext | undefined;
  let expiry: ReturnType<typeof setTimeout>;
  const close = () => {
    if (!sessions.delete(id)) return;
    clearTimeout(expiry);
    void context?.close().catch(() => undefined);
  };
  sessions.set(id, { owner, close });
  expiry = setTimeout(close, 45_000);

  try {
    const instance = await relayBrowser();
    context = await instance.newContext({ viewport, acceptDownloads: false });
    if (!sessions.has(id)) {
      await context.close();
      return null;
    }
    const page = await context.newPage();
    context.once("close", close);
    page.on("popup", (popup) => void popup.close().catch(() => undefined));
    await page.exposeFunction("sportsRelayState", (state: string) => {
      if (!sessions.has(id)) return;
      clearTimeout(expiry);
      if (state === "connected") expiry = setTimeout(close, 2 * 60 * 60_000);
      else if (state === "disconnected") expiry = setTimeout(close, 10_000);
      else if (state === "failed" || state === "closed") close();
      else expiry = setTimeout(close, 45_000);
    });
    await page.goto(provider.href, {
      waitUntil: "domcontentloaded",
      timeout: 12_000,
    });
    const player = page.locator("video:visible").first();
    await player.waitFor({ timeout: 8_000 });
    // Click the page's visible player. Calling video.play() alone does not
    // start providers that load their sources from their own click handler.
    const bounds = await player.boundingBox();
    if (!bounds) throw new Error("Missing provider player surface");
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll("video")).some(
          (video) =>
            !video.paused && video.readyState >= 2 && video.videoWidth > 0,
        ),
      undefined,
      { timeout: 15_000 },
    );
    const answer = await page.evaluate(async (sdp) => {
      const video = Array.from(document.querySelectorAll("video")).find(
        (element) =>
          !element.paused && element.readyState >= 2 && element.videoWidth > 0,
      ) as (HTMLVideoElement & { captureStream(): MediaStream }) | undefined;
      if (!video) throw new Error("Provider video did not start");
      const capture = video.captureStream();
      const tracks = capture.getTracks();
      if (
        !capture.getAudioTracks().length ||
        !capture.getVideoTracks().length
      ) {
        throw new Error("Provider did not expose both capture tracks");
      }

      const peer = new RTCPeerConnection();
      const publish = (
        window as Window & {
          sportsRelayState?(state: string): Promise<void>;
        }
      ).sportsRelayState;
      peer.onconnectionstatechange = () => void publish?.(peer.connectionState);
      for (const track of tracks) {
        peer.addTrack(track, capture);
        track.addEventListener(
          "ended",
          () => {
            peer.close();
            void publish?.("closed");
          },
          { once: true },
        );
      }
      await peer.setRemoteDescription({ type: "offer", sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      await new Promise<void>((resolve) => {
        const complete = () => {
          peer.removeEventListener("icegatheringstatechange", gathered);
          clearTimeout(timer);
          resolve();
        };
        const gathered = () => {
          if (peer.iceGatheringState === "complete") complete();
        };
        const timer = setTimeout(complete, 3_000);
        peer.addEventListener("icegatheringstatechange", gathered);
        gathered();
      });
      return peer.localDescription?.sdp;
    }, offer);

    if (!answer || !sessions.has(id))
      throw new Error("Relay closed during negotiation");
    return { id, answer };
  } catch (error) {
    close();
    console.warn(
      "[stream] sports relay could not start",
      error instanceof Error
        ? error.message.split("\n")[0]?.replace(/https?:\/\/[^\s]+/g, "[url]")
        : "error",
    );
    return null;
  }
}

export function stopSportsRelay(owner: string, id: string) {
  const session = sessions.get(id);
  if (session?.owner === owner) session.close();
}
