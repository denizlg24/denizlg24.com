import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { type BrowserContext, chromium } from "playwright";
import { BrowserPool, type BrowserPoolOptions } from "./browser-pool";
import { type EgressProxy, startEgressProxy } from "./egress-proxy";
import {
  parseScreenshotRequest,
  SCREENSHOT_TIMEOUT_MS,
  type Screenshot,
  ScreenshotError,
  type ScreenshotErrorCode,
  type ScreenshotRequest,
  ScreenshotService,
} from "./screenshot";

const chromiumInstalled = existsSync(chromium.executablePath());

function caught(fn: () => void): ScreenshotError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ScreenshotError) return error;
    throw new Error(`expected a ScreenshotError, got ${String(error)}`);
  }
  throw new Error("expected parseScreenshotRequest to throw");
}

function expectInvalid(body: unknown): void {
  expect(caught(() => parseScreenshotRequest(body)).code).toBe(
    "invalid_request",
  );
}

async function rejection(promise: Promise<Screenshot>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the capture to reject");
}

async function rejectionCode(
  promise: Promise<Screenshot>,
): Promise<ScreenshotErrorCode | "not-a-screenshot-error"> {
  const error = await rejection(promise);
  return error instanceof ScreenshotError
    ? error.code
    : "not-a-screenshot-error";
}

