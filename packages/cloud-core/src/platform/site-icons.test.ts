import { describe, expect, test } from "bun:test";
import type { SiteIconContentType } from "@repo/schemas/platform";

import {
  acceptIconContentType,
  type IconCandidate,
  parseIconLinks,
  parseManifestIcons,
  rankIconCandidates,
} from "./site-icons";

const PAGE = "https://example.com/blog/post";

function link(
  url: string,
  type: string | null = null,
  size: number | null = null,
): IconCandidate {
  return { url, source: "link", type, size };
}

function fromManifest(
  url: string,
  type: string | null = null,
  size: number | null = null,
): IconCandidate {
  return { url, source: "manifest", type, size };
}

function urls(candidates: readonly IconCandidate[]): string[] {
  return candidates.map((candidate) => candidate.url);
}

function linkUrls(html: string, pageUrl: string = PAGE): string[] {
  return urls(parseIconLinks(html, pageUrl).candidates);
}

describe("parseIconLinks", () => {
  test("accepts every icon rel token, in any case, and in a token list", () => {
    const html = `
      <link rel="icon" href="/a.png">
      <link rel="shortcut icon" href="/b.ico">
      <link rel="ICON" href="/c.png">
      <link rel="Shortcut Icon" href="/d.ico">
      <link rel="apple-touch-icon" href="/e.png">
      <link rel="apple-touch-icon-precomposed" href="/f.png">
      <link rel="shortcut" href="/g.ico">
      <link rel="Apple-Touch-Icon" href="/h.png">
    `;
    expect(linkUrls(html)).toEqual([
      "https://example.com/a.png",
      "https://example.com/b.ico",
      "https://example.com/c.png",
      "https://example.com/d.ico",
      "https://example.com/e.png",
      "https://example.com/f.png",
      "https://example.com/g.ico",
      "https://example.com/h.png",
    ]);
  });

  test("ignores mask-icon, stylesheet and other rels", () => {
    const html = `
      <link rel="mask-icon" href="/mask.svg" color="#000">
      <link rel="stylesheet" href="/site.css">
      <link rel="preload" href="/font.woff2">
      <link rel="canonical" href="/blog/post">
      <link rel="icon" href="/real.png">
    `;
    expect(linkUrls(html)).toEqual(["https://example.com/real.png"]);
  });

  test("a rel containing manifest goes to manifests, not candidates", () => {
    const parsed = parseIconLinks(
      `<link rel="manifest" href="/site.webmanifest"><link rel="icon" href="/i.png">`,
      PAGE,
    );
    expect(parsed.manifests).toEqual(["https://example.com/site.webmanifest"]);
    expect(urls(parsed.candidates)).toEqual(["https://example.com/i.png"]);
  });

  test("lists several manifests in document order", () => {
    const parsed = parseIconLinks(
      `<link rel="manifest" href="/one.json"><link rel="MANIFEST" href="two.json">`,
      PAGE,
    );
    expect(parsed.manifests).toEqual([
      "https://example.com/one.json",
      "https://example.com/blog/two.json",
    ]);
  });

  test("resolves relative, root-relative and protocol-relative hrefs against the page URL", () => {
    const html = `
      <link rel="icon" href="favicon.png">
      <link rel="icon" href="/root.png">
      <link rel="icon" href="../up.png">
      <link rel="icon" href="//cdn.example.net/cdn.png">
      <link rel="icon" href="https://other.example.org/abs.png">
    `;
    expect(linkUrls(html)).toEqual([
      "https://example.com/blog/favicon.png",
      "https://example.com/root.png",
      "https://example.com/up.png",
      "https://cdn.example.net/cdn.png",
      "https://other.example.org/abs.png",
    ]);
  });

  test("resolves hrefs against an absolute <base href>", () => {
    const html = `
      <head>
        <base href="https://static.example.org/assets/">
        <link rel="icon" href="icon.png">
        <link rel="icon" href="/root.png">
      </head>
    `;
    expect(linkUrls(html)).toEqual([
      "https://static.example.org/assets/icon.png",
      "https://static.example.org/root.png",
    ]);
  });

  test("resolves a relative <base href> against the page, then hrefs against it", () => {
    const html = `<base href="/static/v2/"><link rel="icon" href="icon.png">`;
    expect(linkUrls(html)).toEqual(["https://example.com/static/v2/icon.png"]);
  });

  test("resolves manifest hrefs against <base href> too", () => {
    const parsed = parseIconLinks(
      `<base href="https://static.example.org/assets/"><link rel="manifest" href="app.webmanifest">`,
      PAGE,
    );
    expect(parsed.manifests).toEqual([
      "https://static.example.org/assets/app.webmanifest",
    ]);
  });

  test("keeps http and https hrefs and drops data:, javascript: and other schemes", () => {
    const html = `
      <link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">
      <link rel="icon" href="javascript:alert(1)">
      <link rel="icon" href="ftp://example.com/ftp.png">
      <link rel="icon" href="http://example.com/plain.png">
      <link rel="icon" href="https://example.com/secure.png">
    `;
    expect(linkUrls(html)).toEqual([
      "http://example.com/plain.png",
      "https://example.com/secure.png",
    ]);
  });

  test("drops a data: manifest", () => {
    const parsed = parseIconLinks(
      `<link rel="manifest" href="data:application/json,{}">`,
      PAGE,
    );
    expect(parsed.manifests).toEqual([]);
  });

  test("ignores links inside HTML comments", () => {
    const html = `
      <!-- <link rel="icon" href="/hidden.png"> -->
      <!--
        <link rel="apple-touch-icon" href="/hidden-too.png">
        <link rel="manifest" href="/hidden.webmanifest">
      -->
      <link rel="icon" href="/shown.png">
    `;
    const parsed = parseIconLinks(html, PAGE);
    expect(urls(parsed.candidates)).toEqual(["https://example.com/shown.png"]);
    expect(parsed.manifests).toEqual([]);
  });

  test("ignores icon links without an href", () => {
    const html = `<link rel="icon" type="image/png"><link rel="icon" href="/ok.png">`;
    expect(linkUrls(html)).toEqual(["https://example.com/ok.png"]);
  });

  test("reads double-quoted, single-quoted and unquoted attribute values", () => {
    const html = `
      <link rel="icon" href="/double.png">
      <link rel='icon' href='/single.png'>
      <link rel=icon href=/unquoted.png>
      <link rel='shortcut icon' href="/mixed.ico" sizes=48x48>
    `;
    const { candidates } = parseIconLinks(html, PAGE);
    expect(urls(candidates)).toEqual([
      "https://example.com/double.png",
      "https://example.com/single.png",
      "https://example.com/unquoted.png",
      "https://example.com/mixed.ico",
    ]);
    expect(candidates[3]?.size).toBe(48);
  });

  test("reads attributes in any order", () => {
    const html = `<link href="/first.png" sizes="64x64" type="image/png" rel="icon">`;
    expect(parseIconLinks(html, PAGE).candidates).toEqual([
      link("https://example.com/first.png", "image/png", 64),
    ]);
  });

  test("takes the largest edge across every declared size", () => {
    const html = `
      <link rel="icon" href="/multi.ico" sizes="16x16 32x32">
      <link rel="icon" href="/desc.ico" sizes="64x64 16x16 48x48">
      <link rel="apple-touch-icon" href="/touch.png" sizes="180x180">
      <link rel="icon" href="/wide.png" sizes="48x24">
    `;
    const sizes = parseIconLinks(html, PAGE).candidates.map((c) => c.size);
    expect(sizes).toEqual([32, 64, 180, 48]);
  });

  test("an 'any' or missing sizes gives a null size", () => {
    const html = `
      <link rel="icon" href="/any.svg" sizes="any">
      <link rel="icon" href="/none.png">
    `;
    const sizes = parseIconLinks(html, PAGE).candidates.map((c) => c.size);
    expect(sizes).toEqual([null, null]);
  });

  test("lowercases the type and strips its parameters", () => {
    const html = `
      <link rel="icon" href="/a.png" type="Image/PNG; charset=binary">
      <link rel="icon" href="/b.svg" type="IMAGE/SVG+XML">
      <link rel="icon" href="/c.png">
    `;
    const types = parseIconLinks(html, PAGE).candidates.map((c) => c.type);
    expect(types).toEqual(["image/png", "image/svg+xml", null]);
  });

  test("returns candidates in document order, each sourced from a link", () => {
    const html = `
      <html><head>
        <meta charset="utf-8">
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
        <link rel="manifest" href="/site.webmanifest">
        <link rel="mask-icon" href="/safari-pinned-tab.svg" color="#5bbad5">
        <link rel="icon" href="/icon.svg" type="image/svg+xml" sizes="any">
      </head><body></body></html>
    `;
    expect(parseIconLinks(html, "https://example.com/")).toEqual({
      candidates: [
        link("https://example.com/apple-touch-icon.png", null, 180),
        link("https://example.com/favicon-32x32.png", "image/png", 32),
        link("https://example.com/favicon-16x16.png", "image/png", 16),
        link("https://example.com/icon.svg", "image/svg+xml", null),
      ],
      manifests: ["https://example.com/site.webmanifest"],
    });
  });

  test("a page with no links yields nothing", () => {
    expect(parseIconLinks("<html><body>hi</body></html>", PAGE)).toEqual({
      candidates: [],
      manifests: [],
    });
    expect(parseIconLinks("", PAGE)).toEqual({ candidates: [], manifests: [] });
  });

  test("decodes &amp;amp; in an href once, to a literal &amp;", () => {
    expect(
      linkUrls(`<link rel="icon" href="/icon?size=64&amp;amp;token=abc">`),
    ).toEqual(["https://example.com/icon?size=64&amp;token=abc"]);
  });

  test("decodes &amp; in an href to an ampersand", () => {
    expect(
      linkUrls(`<link rel="icon" href="/icon?size=64&amp;token=abc">`),
    ).toEqual(["https://example.com/icon?size=64&token=abc"]);
  });

  test("decodes decimal numeric character references in an href", () => {
    expect(
      linkUrls(`<link rel="icon" href="/icon?size=64&#38;token=abc">`),
    ).toEqual(["https://example.com/icon?size=64&token=abc"]);
    expect(linkUrls(`<link rel="icon" href="/ic&#111;n.png">`)).toEqual([
      "https://example.com/icon.png",
    ]);
  });

  test("decodes hexadecimal numeric character references in an href", () => {
    expect(
      linkUrls(`<link rel="icon" href="/icon?size=64&#x26;token=abc">`),
    ).toEqual(["https://example.com/icon?size=64&token=abc"]);
    expect(linkUrls(`<link rel="icon" href="/ic&#X6F;n.png">`)).toEqual([
      "https://example.com/icon.png",
    ]);
    expect(linkUrls(`<link rel="icon" href="&#x2f;icon.png">`)).toEqual([
      "https://example.com/icon.png",
    ]);
  });

  for (const [label, open, close] of [
    ["<script>", "<script>", "</script>"],
    [
      "<script> with attributes",
      '<script type="text/javascript">',
      "</script>",
    ],
    ["<style>", "<style>", "</style>"],
    ["<textarea>", "<textarea>", "</textarea>"],
    ["<title>", "<title>", "</title>"],
    ["an HTML comment", "<!--", "-->"],
  ] as const) {
    test(`ignores an icon link inside ${label}`, () => {
      const html = `<html><head>${open}<link rel="icon" href="/hidden.png"><link rel="manifest" href="/hidden.webmanifest">${close}<link rel="icon" href="/shown.png"></head></html>`;
      const parsed = parseIconLinks(html, PAGE);
      expect(urls(parsed.candidates)).toEqual([
        "https://example.com/shown.png",
      ]);
      expect(parsed.manifests).toEqual([]);
    });
  }

  test("ignores an icon link written into a script string", () => {
    const html = `<script>document.head.innerHTML += '<link rel="icon" href="/injected.png">';</script><link rel="icon" href="/real.png">`;
    expect(linkUrls(html)).toEqual(["https://example.com/real.png"]);
  });

  test("ignores links in an uppercase <SCRIPT> element", () => {
    const html = `<SCRIPT><link rel="icon" href="/hidden.png"></SCRIPT><link rel="icon" href="/shown.png">`;
    expect(linkUrls(html)).toEqual(["https://example.com/shown.png"]);
  });

  describe("pathological input", () => {
    const FILLER = 512 * 1024;
    const BUDGET_MS = 100;

    function timed(html: string): {
      parsed: ReturnType<typeof parseIconLinks>;
      ms: number;
    } {
      const started = performance.now();
      const parsed = parseIconLinks(html, PAGE);
      return { parsed, ms: performance.now() - started };
    }

    const cases: [string, string][] = [
      ["an unterminated comment", `<!--${"a".repeat(FILLER)}`],
      ["repeated unterminated comment openers", "<!--".repeat(FILLER / 4)],
      ["an unterminated <link ", `<link ${"a".repeat(FILLER)}`],
      ["repeated unterminated <link openers", "<link ".repeat(FILLER / 6)],
      [
        "an unterminated <link with many attributes",
        `<link ${"x=1 ".repeat(FILLER / 4)}`,
      ],
      [
        "an unterminated double-quoted attribute",
        `<link rel="icon" href="${"a".repeat(FILLER)}`,
      ],
      [
        "an unterminated single-quoted attribute",
        `<link rel='icon' href='${"a".repeat(FILLER)}`,
      ],
      [
        "an unterminated quoted attribute holding tag-like text",
        `<link rel="icon" title="${"<link rel='icon' href='/x.png'> ".repeat(FILLER / 32)}`,
      ],
    ];

    for (const [label, html] of cases) {
      test(`returns quickly with no candidates for ${label}`, () => {
        expect(html.length).toBeGreaterThanOrEqual(FILLER - 32);
        const { parsed, ms } = timed(html);
        expect(parsed.candidates).toEqual([]);
        expect(ms).toBeLessThan(BUDGET_MS);
      });
    }
  });
});

