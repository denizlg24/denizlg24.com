import { Hono } from "hono";
import { bearerMatches } from "./auth";
import {
  parseScreenshotRequest,
  SCREENSHOT_CONTENT_TYPE,
  ScreenshotError,
  type ScreenshotService,
} from "./screenshot";

const STATUS = {
  invalid_request: 400,
  busy: 429,
  timeout: 504,
  capture_failed: 502,
} as const;

export interface ScreenshotRouteOptions {
  token: string;
  screenshots: Pick<ScreenshotService, "capture">;
}

export function screenshotRoute({
  token,
  screenshots,
}: ScreenshotRouteOptions) {
  const app = new Hono();
  app.post("/screenshot", async (c) => {
    if (!bearerMatches(c.req.header("authorization"), token)) {
      return c.json({ error: { code: "unauthorized" } }, 401, {
        "www-authenticate": 'Bearer realm="browser"',
      });
    }
    try {
      const request = parseScreenshotRequest(
        await c.req.json().catch(() => null),
      );
      const shot = await screenshots.capture(request);
      return c.body(shot.bytes, 200, {
        "content-type": SCREENSHOT_CONTENT_TYPE,
        "cache-control": "no-store",
        "x-screenshot-width": String(shot.width),
        "x-screenshot-height": String(shot.height),
      });
    } catch (error) {
      if (error instanceof ScreenshotError) {
        return c.json(
          { error: { code: error.code, message: error.message } },
          STATUS[error.code],
        );
      }
      throw error;
    }
  });
  return app;
}