async function waitUntil(
  condition: () => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

const EXAMPLE = "https://example.com/";

describe("parseScreenshotRequest", () => {
  test("fills width 1280, height 800 and waitMs 0 when only a url is given", () => {
    expect(parseScreenshotRequest({ url: EXAMPLE })).toEqual({
      url: EXAMPLE,
      width: 1280,
      height: 800,
      waitMs: 0,
    });
  });

  test("keeps explicit width, height and waitMs", () => {
    expect(
      parseScreenshotRequest({
        url: EXAMPLE,
        width: 1024,
        height: 768,
        waitMs: 2500,
      }),
    ).toEqual({ url: EXAMPLE, width: 1024, height: 768, waitMs: 2500 });
  });

  test("accepts an http url", () => {
    expect(parseScreenshotRequest({ url: "http://example.com/" }).url).toBe(
      "http://example.com/",
    );
  });

  test("accepts the inclusive bounds of every range", () => {
    expect(
      parseScreenshotRequest({
        url: EXAMPLE,
        width: 320,
        height: 200,
        waitMs: 0,
      }),
    ).toEqual({ url: EXAMPLE, width: 320, height: 200, waitMs: 0 });
    expect(
      parseScreenshotRequest({
        url: EXAMPLE,
        width: 1920,
        height: 1200,
        waitMs: 10_000,
      }),
    ).toEqual({ url: EXAMPLE, width: 1920, height: 1200, waitMs: 10_000 });
  });

  test("accepts a url of exactly 2048 characters", () => {
    const url = `${EXAMPLE}${"a".repeat(2048 - EXAMPLE.length)}`;
    expect(url.length).toBe(2048);
    expect(parseScreenshotRequest({ url }).url).toBe(url);
  });

  test("refuses a url of 2049 characters", () => {
    const url = `${EXAMPLE}${"a".repeat(2049 - EXAMPLE.length)}`;
    expect(url.length).toBe(2049);
    expectInvalid({ url });
  });

  test("refuses a missing url", () => {
    expectInvalid({});
    expectInvalid({ width: 1280, height: 800 });
  });

  test("refuses a body that is not an object", () => {
    expectInvalid(null);
    expectInvalid(undefined);
    expectInvalid(EXAMPLE);
    expectInvalid(42);
  });

  test("refuses schemes other than http and https", () => {
    expectInvalid({ url: "ftp://example.com/file" });
    expectInvalid({ url: "file:///etc/passwd" });
    expectInvalid({ url: "javascript:alert(1)" });
    expectInvalid({ url: "data:text/html,<h1>x</h1>" });
  });

  test("refuses a url that does not parse", () => {
    expectInvalid({ url: "not a url" });
  });

  test("refuses a width outside 320..1920", () => {
    expectInvalid({ url: EXAMPLE, width: 319 });
    expectInvalid({ url: EXAMPLE, width: 1921 });
  });

  test("refuses a height outside 200..1200", () => {
    expectInvalid({ url: EXAMPLE, height: 199 });
    expectInvalid({ url: EXAMPLE, height: 1201 });
  });

  test("refuses a waitMs outside 0..10000", () => {
    expectInvalid({ url: EXAMPLE, waitMs: -1 });
    expectInvalid({ url: EXAMPLE, waitMs: 10_001 });
  });

  test("refuses non-integer sizes and waits", () => {
    expectInvalid({ url: EXAMPLE, width: 800.5 });
    expectInvalid({ url: EXAMPLE, height: 600.5 });
    expectInvalid({ url: EXAMPLE, waitMs: 1.5 });
    expectInvalid({ url: EXAMPLE, width: "800" });
  });

  test("the error is a ScreenshotError carrying the invalid_request code", () => {
    const error = caught(() => parseScreenshotRequest({ url: "ftp://x/" }));
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("invalid_request");
    expect(error.message.length).toBeGreaterThan(0);
  });
});

test("the default capture ceiling is 30 seconds", () => {
  expect(SCREENSHOT_TIMEOUT_MS).toBe(30_000);
});

interface Hold {
  resolve: () => void;
  reject: (error: Error) => void;
}

interface ContextRecord {
  closed: boolean;
}

/**
 * A pool that counts the isolated contexts it hands out. In `hold` mode a
 * call parks before any browser is touched until the test resolves or
 * rejects it; otherwise it delegates to the real pool, so a capture runs on
 * a real context whose close is observed.
 */
class ScriptedPool extends BrowserPool {
  entered = 0;
  active = 0;
  peak = 0;
  hold = false;
  readonly holds: Hold[] = [];
  readonly contexts: ContextRecord[] = [];
  prepare: (context: BrowserContext) => Promise<void> = async () => {};

  override async withIsolatedContext<T>(
    viewport: { width: number; height: number },
    fn: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    this.entered += 1;
    this.active += 1;
    this.peak = Math.max(this.peak, this.active);
    try {
      if (this.hold) {
        await new Promise<void>((resolve, reject) => {
          this.holds.push({ resolve, reject });
        });
      }
      return await super.withIsolatedContext(viewport, async (context) => {
        const record: ContextRecord = { closed: false };
        this.contexts.push(record);
        context.on("close", () => {
          record.closed = true;
        });
        await this.prepare(context);
        return await fn(context);
      });
    } finally {
      this.active -= 1;
    }
  }
}

function poolOptions(proxyPort: number): BrowserPoolOptions {
  return {
    proxyServer: `http://127.0.0.1:${proxyPort}`,
    viewport: { width: 800, height: 600 },
    screen: { width: 1024, height: 768 },
    headless: true,
    locale: "en-US",
    maxSessions: 2,
    sessionIdleMs: 60_000,
  };
}

function request(
  overrides: Partial<ScreenshotRequest> = {},
): ScreenshotRequest {
  return {
    url: "https://fixture.example/",
    width: 400,
    height: 300,
    waitMs: 0,
    ...overrides,
  };
}

const quiet = { onError: () => {} };

describe("ScreenshotService queueing (held pool, no browser launched)", () => {
  function heldPool(): ScriptedPool {
    const pool = new ScriptedPool(poolOptions(9));
    pool.hold = true;
    return pool;
  }

  async function failAllHolds(pool: ScriptedPool): Promise<void> {
    while (pool.holds.length > 0) {
      const hold = pool.holds.shift();
      hold?.reject(new Error("pool refused the context"));
      await Bun.sleep(5);
    }
  }

  test("runs at most two captures at once and queues the rest", async () => {
    const pool = heldPool();
    const service = new ScreenshotService(pool, quiet);
    const captures = Array.from({ length: 5 }, () =>
      service.capture(request()).catch(() => null),
    );
    await waitUntil(() => pool.entered === 2, "two captures to start");
    await Bun.sleep(50);
    expect(pool.entered).toBe(2);
    expect(pool.active).toBe(2);

    while (pool.entered < 5 || pool.holds.length > 0) {
      await waitUntil(() => pool.holds.length > 0, "a held capture");
      pool.holds.shift()?.reject(new Error("pool refused the context"));
      await Bun.sleep(20);
      expect(pool.active).toBeLessThanOrEqual(2);
    }
    await Promise.all(captures);
    expect(pool.entered).toBe(5);
    expect(pool.peak).toBe(2);
  });

  test("honours a configured maxConcurrent", async () => {
    const pool = heldPool();
    const service = new ScreenshotService(pool, { ...quiet, maxConcurrent: 1 });
    const captures = Array.from({ length: 3 }, () =>
      service.capture(request()).catch(() => null),
    );
    await waitUntil(() => pool.entered === 1, "one capture to start");
    await Bun.sleep(50);
    expect(pool.entered).toBe(1);
    while (pool.entered < 3 || pool.holds.length > 0) {
      await waitUntil(() => pool.holds.length > 0, "a held capture");
      await failAllHolds(pool);
    }
    await Promise.all(captures);
    expect(pool.peak).toBe(1);
  });

  test("a failed capture releases its slot to the next queued one", async () => {
    const pool = heldPool();
    const service = new ScreenshotService(pool, quiet);
    const first = service.capture(request());
    const second = service.capture(request()).catch(() => null);
    const third = service.capture(request()).catch(() => null);
    await waitUntil(() => pool.entered === 2, "two captures to start");
    await Bun.sleep(30);
    expect(pool.entered).toBe(2);

    pool.holds.shift()?.reject(new Error("pool refused the context"));
    expect(await rejection(first)).toBeDefined();
    await waitUntil(() => pool.entered === 3, "the queued capture to start");

    await failAllHolds(pool);
    await Promise.all([second, third]);
  });

  test("refuses with busy once eight captures are queued behind two running", async () => {
    const pool = heldPool();
    const service = new ScreenshotService(pool, quiet);
    const settled: boolean[] = [];
    const captures = Array.from({ length: 10 }, (_, index) => {
      settled[index] = false;
      return service
        .capture(request())
        .catch(() => null)
        .finally(() => {
          settled[index] = true;
        });
    });
    await waitUntil(() => pool.entered === 2, "two captures to start");
    await Bun.sleep(30);
    expect(settled.every((done) => !done)).toBe(true);

    expect(await rejectionCode(service.capture(request()))).toBe("busy");
    expect(pool.entered).toBe(2);

    await failAllHolds(pool);
    while (pool.entered < 10 || pool.holds.length > 0) {
      await waitUntil(() => pool.holds.length > 0, "a held capture");
      await failAllHolds(pool);
    }
    await Promise.all(captures);
  });

  test("accepts a new capture again once the queue has room", async () => {
    const pool = heldPool();
    const service = new ScreenshotService(pool, quiet);
    const captures = Array.from({ length: 10 }, () =>
      service.capture(request()).catch(() => null),
    );
    await waitUntil(() => pool.entered === 2, "two captures to start");
    expect(await rejectionCode(service.capture(request()))).toBe("busy");

    pool.holds.shift()?.reject(new Error("pool refused the context"));
    await waitUntil(() => pool.entered === 3, "a queued capture to start");
    const late = service.capture(request()).catch((error: unknown) => error);

    while (pool.entered < 11 || pool.holds.length > 0) {
      await waitUntil(() => pool.holds.length > 0, "a held capture");
      await failAllHolds(pool);
    }
    await Promise.all(captures);
    const outcome = await late;
    expect(
      outcome instanceof ScreenshotError ? outcome.code : "not-busy",
    ).not.toBe("busy");
    expect(pool.entered).toBe(11);
  });
});

describe.skipIf(!chromiumInstalled)("ScreenshotService on Chromium", () => {
  let proxy: EgressProxy;
  let pool: ScriptedPool;

  beforeAll(() => {
    proxy = startEgressProxy({ port: 0, allowPrivate: true });
    pool = new ScriptedPool(poolOptions(proxy.port));
  });

  afterAll(async () => {
    await pool.close();
    await proxy.close();
  });

  function servePage(): (context: BrowserContext) => Promise<void> {
    return async (context) => {
      await context.route("**/*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<html><body style='background:#123456'><h1>Fixture</h1></body></html>",
        }),
      );
    };
  }

  function lastContext(): ContextRecord {
    const record = pool.contexts.at(-1);
    if (record === undefined) throw new Error("no context was opened");
    return record;
  }

  test("returns WebP bytes at the requested size and closes the context", async () => {
    pool.prepare = servePage();
    const before = pool.contexts.length;
    const shot = await new ScreenshotService(pool, quiet).capture(
      request({ width: 400, height: 300 }),
    );
    const header = new TextDecoder().decode(shot.bytes.subarray(0, 12));
    expect(header.slice(0, 4)).toBe("RIFF");
    expect(header.slice(8, 12)).toBe("WEBP");
    expect(shot.width).toBe(400);
    expect(shot.height).toBe(300);
    expect(pool.contexts.length).toBe(before + 1);
    await waitUntil(() => lastContext().closed, "the context to close");
  }, 30_000);

  test("several captures complete through two slots, each releasing on success", async () => {
    pool.prepare = servePage();
    pool.peak = 0;
    const service = new ScreenshotService(pool, quiet);
    const shots = await Promise.all(
      Array.from({ length: 5 }, () => service.capture(request())),
    );
    expect(shots).toHaveLength(5);
    expect(pool.peak).toBeLessThanOrEqual(2);
    expect(pool.contexts.every((record) => record.closed)).toBe(true);
  }, 30_000);

  test("a navigation error rejects with capture_failed and closes the context", async () => {
    pool.prepare = async (context) => {
      await context.route("**/*", (route) => route.abort("failed"));
    };
    const code = await rejectionCode(
      new ScreenshotService(pool, quiet).capture(request()),
    );
    expect(code).toBe("capture_failed");
    await waitUntil(() => lastContext().closed, "the context to close");
  }, 30_000);

  test("a capture past the timeout rejects with timeout and its context is still closed", async () => {
    pool.prepare = async (context) => {
      await context.route("**/*", () => {});
    };
    const started = Date.now();
    const code = await rejectionCode(
      new ScreenshotService(pool, { ...quiet, timeoutMs: 300 }).capture(
        request(),
      ),
    );
    expect(code).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5_000);
    await waitUntil(
      () => lastContext().closed,
      "the timed-out context to close",
    );
  }, 30_000);

  test("a timed-out capture releases its slot", async () => {
    pool.prepare = async (context) => {
      await context.route("**/*", () => {});
    };
    const service = new ScreenshotService(pool, {
      ...quiet,
      maxConcurrent: 1,
      timeoutMs: 3_000,
    });
    expect(await rejectionCode(service.capture(request()))).toBe("timeout");
    pool.prepare = servePage();
    const shot = await service.capture(request());
    expect(shot.width).toBe(400);
  }, 30_000);
});