describe("parseManifestIcons", () => {
  const MANIFEST = "https://example.com/app/site.webmanifest";

  test("resolves each src against the manifest URL with its type and size", () => {
    const json = JSON.stringify({
      name: "Example",
      icons: [
        { src: "icons/192.png", type: "image/png", sizes: "192x192" },
        { src: "/512.png", type: "image/png", sizes: "512x512" },
        {
          src: "https://cdn.example.net/any.svg",
          type: "image/svg+xml",
          sizes: "any",
        },
        { src: "../plain.png" },
      ],
    });
    expect(parseManifestIcons(json, MANIFEST)).toEqual([
      fromManifest("https://example.com/app/icons/192.png", "image/png", 192),
      fromManifest("https://example.com/512.png", "image/png", 512),
      fromManifest("https://cdn.example.net/any.svg", "image/svg+xml", null),
      fromManifest("https://example.com/plain.png", null, null),
    ]);
  });

  test("takes the largest edge of several sizes", () => {
    const json = JSON.stringify({
      icons: [{ src: "/multi.png", sizes: "48x48 96x96 72x72" }],
    });
    expect(parseManifestIcons(json, MANIFEST).map((c) => c.size)).toEqual([96]);
  });

  test("lowercases a manifest type", () => {
    const json = JSON.stringify({
      icons: [{ src: "/a.png", type: "Image/PNG" }],
    });
    expect(parseManifestIcons(json, MANIFEST).map((c) => c.type)).toEqual([
      "image/png",
    ]);
  });

  test("invalid JSON gives nothing", () => {
    expect(parseManifestIcons("{not json", MANIFEST)).toEqual([]);
    expect(parseManifestIcons("", MANIFEST)).toEqual([]);
    expect(parseManifestIcons("<html></html>", MANIFEST)).toEqual([]);
  });

  test("JSON without an icons array gives nothing", () => {
    for (const json of [
      "{}",
      '{"icons":"nope"}',
      '{"icons":{"src":"/a.png"}}',
      '{"icons":null}',
      "null",
      "[]",
      '"text"',
      "42",
    ]) {
      expect(parseManifestIcons(json, MANIFEST)).toEqual([]);
    }
  });

  test("skips entries whose src is not a string, keeping the rest", () => {
    const json = JSON.stringify({
      icons: [
        { src: 5 },
        { src: null },
        { type: "image/png" },
        null,
        "string-entry",
        { src: ["/x.png"] },
        { src: "/ok.png" },
      ],
    });
    expect(urls(parseManifestIcons(json, MANIFEST))).toEqual([
      "https://example.com/ok.png",
    ]);
  });

  test("skips maskable-only and other purposes without any", () => {
    const json = JSON.stringify({
      icons: [
        { src: "/maskable.png", purpose: "maskable" },
        { src: "/mono.png", purpose: "monochrome" },
        { src: "/mask-mono.png", purpose: "maskable monochrome" },
        { src: "/any.png", purpose: "any" },
        { src: "/any-maskable.png", purpose: "any maskable" },
        { src: "/maskable-any.png", purpose: "maskable any" },
        { src: "/no-purpose.png" },
      ],
    });
    expect(urls(parseManifestIcons(json, MANIFEST))).toEqual([
      "https://example.com/any.png",
      "https://example.com/any-maskable.png",
      "https://example.com/maskable-any.png",
      "https://example.com/no-purpose.png",
    ]);
  });

  test("every entry is sourced from the manifest", () => {
    const json = JSON.stringify({
      icons: [{ src: "/a.png" }, { src: "/b.png" }],
    });
    expect(
      parseManifestIcons(json, MANIFEST).map((candidate) => candidate.source),
    ).toEqual(["manifest", "manifest"]);
  });
});

