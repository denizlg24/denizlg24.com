import { randomUUID } from "node:crypto";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Frame,
  type Page,
} from "playwright-core";

const providers = new Map([
  ["gooz.aapmains.net", "https://gooz.aapmains.net"],
  ["streamec.st", "https://embedcenter.st"],
]);
const sessions = new Map<string, { owner: string; close: () => void }>();
const viewport = { width: 960, height: 540 };
let browser: Promise<Browser> | undefined;

export function relayBrowser() {
  const env = { ...process.env };
  delete env.STREAM_RELAY_TOKEN;
  browser ??= chromium
    .launch({
      executablePath: process.env.STREAM_RELAY_CHROMIUM_PATH,
      channel: process.env.STREAM_RELAY_CHROMIUM_PATH ? undefined : "chrome",
      chromiumSandbox: true,
      env,
      args: [
        "--mute-audio",
        // Forge sets no-new-privileges. Use the user namespace sandbox instead of the setuid helper.
        ...(process.platform === "linux" ? ["--disable-setuid-sandbox"] : []),
      ],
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

async function findPlayerFrame(page: Page, playerOrigin: string) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && !page.isClosed()) {
    const frames = page.frames().filter((frame) => {
      if (frame === page.mainFrame()) return true;
      return URL.parse(frame.url())?.origin === playerOrigin;
    });
    const visible = await Promise.all(
      frames.map((frame) =>
        frame
          .locator("video:visible")
          .first()
          .isVisible()
          .catch(() => false),
      ),
    );
    const frame = frames[visible.indexOf(true)];
    if (frame) return frame;
    await Bun.sleep(200);
  }
  throw new Error(
    "Timed out waiting for a visible video in the provider frames",
  );
}

async function playerDebugSession(context: BrowserContext, frame: Frame) {
  let target = frame;
  for (;;) {
    try {
      return await context.newCDPSession(target);
    } catch (error) {
      const parent = target.parentFrame();
      if (
        !parent ||
        !(error instanceof Error) ||
        !error.message.includes(
          "This frame does not have a separate CDP session",
        )
      ) {
        throw error;
      }
      target = parent;
    }
  }
}

export async function startSportsRelay(
  owner: string,
  url: string,
  offer: string,
  iceServers: RTCIceServer[],
) {
  if (!URL.canParse(url)) return null;
  const provider = new URL(url);
  const playerOrigin = providers.get(provider.hostname);
  if (
    provider.protocol !== "https:" ||
    !playerOrigin ||
    provider.port ||
    provider.username ||
    provider.password
  ) {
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
    await page.goto(provider.href, {
      waitUntil: "domcontentloaded",
      timeout: 12_000,
    });
    const frame = await findPlayerFrame(page, playerOrigin);
    const player = frame.locator("video:visible").first();
    // Click the page's visible player. Calling video.play() alone does not
    // start providers that load their sources from their own click handler.
    const bounds = await player.boundingBox({ timeout: 1_000 });
    if (!bounds) throw new Error("Missing provider player surface");
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await frame.waitForFunction(
      () =>
        Array.from(document.querySelectorAll("video")).some(
          (video) =>
            !video.paused && video.readyState >= 2 && video.videoWidth > 0,
        ),
      undefined,
      { timeout: 15_000 },
    );
    // Keep TURN credentials and the signaling binding outside the provider's JavaScript world.
    const cdp = await playerDebugSession(context, frame);
    const worldName = "stream-relay";
    await cdp.send("Runtime.addBinding", {
      name: "sportsRelayState",
      executionContextName: worldName,
    });
    const { frameTree } = await cdp.send("Page.getFrameTree");
    // Same-process iframes appear in their parent target's frame tree.
    const pending = [frameTree];
    const matchingIds = [];
    for (const { frame: candidate, childFrames } of pending) {
      if (candidate.url + (candidate.urlFragment ?? "") === frame.url()) {
        matchingIds.push(candidate.id);
      }
      if (childFrames) pending.push(...childFrames);
    }
    if (matchingIds.length !== 1)
      throw new Error("Could not uniquely identify the player frame");
    const world = await cdp.send("Page.createIsolatedWorld", {
      frameId: matchingIds[0],
      worldName,
    });
    cdp.on(
      "Runtime.bindingCalled",
      ({ name, payload: state, executionContextId }) => {
        if (
          name !== "sportsRelayState" ||
          executionContextId !== world.executionContextId
        )
          return;
        if (!sessions.has(id)) return;
        clearTimeout(expiry);
        if (state === "connected") expiry = setTimeout(close, 2 * 60 * 60_000);
        else if (state === "disconnected") expiry = setTimeout(close, 10_000);
        else if (state === "failed" || state === "closed") close();
        else expiry = setTimeout(close, 45_000);
      },
    );
    const result = await cdp.send("Runtime.evaluate", {
      expression: `(${negotiate.toString()})(${JSON.stringify(offer)}, ${JSON.stringify(iceServers)})`,
      contextId: world.executionContextId,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ?? "Negotiation failed",
      );
    const answer: unknown = result.result.value;

    if (typeof answer !== "string" || !answer || !sessions.has(id))
      throw new Error("Relay closed during negotiation");
    return { id, answer };
  } catch (error) {
    close();
    console.warn(
      "[stream] sports relay could not start",
      provider.hostname,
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

async function negotiate(sdp: string, iceServers: RTCIceServer[]) {
  const video = Array.from(document.querySelectorAll("video")).find(
    (element) =>
      !element.paused && element.readyState >= 2 && element.videoWidth > 0,
  ) as (HTMLVideoElement & { captureStream(): MediaStream }) | undefined;
  if (!video) throw new Error("Provider video did not start");
  const capture = video.captureStream();
  const tracks = capture.getTracks();
  if (!capture.getAudioTracks().length || !capture.getVideoTracks().length) {
    throw new Error("Provider did not expose both capture tracks");
  }

  const peer = new RTCPeerConnection({ iceServers });
  const publish = (
    window as Window & {
      sportsRelayState?(state: string): void;
    }
  ).sportsRelayState;
  peer.onconnectionstatechange = () => publish?.(peer.connectionState);
  for (const track of tracks) {
    peer.addTrack(track, capture);
    track.addEventListener(
      "ended",
      () => {
        peer.close();
        publish?.("closed");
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
    const timer = setTimeout(complete, 6_000);
    peer.addEventListener("icegatheringstatechange", gathered);
    gathered();
  });
  return peer.localDescription?.sdp;
}

export async function shutdownRelay() {
  for (const { close } of sessions.values()) close();
  await browser?.then((instance) => instance.close());
}
