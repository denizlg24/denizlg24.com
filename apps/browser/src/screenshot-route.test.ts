import { describe, expect, test } from "bun:test";
import { createBrowserApp } from "./app";
import { BrowserPool } from "./browser-pool";
import { type BrowserConfig, configFromEnv } from "./config";
import { McpSessions } from "./mcp-sessions";
import {
  type Screenshot,
  ScreenshotError,
  type ScreenshotErrorCode,
  type ScreenshotRequest,
  ScreenshotService,
} from "./screenshot";
import { screenshotRoute } from "./screenshot-route";

const TOKEN = "s".repeat(40);
const MCP_TOKEN = "m".repeat(40);
const SCREENSHOT_TOKEN = "k".repeat(40);
const PAGE = "https://example.com/";

/** "RIFF" <size> "WEBP" then a few payload bytes; only identity is asserted. */
const FAKE_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x0c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20,
]);

type Outcome = { shot: Screenshot } | { error: ScreenshotError };

class FakeCapture {
  readonly requests: ScreenshotRequest[] = [];
  outcome: Outcome = {
    shot: { bytes: FAKE_WEBP, width: 1280, height: 800 },
  };

  readonly capture = async (
    request: ScreenshotRequest,
  ): Promise<Screenshot> => {
    this.requests.push(request);
    if ("error" in this.outcome) throw this.outcome.error;
    return this.outcome.shot;
  };
}

function post(
  body: string,
  authorization: string | null,
  contentType = "application/json",
): RequestInit {
  const headers: Record<string, string> = { "content-type": contentType };
  if (authorization !== null) headers.authorization = authorization;
  return { method: "POST", headers, body };
}

async function errorOf(
  response: Response,
): Promise<{ code: string; message: string }> {
  const body: unknown = await response.json();
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "code" in body.error &&
    typeof body.error.code === "string" &&
    "message" in body.error &&
    typeof body.error.message === "string"
  ) {
    return { code: body.error.code, message: body.error.message };
  }
  throw new Error(`not an error body: ${JSON.stringify(body)}`);
}

/** 401 and 503 are specified as `{ error: { code } }`; only the code is asserted. */
async function codeOf(response: Response): Promise<string> {
  const body: unknown = await response.json();
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "code" in body.error &&
    typeof body.error.code === "string"
  ) {
    return body.error.code;
  }
  throw new Error(`not an error body: ${JSON.stringify(body)}`);
}