describe("rankIconCandidates", () => {
  const ORIGIN = "https://example.com";
  const FAVICON = `${ORIGIN}/favicon.ico`;

  test("with no candidates, offers only the origin's /favicon.ico", () => {
    const ranked = rankIconCandidates([], `${ORIGIN}/deep/page?q=1#x`);
    expect(urls(ranked)).toEqual([FAVICON]);
    expect(ranked[0]?.source).toBe("default");
  });

  test("the default favicon keeps the page origin's port", () => {
    expect(
      urls(rankIconCandidates([], "https://example.com:8443/page")),
    ).toEqual(["https://example.com:8443/favicon.ico"]);
  });

  test("puts SVG first, by type or by a .svg path, ahead of large rasters", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/huge.png`, "image/png", 1024),
        link(`${ORIGIN}/typed`, "image/svg+xml", null),
        link(`${ORIGIN}/by-path.svg?v=3`, null, null),
        link(`${ORIGIN}/small.ico`, "image/x-icon", 16),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/typed`,
      `${ORIGIN}/by-path.svg?v=3`,
      `${ORIGIN}/huge.png`,
      `${ORIGIN}/small.ico`,
      FAVICON,
    ]);
  });

  test("SVGs keep document order among themselves", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/first.svg`, "image/svg+xml", null),
        link(`${ORIGIN}/second.svg`, "image/svg+xml", 512),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/first.svg`,
      `${ORIGIN}/second.svg`,
      FAVICON,
    ]);
  });

  test("ranks non-ICO rasters of at least 32px largest first, ahead of ICOs and small icons", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/p32.png`, "image/png", 32),
        link(`${ORIGIN}/p192.png`, "image/png", 192),
        link(`${ORIGIN}/p16.png`, "image/png", 16),
        link(`${ORIGIN}/big.ico`, "image/x-icon", 48),
        link(`${ORIGIN}/w64.webp`, "image/webp", 64),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/p192.png`,
      `${ORIGIN}/w64.webp`,
      `${ORIGIN}/p32.png`,
      `${ORIGIN}/big.ico`,
      `${ORIGIN}/p16.png`,
      FAVICON,
    ]);
  });

  test("32px is the raster threshold: 32 ranks above a bigger ICO, 31 below it", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/ico40.ico`, "image/x-icon", 40),
        link(`${ORIGIN}/p31.png`, "image/png", 31),
        link(`${ORIGIN}/p32.png`, "image/png", 32),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/p32.png`,
      `${ORIGIN}/ico40.ico`,
      `${ORIGIN}/p31.png`,
      FAVICON,
    ]);
  });

  test("image/vnd.microsoft.icon is an ICO, not a tier-two raster", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/ms.ico`, "image/vnd.microsoft.icon", 256),
        link(`${ORIGIN}/p48.png`, "image/png", 48),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/p48.png`,
      `${ORIGIN}/ms.ico`,
      FAVICON,
    ]);
  });

  test("an apple-touch icon without a type counts as a large raster", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/favicon-32.png`, "image/png", 32),
        link(`${ORIGIN}/legacy.ico`, "image/x-icon", 64),
        link(`${ORIGIN}/apple-touch-icon.png`, null, 180),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/apple-touch-icon.png`,
      `${ORIGIN}/favicon-32.png`,
      `${ORIGIN}/legacy.ico`,
      FAVICON,
    ]);
  });

  test("the rest go largest declared size first, undeclared last", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/unsized.png`, "image/png", null),
        link(`${ORIGIN}/i16.ico`, "image/x-icon", 16),
        link(`${ORIGIN}/p16.png`, "image/png", 16),
        link(`${ORIGIN}/g24.gif`, "image/gif", 24),
        link(`${ORIGIN}/unsized.ico`, "image/x-icon", null),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/g24.gif`,
      `${ORIGIN}/i16.ico`,
      `${ORIGIN}/p16.png`,
      `${ORIGIN}/unsized.png`,
      `${ORIGIN}/unsized.ico`,
      FAVICON,
    ]);
  });

  test("ties keep document order", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/b.png`, "image/png", 64),
        link(`${ORIGIN}/a.png`, "image/png", 64),
        link(`${ORIGIN}/c.png`, "image/png", 64),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/b.png`,
      `${ORIGIN}/a.png`,
      `${ORIGIN}/c.png`,
      FAVICON,
    ]);
  });

  test("on a tie, links come before manifest entries", () => {
    const ranked = rankIconCandidates(
      [
        fromManifest(`${ORIGIN}/m192.png`, "image/png", 192),
        link(`${ORIGIN}/l192.png`, "image/png", 192),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/l192.png`,
      `${ORIGIN}/m192.png`,
      FAVICON,
    ]);
  });

  test("a larger manifest icon still beats a smaller link", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/l32.png`, "image/png", 32),
        fromManifest(`${ORIGIN}/m512.png`, "image/png", 512),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/m512.png`,
      `${ORIGIN}/l32.png`,
      FAVICON,
    ]);
  });

  test("a URL appears once, at its best position", () => {
    const ranked = rankIconCandidates(
      [
        link(`${ORIGIN}/dup.png`, "image/png", 16),
        link(`${ORIGIN}/mid.png`, "image/png", 64),
        fromManifest(`${ORIGIN}/dup.png`, "image/png", 192),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      `${ORIGIN}/dup.png`,
      `${ORIGIN}/mid.png`,
      FAVICON,
    ]);
  });

  test("a linked /favicon.ico is not appended again", () => {
    const ranked = rankIconCandidates(
      [
        link(FAVICON, "image/x-icon", 48),
        link(`${ORIGIN}/p16.png`, "image/png", 16),
      ],
      PAGE,
    );
    expect(urls(ranked)).toEqual([FAVICON, `${ORIGIN}/p16.png`]);
  });

  test("a favicon.ico on another origin does not replace the page origin's", () => {
    const ranked = rankIconCandidates(
      [link("https://cdn.example.net/favicon.ico", "image/x-icon", 16)],
      PAGE,
    );
    expect(urls(ranked)).toEqual([
      "https://cdn.example.net/favicon.ico",
      FAVICON,
    ]);
  });

  test("does not mutate its input", () => {
    const input = [
      link(`${ORIGIN}/p16.png`, "image/png", 16),
      link(`${ORIGIN}/a.svg`, "image/svg+xml", null),
    ];
    const copy = input.map((candidate) => ({ ...candidate }));
    rankIconCandidates(input, PAGE);
    expect(input).toEqual(copy);
  });

  test("ranks a realistic page's links and manifest together", () => {
    const html = `
      <link rel="icon" href="/favicon.ico" sizes="48x48">
      <link rel="icon" href="/favicon-16x16.png" type="image/png" sizes="16x16">
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">
      <link rel="manifest" href="/site.webmanifest">
    `;
    const page = "https://example.com/";
    const parsed = parseIconLinks(html, page);
    const manifestUrl = parsed.manifests[0] ?? "";
    const manifestIcons = parseManifestIcons(
      JSON.stringify({
        icons: [
          {
            src: "/android-chrome-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/android-chrome-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      }),
      manifestUrl,
    );
    const ranked = rankIconCandidates(
      [...parsed.candidates, ...manifestIcons],
      page,
    );
    expect(urls(ranked)).toEqual([
      "https://example.com/android-chrome-512x512.png",
      "https://example.com/android-chrome-192x192.png",
      "https://example.com/apple-touch-icon.png",
      "https://example.com/favicon.ico",
      "https://example.com/favicon-16x16.png",
    ]);
  });
});

describe("acceptIconContentType", () => {
  test("accepts each stored image kind as itself", () => {
    const kinds: SiteIconContentType[] = [
      "image/svg+xml",
      "image/png",
      "image/x-icon",
      "image/vnd.microsoft.icon",
      "image/webp",
      "image/gif",
      "image/jpeg",
    ];
    for (const kind of kinds) expect(acceptIconContentType(kind)).toBe(kind);
  });

  test("strips parameters", () => {
    expect(acceptIconContentType("image/svg+xml; charset=utf-8")).toBe(
      "image/svg+xml",
    );
    expect(acceptIconContentType("image/png;q=0.9")).toBe("image/png");
  });

  test("folds case", () => {
    expect(acceptIconContentType("IMAGE/PNG")).toBe("image/png");
    expect(acceptIconContentType("Image/Svg+XML;Charset=UTF-8")).toBe(
      "image/svg+xml",
    );
    expect(acceptIconContentType("image/X-ICON")).toBe("image/x-icon");
  });

  test("reads image/jpg as image/jpeg", () => {
    expect(acceptIconContentType("image/jpg")).toBe("image/jpeg");
    expect(acceptIconContentType("IMAGE/JPG; foo=bar")).toBe("image/jpeg");
  });

  test("refuses everything else", () => {
    for (const header of [
      "text/html",
      "text/html; charset=utf-8",
      "application/octet-stream",
      "image/avif",
      "image/bmp",
      "image/svg",
      "application/json",
      "text/plain",
      "",
    ]) {
      expect(acceptIconContentType(header)).toBeNull();
    }
  });

  test("refuses a missing header", () => {
    expect(acceptIconContentType(null)).toBeNull();
    expect(acceptIconContentType(undefined)).toBeNull();
  });
});
