import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "bun";

import {
  HttpScreenshotClient,
  type ScreenshotRequest,
  ScreenshotUnavailableError,
  screenshotClientFromEnv,
} from "./screenshots";

const TOKEN = "t".repeat(48);
const BROWSER = "https://browser.example.test";

/** "RIFF" <size> "WEBP" "VP8 " — only identity is asserted, never decoded. */
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x0c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20,
]);

const REQUEST: ScreenshotRequest = {
  url: "https://site.forge.example.com/",
  width: 1280,
  height: 800,
  waitMs: 0,
};

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

function webpResponse(bytes: Uint8Array<ArrayBuffer> = WEBP): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "image/webp",
      "x-screenshot-width": "1280",
      "x-screenshot-height": "800",
    },
  });
}

function fakeFetch(respond: () => Response | Promise<Response>): {
  fetch: typeof fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const impl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    return await respond();
  };
  return { fetch: Object.assign(impl, { preconnect: fetch.preconnect }), seen };
}

async function unavailable(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ScreenshotUnavailableError;
  }
  throw new Error("expected the capture to reject");
}

describe("HttpScreenshotClient", () => {
  test("POSTs the request as JSON to <baseUrl>/screenshot with the bearer", async () => {
    const fake = fakeFetch(() => webpResponse());
    await new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    }).capture(REQUEST);
    expect(fake.seen).toHaveLength(1);
    const [call] = fake.seen;
    expect(call?.url).toBe(`${BROWSER}/screenshot`);
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get("content-type")).toStartWith("application/json");
    expect(JSON.parse(call?.body ?? "null")).toEqual(REQUEST);
  });

  test("returns the response bytes as image/webp with the size", async () => {
    const fake = fakeFetch(() => webpResponse());
    const image = await new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    }).capture(REQUEST);
    expect(new Uint8Array(image.bytes)).toEqual(WEBP);
    expect(image.contentType).toBe("image/webp");
    expect(image.width).toBe(1280);
    expect(image.height).toBe(800);
  });

  for (const status of [400, 401, 429, 500, 502, 503, 504]) {
    test(`throws ScreenshotUnavailableError on a ${status}`, async () => {
      const fake = fakeFetch(
        () =>
          new Response(
            JSON.stringify({ error: { code: "x", message: "no" } }),
            {
              status,
              headers: { "content-type": "application/json" },
            },
          ),
      );
      const client = new HttpScreenshotClient({
        baseUrl: BROWSER,
        token: TOKEN,
        fetch: fake.fetch,
      });
      expect(await unavailable(client.capture(REQUEST))).toBe(true);
    });
  }

  test("throws ScreenshotUnavailableError on a 200 that is not image/webp", async () => {
    const fake = fakeFetch(
      () =>
        new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const client = new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    });
    expect(await unavailable(client.capture(REQUEST))).toBe(true);
  });

  test("throws ScreenshotUnavailableError on a 200 image/png", async () => {
    const fake = fakeFetch(
      () =>
        new Response(WEBP, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    const client = new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    });
    expect(await unavailable(client.capture(REQUEST))).toBe(true);
  });

  test("throws ScreenshotUnavailableError on an empty image/webp body", async () => {
    const fake = fakeFetch(() => webpResponse(new Uint8Array(0)));
    const client = new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    });
    expect(await unavailable(client.capture(REQUEST))).toBe(true);
  });

  test("throws ScreenshotUnavailableError when the network fails", async () => {
    const fake = fakeFetch(() => {
      throw new TypeError("fetch failed: connection refused");
    });
    const client = new HttpScreenshotClient({
      baseUrl: BROWSER,
      token: TOKEN,
      fetch: fake.fetch,
    });
    expect(await unavailable(client.capture(REQUEST))).toBe(true);
  });
});

describe("screenshotClientFromEnv", () => {
  const MCP = "m".repeat(48);
  const SHOT = "s".repeat(48);
  let browser: Server<undefined>;
  const authorizations: Array<string | null> = [];

  beforeAll(() => {
    browser = Bun.serve<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        authorizations.push(request.headers.get("authorization"));
        return webpResponse();
      },
    });
  });

  afterAll(() => {
    browser.stop(true);
  });

  function browserUrl(): string {
    return `http://127.0.0.1:${browser.port}`;
  }

  test("is null with nothing configured", () => {
    expect(screenshotClientFromEnv({})).toBeNull();
  });

  test("is null with a URL but no token", () => {
    expect(screenshotClientFromEnv({ BROWSER_URL: browserUrl() })).toBeNull();
  });

  test("is null with a token but no URL", () => {
    expect(screenshotClientFromEnv({ BROWSER_MCP_TOKEN: MCP })).toBeNull();
    expect(
      screenshotClientFromEnv({ BROWSER_SCREENSHOT_TOKEN: SHOT }),
    ).toBeNull();
  });

  test("falls back to BROWSER_MCP_TOKEN", async () => {
    const client = screenshotClientFromEnv({
      BROWSER_URL: browserUrl(),
      BROWSER_MCP_TOKEN: MCP,
    });
    if (client === null) throw new Error("expected a client");
    authorizations.length = 0;
    await client.capture(REQUEST);
    expect(authorizations).toEqual([`Bearer ${MCP}`]);
  });

  test("works with only BROWSER_SCREENSHOT_TOKEN", async () => {
    const client = screenshotClientFromEnv({
      BROWSER_URL: browserUrl(),
      BROWSER_SCREENSHOT_TOKEN: SHOT,
    });
    if (client === null) throw new Error("expected a client");
    authorizations.length = 0;
    await client.capture(REQUEST);
    expect(authorizations).toEqual([`Bearer ${SHOT}`]);
  });

  test("prefers BROWSER_SCREENSHOT_TOKEN over BROWSER_MCP_TOKEN", async () => {
    const client = screenshotClientFromEnv({
      BROWSER_URL: browserUrl(),
      BROWSER_MCP_TOKEN: MCP,
      BROWSER_SCREENSHOT_TOKEN: SHOT,
    });
    if (client === null) throw new Error("expected a client");
    authorizations.length = 0;
    await client.capture(REQUEST);
    expect(authorizations).toEqual([`Bearer ${SHOT}`]);
  });
});
