import { describe, expect, test } from "bun:test";

import {
  fetchSiteIcon,
  type IconHttpResponse,
  type IconTransport,
  isFetchableIconUrl,
} from "./site-icon-fetch";

const KB = 1024;
const MAX_BYTES = 256 * KB;

function bytes(...values: number[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(values);
}

function filled(length: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(length).fill(7);
}

function text(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  const copy = new Uint8Array(encoded.length);
  copy.set(encoded);
  return copy;
}

function ok(
  contentType: string | null,
  body: Uint8Array<ArrayBuffer>,
  truncated = false,
): IconHttpResponse {
  return { status: 200, location: null, contentType, body, truncated };
}

function html(markup: string): IconHttpResponse {
  return ok("text/html; charset=utf-8", text(markup));
}

function redirect(location: string, status = 302): IconHttpResponse {
  return {
    status,
    location,
    contentType: null,
    body: new Uint8Array(0),
    truncated: false,
  };
}

const NOT_FOUND: IconHttpResponse = {
  status: 404,
  location: null,
  contentType: "text/html",
  body: text("not found"),
  truncated: false,
};

type Route = IconHttpResponse | (() => IconHttpResponse);

/** Serves canned responses by absolute URL, 404 for anything else, and records every request. */
function fakeTransport(routes: Record<string, Route>): {
  transport: IconTransport;
  requested: string[];
} {
  const requested: string[] = [];
  const transport: IconTransport = async (url) => {
    requested.push(url.href);
    const route = routes[url.href];
    if (route === undefined) return NOT_FOUND;
    return typeof route === "function" ? route() : route;
  };
  return { transport, requested };
}

const SITE = "https://example.com";
const PAGE = `${SITE}/`;

describe("isFetchableIconUrl", () => {
  function fetchable(raw: string): boolean {
    return isFetchableIconUrl(new URL(raw));
  }

  test("allows public https URLs on the default port", () => {
    expect(fetchable("https://example.com/favicon.ico")).toBe(true);
    expect(fetchable("https://sub.example.com/a/b.png?v=2#x")).toBe(true);
    expect(fetchable("https://example.com:443/icon.png")).toBe(true);
    expect(fetchable("https://8.8.8.8/icon.png")).toBe(true);
    expect(fetchable("https://[2606:4700::1111]/icon.png")).toBe(true);
  });

  test("refuses any scheme but https", () => {
    expect(fetchable("http://example.com/favicon.ico")).toBe(false);
    expect(fetchable("ftp://example.com/favicon.ico")).toBe(false);
    expect(fetchable("data:image/png;base64,AAAA")).toBe(false);
    expect(fetchable("file:///etc/passwd")).toBe(false);
  });

  test("refuses a non-default port", () => {
    expect(fetchable("https://example.com:8443/icon.png")).toBe(false);
    expect(fetchable("https://example.com:80/icon.png")).toBe(false);
    expect(fetchable("https://example.com:444/icon.png")).toBe(false);
  });

  test("refuses embedded credentials", () => {
    expect(fetchable("https://user:pass@example.com/icon.png")).toBe(false);
    expect(fetchable("https://user@example.com/icon.png")).toBe(false);
    expect(fetchable("https://:pass@example.com/icon.png")).toBe(false);
  });

  test("refuses localhost and its subdomains", () => {
    expect(fetchable("https://localhost/icon.png")).toBe(false);
    expect(fetchable("https://LOCALHOST/icon.png")).toBe(false);
    expect(fetchable("https://app.localhost/icon.png")).toBe(false);
    expect(fetchable("https://a.b.localhost/icon.png")).toBe(false);
  });

  test("allows names that only contain localhost", () => {
    expect(fetchable("https://localhost.example.com/icon.png")).toBe(true);
    expect(fetchable("https://notlocalhost.com/icon.png")).toBe(true);
  });

  test("refuses private IP literals", () => {
    for (const raw of [
      "https://10.0.0.1/",
      "https://127.0.0.1/",
      "https://192.168.1.1/",
      "https://172.16.0.1/",
      "https://169.254.169.254/",
      "https://100.64.1.1/",
      "https://0.0.0.0/",
      "https://[::1]/",
      "https://[::]/",
      "https://[fe80::1]/",
      "https://[fd00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[::ffff:10.0.0.1]/",
    ]) {
      expect({ raw, fetchable: fetchable(raw) }).toEqual({
        raw,
        fetchable: false,
      });
    }
  });

  test("refuses private IPv4 written in the alternative forms URL normalises", () => {
    expect(fetchable("https://2130706433/")).toBe(false);
    expect(fetchable("https://0x7f.1/")).toBe(false);
    expect(fetchable("https://0177.0.0.1/")).toBe(false);
  });
});

describe("fetchSiteIcon", () => {
  test("returns the best ranked icon that answers", async () => {
    const svg = text("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/favicon-192.png" type="image/png" sizes="192x192">
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
      `),
      [`${SITE}/icon.svg`]: ok("image/svg+xml", svg),
      [`${SITE}/favicon-192.png`]: ok("image/png", bytes(1, 2, 3)),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(9)),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toEqual({
      contentType: "image/svg+xml",
      bytes: svg,
      sourceUrl: `${SITE}/icon.svg`,
    });
  });

  test("tries candidates in rank order", async () => {
    const { transport, requested } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/p16.png" type="image/png" sizes="16x16">
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
        <link rel="icon" href="/p64.png" type="image/png" sizes="64x64">
      `),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
    const icons = requested.filter((url) => url !== PAGE);
    expect(icons).toEqual([
      `${SITE}/icon.svg`,
      `${SITE}/p64.png`,
      `${SITE}/p16.png`,
      `${SITE}/favicon.ico`,
    ]);
  });

  test("skips a candidate that does not answer 200", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
        <link rel="icon" href="/p64.png" type="image/png" sizes="64x64">
      `),
      [`${SITE}/icon.svg`]: { ...ok("image/svg+xml", bytes(1)), status: 500 },
      [`${SITE}/p64.png`]: ok("image/png", bytes(4, 5)),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toEqual({
      contentType: "image/png",
      bytes: bytes(4, 5),
      sourceUrl: `${SITE}/p64.png`,
    });
  });

  test("skips a 200 whose content type is not an accepted image", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
        <link rel="icon" href="/blob.png" type="image/png" sizes="64x64">
        <link rel="icon" href="/untyped.png" type="image/png" sizes="48x48">
        <link rel="icon" href="/good.png" type="image/png" sizes="32x32">
      `),
      [`${SITE}/icon.svg`]: html("<html>soft 404</html>"),
      [`${SITE}/blob.png`]: ok("application/octet-stream", bytes(1)),
      [`${SITE}/untyped.png`]: ok(null, bytes(1)),
      [`${SITE}/good.png`]: ok("image/png", bytes(8)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/good.png`);
  });

  test("normalises the stored content type", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/photo.jpg" sizes="64x64" type="image/jpeg">`,
      ),
      [`${SITE}/photo.jpg`]: ok("IMAGE/JPG; charset=binary", bytes(0xff, 0xd8)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.contentType).toBe("image/jpeg");
  });

  test("skips an empty body", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/empty.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/empty.png`]: ok("image/png", new Uint8Array(0)),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(1)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/favicon.ico`);
  });

  test("skips a truncated body", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/cut.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/cut.png`]: ok("image/png", filled(1000), true),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(1)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/favicon.ico`);
  });

  test("accepts a body of exactly 256 KB", async () => {
    const body = filled(MAX_BYTES);
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/max.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/max.png`]: ok("image/png", body),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/max.png`);
    expect(icon?.bytes.length).toBe(MAX_BYTES);
  });

  test("skips a body over 256 KB even when the transport does not flag it", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/big.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/big.png`]: ok("image/png", filled(MAX_BYTES + 1)),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(1)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/favicon.ico`);
  });

  test("falls back to /favicon.ico when the page links no icons", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html("<html><head><title>x</title></head></html>"),
      [`${SITE}/favicon.ico`]: ok(
        "image/vnd.microsoft.icon",
        bytes(0, 0, 1, 0),
      ),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toEqual({
      contentType: "image/vnd.microsoft.icon",
      bytes: bytes(0, 0, 1, 0),
      sourceUrl: `${SITE}/favicon.ico`,
    });
  });

  test("falls back to /favicon.ico when the page itself fails", async () => {
    const { transport } = fakeTransport({
      [PAGE]: { ...html("<html>oops</html>"), status: 500 },
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(3)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/favicon.ico`);
  });

  test("uses icons from the page's manifest", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/p16.png" type="image/png" sizes="16x16">
        <link rel="manifest" href="/site.webmanifest">
      `),
      [`${SITE}/site.webmanifest`]: ok(
        "application/manifest+json",
        text(
          JSON.stringify({
            icons: [
              { src: "/android-512.png", sizes: "512x512", type: "image/png" },
            ],
          }),
        ),
      ),
      [`${SITE}/android-512.png`]: ok("image/png", bytes(5, 1, 2)),
      [`${SITE}/p16.png`]: ok("image/png", bytes(1, 6)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/android-512.png`);
    expect(icon?.bytes).toEqual(bytes(5, 1, 2));
  });

  test("returns null when no candidate answers", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`<link rel="icon" href="/gone.png">`),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
  });

  test("never throws when the transport throws on every request", async () => {
    const transport: IconTransport = async () => {
      throw new Error("connection refused");
    };
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
  });

  test("moves past a candidate whose request throws", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
        <link rel="icon" href="/p64.png" type="image/png" sizes="64x64">
      `),
      [`${SITE}/icon.svg`]: () => {
        throw new Error("reset by peer");
      },
      [`${SITE}/p64.png`]: ok("image/png", bytes(6)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/p64.png`);
  });

  test("never throws when the page is garbage", async () => {
    const { transport } = fakeTransport({
      [PAGE]: ok("text/html", bytes(0xff, 0xfe, 0x00, 0x3c, 0x6c)),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
  });

  test("follows a redirect on an icon", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/icon.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/icon.png`]: redirect("/static/icon.png", 301),
      [`${SITE}/static/icon.png`]: ok("image/png", bytes(4, 2)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.contentType).toBe("image/png");
    expect(icon?.bytes).toEqual(bytes(4, 2));
  });

  test("follows a redirect on the page", async () => {
    const { transport } = fakeTransport({
      [PAGE]: redirect("https://www.example.com/", 301),
      "https://www.example.com/": html(
        `<link rel="icon" href="https://www.example.com/icon.svg" type="image/svg+xml">`,
      ),
      "https://www.example.com/icon.svg": ok("image/svg+xml", bytes(1)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.contentType).toBe("image/svg+xml");
  });

  test("follows three redirects", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/r0.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/r0.png`]: redirect(`${SITE}/r1.png`),
      [`${SITE}/r1.png`]: redirect(`${SITE}/r2.png`, 307),
      [`${SITE}/r2.png`]: redirect(`${SITE}/r3.png`, 308),
      [`${SITE}/r3.png`]: ok("image/png", bytes(3, 3, 3)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.bytes).toEqual(bytes(3, 3, 3));
  });

  test("gives up on a candidate after three redirects", async () => {
    const { transport, requested } = fakeTransport({
      [PAGE]: html(
        `<link rel="icon" href="/r0.png" type="image/png" sizes="64x64">`,
      ),
      [`${SITE}/r0.png`]: redirect(`${SITE}/r1.png`),
      [`${SITE}/r1.png`]: redirect(`${SITE}/r2.png`),
      [`${SITE}/r2.png`]: redirect(`${SITE}/r3.png`),
      [`${SITE}/r3.png`]: redirect(`${SITE}/r4.png`),
      [`${SITE}/r4.png`]: ok("image/png", bytes(4, 4, 4, 4)),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
    expect(requested).not.toContain(`${SITE}/r4.png`);
  });

  test("refuses redirects to URLs that are not fetchable", async () => {
    const targets = [
      "http://example.com/plain.png",
      "https://127.0.0.1/loop.png",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/local.png",
      "https://example.com:8443/port.png",
      "https://user:pw@example.com/creds.png",
    ];
    const routes: Record<string, Route> = {
      [PAGE]: html(
        targets
          .map(
            (_, index) =>
              `<link rel="icon" href="/hop${index}.png" type="image/png" sizes="${64 + index}x${64 + index}">`,
          )
          .join(""),
      ),
    };
    targets.forEach((target, index) => {
      routes[`${SITE}/hop${index}.png`] = redirect(target);
      routes[new URL(target).href] = ok("image/png", bytes(index + 1));
    });
    const { transport, requested } = fakeTransport(routes);
    expect(await fetchSiteIcon("example.com", { transport })).toBeNull();
    for (const target of targets) {
      expect(requested).not.toContain(new URL(target).href);
    }
  });

  test("a refused redirect moves on to the next candidate", async () => {
    const { transport } = fakeTransport({
      [PAGE]: html(`
        <link rel="icon" href="/icon.svg" type="image/svg+xml">
        <link rel="icon" href="/p64.png" type="image/png" sizes="64x64">
      `),
      [`${SITE}/icon.svg`]: redirect("https://10.0.0.5/icon.svg"),
      "https://10.0.0.5/icon.svg": ok("image/svg+xml", bytes(1)),
      [`${SITE}/p64.png`]: ok("image/png", bytes(2)),
    });
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/p64.png`);
  });

  test("resolves null within its time budget when the transport hangs", async () => {
    const transport: IconTransport = (_url, { signal }) =>
      new Promise<IconHttpResponse>((_resolve, reject) => {
        if (signal.aborted) reject(new Error("aborted"));
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const started = Date.now();
    expect(
      await fetchSiteIcon("example.com", { transport, timeoutMs: 50 }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("resolves null at its time budget when the transport never settles and ignores the abort signal", async () => {
    let calls = 0;
    const transport: IconTransport = () => {
      calls += 1;
      return new Promise<IconHttpResponse>(() => {});
    };
    const started = Date.now();
    const result = await Promise.race([
      fetchSiteIcon("example.com", { transport, timeoutMs: 50 }),
      new Promise<"hung">((resolve) =>
        setTimeout(() => resolve("hung"), 3_000),
      ),
    ]);
    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls).toBeGreaterThan(0);
  }, 10_000);

  test("does not resolve before its time budget when the transport hangs", async () => {
    const transport: IconTransport = () =>
      new Promise<IconHttpResponse>(() => {});
    const started = Date.now();
    expect(
      await fetchSiteIcon("example.com", { transport, timeoutMs: 200 }),
    ).toBeNull();
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  }, 10_000);

  test("still tries /favicon.ico after six linked icons fail", async () => {
    const linked = [1, 2, 3, 4, 5, 6].map((n) => `/broken-${n}.png`);
    const { transport, requested } = fakeTransport({
      [PAGE]: html(
        linked
          .map(
            (href, index) =>
              `<link rel="icon" href="${href}" type="image/png" sizes="${16 * (index + 1)}x${16 * (index + 1)}">`,
          )
          .join("\n"),
      ),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(0, 0, 1, 0)),
    });
    expect(await fetchSiteIcon("example.com", { transport })).toEqual({
      contentType: "image/x-icon",
      bytes: bytes(0, 0, 1, 0),
      sourceUrl: `${SITE}/favicon.ico`,
    });
    expect(requested).toContain(`${SITE}/favicon.ico`);
  });

  test("still tries /favicon.ico after six linked icons that throw", async () => {
    const routes: Record<string, Route> = {
      [PAGE]: html(
        [1, 2, 3, 4, 5, 6]
          .map(
            (n) =>
              `<link rel="icon" href="/throws-${n}.png" type="image/png" sizes="${n * 16}x${n * 16}">`,
          )
          .join(""),
      ),
      [`${SITE}/favicon.ico`]: ok("image/x-icon", bytes(7)),
    };
    for (let n = 1; n <= 6; n++) {
      routes[`${SITE}/throws-${n}.png`] = () => {
        throw new Error("reset by peer");
      };
    }
    const { transport } = fakeTransport(routes);
    const icon = await fetchSiteIcon("example.com", { transport });
    expect(icon?.sourceUrl).toBe(`${SITE}/favicon.ico`);
  });

  test("passes the transport a byte limit of at least 256 KB for icons", async () => {
    const limits: number[] = [];
    const transport: IconTransport = async (url, { maxBytes }) => {
      if (url.href === `${SITE}/favicon.ico`) limits.push(maxBytes);
      return url.href === PAGE ? html("") : NOT_FOUND;
    };
    await fetchSiteIcon("example.com", { transport });
    expect(limits.length).toBe(1);
    expect(limits[0] ?? 0).toBeGreaterThanOrEqual(MAX_BYTES);
  });
});
