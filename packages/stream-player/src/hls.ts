import { airPlaySupported } from "./media-apis";

const HLS_MIME = /^(application|audio)\/(vnd\.apple\.|x-)?mpegurl$/i;

export function isHls(mimeType: string): boolean {
  return HLS_MIME.test(mimeType);
}

function mseSupported(): boolean {
  return "MediaSource" in window || "ManagedMediaSource" in window;
}

function nativeSupport(): boolean {
  return (
    document
      .createElement("video")
      .canPlayType("application/vnd.apple.mpegurl") !== ""
  );
}

export function canPlayHls(): boolean {
  return mseSupported() || nativeSupport();
}

/**
 * Safari plays HLS itself, and AirPlay only works when it does. Elsewhere
 * hls.js recovers from a stumbling live stream better than the browser.
 */
export function needsHlsEngine(mimeType: string): boolean {
  return (
    isHls(mimeType) &&
    mseSupported() &&
    !(airPlaySupported() && nativeSupport())
  );
}

export interface HlsSession {
  /** Where live playback should sit, when the stream is live. */
  livePosition: () => number | null;
  destroy: () => void;
}

/** Loads hls.js on first use, so films never pay for it. */
export async function attachHls(
  video: HTMLVideoElement,
  url: string,
  onFatal: () => void,
): Promise<HlsSession> {
  const { default: Hls } = await import("hls.js");
  const hls = new Hls({ liveDurationInfinity: true });
  let recovered = false;
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
      recovered = true;
      hls.recoverMediaError();
      return;
    }
    onFatal();
  });
  hls.loadSource(url);
  hls.attachMedia(video);
  return {
    livePosition: () => hls.liveSyncPosition,
    destroy: () => hls.destroy(),
  };
}
