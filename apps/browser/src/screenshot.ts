import type { BrowserContext } from "playwright";
import type { BrowserPool } from "./browser-pool";

export const SCREENSHOT_CONTENT_TYPE = "image/webp";
export const SCREENSHOT_TIMEOUT_MS = 30_000;
const MAX_CONCURRENT = 2;
const MAX_QUEUED = 8;
const WEBP_QUALITY = 80;
const NETWORK_IDLE_MS = 5_000;

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MAX_WAIT_MS = 10_000;

export interface ScreenshotRequest {
  url: string;
  width: number;
  height: number;
  waitMs: number;
}

export interface Screenshot {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

export type ScreenshotErrorCode =
  | "invalid_request"
  | "busy"
  | "timeout"
  | "capture_failed";

export class ScreenshotError extends Error {
  constructor(
    readonly code: ScreenshotErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScreenshotError";
  }
}

function boundedInteger(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new ScreenshotError(
      "invalid_request",
      `${name} must be an integer from ${min} to ${max}`,
    );
  }
  return value;
}

export function parseScreenshotRequest(body: unknown): ScreenshotRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ScreenshotError("invalid_request", "A JSON object is required");
  }
  const { url, width, height, waitMs } = body as Record<string, unknown>;
  if (typeof url !== "string" || url.length > 2_048) {
    throw new ScreenshotError("invalid_request", "url must be a string");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ScreenshotError("invalid_request", "url is not a valid URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ScreenshotError("invalid_request", "url must be http or https");
  }
  return {
    url: parsed.toString(),
    width: boundedInteger(width, "width", DEFAULT_WIDTH, 320, 1920),
    height: boundedInteger(height, "height", DEFAULT_HEIGHT, 200, 1200),
    waitMs: boundedInteger(waitMs, "waitMs", 0, 0, MAX_WAIT_MS),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One-shot captures on the agent's own Chromium. Each capture gets a fresh
 * context from the pool's browser, so the egress proxy (the SSRF boundary) and
 * the stealth launch flags apply exactly as they do for a browsing session,
 * and nothing a page stored survives it.
 */
export class ScreenshotService {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly pool: BrowserPool,
    private readonly options: {
      maxConcurrent?: number;
      timeoutMs?: number;
      onError?: (error: unknown) => void;
    } = {},
  ) {}

  get inFlight(): number {
    return this.active;
  }

  private async acquire(): Promise<void> {
    const limit = this.options.maxConcurrent ?? MAX_CONCURRENT;
    if (this.active < limit) {
      this.active += 1;
      return;
    }
    if (this.waiting.length >= MAX_QUEUED) {
      throw new ScreenshotError("busy", "Too many captures in flight");
    }
    // The finishing capture hands its slot over without decrementing.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active -= 1;
  }

  async capture(request: ScreenshotRequest): Promise<Screenshot> {
    await this.acquire();
    try {
      return await this.run(request);
    } finally {
      this.release();
    }
  }

  private async run(request: ScreenshotRequest): Promise<Screenshot> {
    const timeoutMs = this.options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(1, deadline - Date.now());
    const timeoutError = () =>
      new ScreenshotError(
        "timeout",
        `The capture did not finish in ${timeoutMs / 1000}s`,
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timeoutError()), timeoutMs);
    });
    try {
      return await this.pool.withIsolatedContext(
        { width: request.width, height: request.height },
        (context) =>
          Promise.race([this.take(context, request, remaining), expired]),
      );
    } catch (error) {
      // Navigation shares the deadline, so its own timeout (or the context
      // closing under it) can settle first; past the deadline it is a timeout.
      if (Date.now() >= deadline) throw timeoutError();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async take(
    context: BrowserContext,
    request: ScreenshotRequest,
    remaining: () => number,
  ): Promise<Screenshot> {
    try {
      const page = await context.newPage();
      await page.goto(request.url, {
        waitUntil: "load",
        timeout: remaining(),
      });
      await page
        .waitForLoadState("networkidle", {
          timeout: Math.min(NETWORK_IDLE_MS, remaining()),
        })
        .catch(() => undefined);
      if (request.waitMs > 0)
        await sleep(Math.min(request.waitMs, remaining()));
      // Playwright encodes png and jpeg only; CDP can hand back webp directly.
      const session = await context.newCDPSession(page);
      const { data } = await session.send("Page.captureScreenshot", {
        format: "webp",
        quality: WEBP_QUALITY,
      });
      return {
        bytes: new Uint8Array(Buffer.from(data, "base64")),
        width: request.width,
        height: request.height,
      };
    } catch (error) {
      if (error instanceof ScreenshotError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ScreenshotError(
        "capture_failed",
        message.split("\n")[0] ?? "capture failed",
      );
    }
  }
}