describe("POST /screenshot", () => {
  function setup() {
    const fake = new FakeCapture();
    const route = screenshotRoute({
      token: TOKEN,
      screenshots: { capture: fake.capture },
    });
    return { fake, route };
  }

  test("answers 401 unauthorized without a bearer", async () => {
    const { fake, route } = setup();
    const response = await route.request(
      "/screenshot",
      post(JSON.stringify({ url: PAGE }), null),
    );
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthorized");
    expect(fake.requests).toHaveLength(0);
  });

  test("answers 401 unauthorized for a wrong bearer", async () => {
    const { fake, route } = setup();
    const response = await route.request(
      "/screenshot",
      post(JSON.stringify({ url: PAGE }), `Bearer ${"x".repeat(40)}`),
    );
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthorized");
    expect(fake.requests).toHaveLength(0);
  });

  test("checks the bearer before the body", async () => {
    const { route } = setup();
    const response = await route.request(
      "/screenshot",
      post(JSON.stringify({ url: "ftp://example.com/" }), "Bearer nope"),
    );
    expect(response.status).toBe(401);
  });

  test("returns the captured WebP with size headers and no-store", async () => {
    const { route } = setup();
    const response = await route.request(
      "/screenshot",
      post(JSON.stringify({ url: PAGE }), `Bearer ${TOKEN}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("x-screenshot-width")).toBe("1280");
    expect(response.headers.get("x-screenshot-height")).toBe("800");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FAKE_WEBP);
  });

  test("hands the capture the parsed request with defaults filled", async () => {
    const { fake, route } = setup();
    await route.request(
      "/screenshot",
      post(JSON.stringify({ url: PAGE }), `Bearer ${TOKEN}`),
    );
    expect(fake.requests).toEqual([
      { url: PAGE, width: 1280, height: 800, waitMs: 0 },
    ]);
  });

  test("passes an explicit size through and reports the captured size", async () => {
    const { fake, route } = setup();
    fake.outcome = { shot: { bytes: FAKE_WEBP, width: 640, height: 480 } };
    const response = await route.request(
      "/screenshot",
      post(
        JSON.stringify({ url: PAGE, width: 640, height: 480, waitMs: 250 }),
        `Bearer ${TOKEN}`,
      ),
    );
    expect(response.status).toBe(200);
    expect(fake.requests).toEqual([
      { url: PAGE, width: 640, height: 480, waitMs: 250 },
    ]);
    expect(response.headers.get("x-screenshot-width")).toBe("640");
    expect(response.headers.get("x-screenshot-height")).toBe("480");
  });

  test("answers 400 invalid_request for a body the parser refuses, without capturing", async () => {
    const { fake, route } = setup();
    const response = await route.request(
      "/screenshot",
      post(JSON.stringify({ url: "ftp://example.com/" }), `Bearer ${TOKEN}`),
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("invalid_request");
    expect(error.message.length).toBeGreaterThan(0);
    expect(fake.requests).toHaveLength(0);
  });

  test("answers 400 invalid_request for a body that is not JSON", async () => {
    const { fake, route } = setup();
    const response = await route.request(
      "/screenshot",
      post("{not json", `Bearer ${TOKEN}`),
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("invalid_request");
    expect(fake.requests).toHaveLength(0);
  });

  const mapping: Array<[ScreenshotErrorCode, number]> = [
    ["invalid_request", 400],
    ["busy", 429],
    ["capture_failed", 502],
    ["timeout", 504],
  ];

  for (const [code, status] of mapping) {
    test(`maps a ${code} capture error to ${status} with { error: { code, message } }`, async () => {
      const { route, fake } = setup();
      fake.outcome = { error: new ScreenshotError(code, `failed: ${code}`) };
      const response = await route.request(
        "/screenshot",
        post(JSON.stringify({ url: PAGE }), `Bearer ${TOKEN}`),
      );
      expect(response.status).toBe(status);
      const error = await errorOf(response);
      expect(error.code).toBe(code);
      expect(typeof error.message).toBe("string");
    });
  }
});

const BASE_CONFIG: BrowserConfig = {
  port: 0,
  token: MCP_TOKEN,
  proxyPort: 0,
  allowPrivateEgress: true,
  viewport: { width: 800, height: 600 },
  screen: { width: 1024, height: 768 },
  headless: true,
  locale: "en-US",
  maxSessions: 1,
  sessionIdleMs: 60_000,
  mcpIdleMs: 60_000,
  outputDir: `${import.meta.dir}/../.test-output`,
};

/** A service whose capture never touches the pool. */
class CannedScreenshots extends ScreenshotService {
  calls = 0;

  override async capture(_request: ScreenshotRequest): Promise<Screenshot> {
    this.calls += 1;
    return { bytes: FAKE_WEBP, width: 1280, height: 800 };
  }
}

describe("createBrowserApp /screenshot", () => {
  function app(config: BrowserConfig, withScreenshots: boolean) {
    const pool = new BrowserPool({
      proxyServer: "http://127.0.0.1:9",
      viewport: config.viewport,
      screen: config.screen,
      headless: true,
      locale: config.locale,
      maxSessions: config.maxSessions,
      sessionIdleMs: config.sessionIdleMs,
    });
    const sessions = new McpSessions({
      pool,
      playwright: {
        browser: { browserName: "chromium", isolated: false },
        capabilities: ["vision"],
        imageResponses: "allow",
        outputDir: config.outputDir,
        saveSession: false,
      },
      idleMs: config.mcpIdleMs,
    });
    const screenshots = withScreenshots
      ? new CannedScreenshots(pool)
      : undefined;
    return {
      screenshots,
      app: createBrowserApp({ config, pool, sessions, screenshots }),
    };
  }

  function shoot(target: ReturnType<typeof app>["app"], bearer: string) {
    return target.request(
      "/screenshot",
      post(JSON.stringify({ url: PAGE }), `Bearer ${bearer}`),
    );
  }

  test("accepts the MCP token when no screenshot token is set", async () => {
    const { app: target } = app(BASE_CONFIG, true);
    const response = await shoot(target, MCP_TOKEN);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
  });

  test("accepts the screenshot token when one is set", async () => {
    const { app: target } = app(
      { ...BASE_CONFIG, screenshotToken: SCREENSHOT_TOKEN },
      true,
    );
    expect((await shoot(target, SCREENSHOT_TOKEN)).status).toBe(200);
  });

  test("refuses the MCP token once a separate screenshot token is set", async () => {
    const { app: target, screenshots } = app(
      { ...BASE_CONFIG, screenshotToken: SCREENSHOT_TOKEN },
      true,
    );
    const response = await shoot(target, MCP_TOKEN);
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthorized");
    expect(screenshots?.calls).toBe(0);
  });

  test("answers 503 not_configured without a screenshot service", async () => {
    const { app: target } = app(BASE_CONFIG, false);
    const response = await shoot(target, MCP_TOKEN);
    expect(response.status).toBe(503);
    expect(await codeOf(response)).toBe("not_configured");
  });
});

describe("configFromEnv screenshot token", () => {
  const mcp = "b".repeat(48);

  test("is undefined when BROWSER_SCREENSHOT_TOKEN is absent", () => {
    expect(
      configFromEnv({ BROWSER_MCP_TOKEN: mcp }).screenshotToken,
    ).toBeUndefined();
  });

  test("reads a token of 32 characters or more", () => {
    const token = "c".repeat(32);
    expect(
      configFromEnv({ BROWSER_MCP_TOKEN: mcp, BROWSER_SCREENSHOT_TOKEN: token })
        .screenshotToken,
    ).toBe(token);
  });

  test("throws for a token shorter than 32 characters", () => {
    expect(() =>
      configFromEnv({
        BROWSER_MCP_TOKEN: mcp,
        BROWSER_SCREENSHOT_TOKEN: "c".repeat(31),
      }),
    ).toThrow();
  });
});
