import {
  SITE_ICON_CONTENT_TYPES,
  type SiteIconContentType,
} from "@repo/schemas/platform";

export type IconSource = "link" | "manifest" | "default";

export interface IconCandidate {
  /** Absolute and already resolved against the page it was found on. */
  url: string;
  source: IconSource;
  /** The declared `type` / manifest `type`, lower-cased; null when absent. */
  type: string | null;
  /** Largest declared edge in pixels; null when undeclared or `any`. */
  size: number | null;
}

export interface ParsedIconLinks {
  candidates: IconCandidate[];
  /** Absolute URLs of `<link rel="manifest">`, in document order. */
  manifests: string[];
}

const ICON_RELS = new Set([
  "icon",
  "shortcut",
  "apple-touch-icon",
  "apple-touch-icon-precomposed",
]);

const MIN_RASTER_EDGE = 32;
const MAX_HTML_SCAN = 512 * 1024;

export const FAVICON_PATH = "/favicon.ico";

const ATTRIBUTE =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const body = tag.replace(/^<\s*[a-z]+/i, "").replace(/\/?>$/, "");
  for (const match of body.matchAll(ATTRIBUTE)) {
    const name = match[1]?.toLowerCase();
    if (name && !attributes.has(name)) {
      attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
    }
  }
  return attributes;
}

function resolveUrl(href: string, base: string): string | null {
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** The largest `WxH` edge in a `sizes` attribute; `any` and absence are null. */
function parseSizes(sizes: string | undefined): number | null {
  if (!sizes) return null;
  let size: number | null = null;
  for (const token of sizes.toLowerCase().split(/\s+/)) {
    const match = /^(\d+)x(\d+)$/.exec(token);
    if (match) {
      const edge = Math.max(Number(match[1]), Number(match[2]));
      if (size === null || edge > size) size = edge;
    }
  }
  return size;
}

function normalizeType(type: string | undefined): string | null {
  const value = type?.split(";")[0]?.trim().toLowerCase();
  return value ? value : null;
}

function looksLikeSvg(url: string, type: string | null): boolean {
  if (type === "image/svg+xml") return true;
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".svg");
  } catch {
    return false;
  }
}

function candidateOf(
  url: string,
  source: IconSource,
  type: string | null,
  sizes: string | undefined,
): IconCandidate {
  return { url, source, type, size: parseSizes(sizes) };
}

/**
 * Icons a page links and the manifests it names. `<link rel>` is a space
 * separated token list, so `shortcut icon` and `apple-touch-icon` both
 * count; a `<base href>` moves where relative hrefs resolve from. Hrefs that
 * are not http(s) (data:, javascript:) are dropped.
 */
export function parseIconLinks(html: string, pageUrl: string): ParsedIconLinks {
  const scanned = html.slice(0, MAX_HTML_SCAN).replace(/<!--[\s\S]*?-->/g, "");
  const tags = scanned.match(/<(?:link|base)\b[^>]*>/gi) ?? [];

  let base = pageUrl;
  for (const tag of tags) {
    if (!/^<base\b/i.test(tag)) continue;
    const href = attributesOf(tag).get("href");
    const resolved = href ? resolveUrl(href, pageUrl) : null;
    if (resolved) {
      base = resolved;
      break;
    }
  }

  const candidates: IconCandidate[] = [];
  const manifests: string[] = [];
  for (const tag of tags) {
    if (!/^<link\b/i.test(tag)) continue;
    const attributes = attributesOf(tag);
    const href = attributes.get("href");
    if (!href) continue;
    const rels = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
    const url = resolveUrl(href, base);
    if (!url) continue;
    if (rels.includes("manifest")) {
      manifests.push(url);
    } else if (rels.some((rel) => ICON_RELS.has(rel))) {
      candidates.push(
        candidateOf(
          url,
          "link",
          normalizeType(attributes.get("type")),
          attributes.get("sizes"),
        ),
      );
    }
  }
  return { candidates, manifests };
}

/**
 * `icons[]` of a web app manifest, resolved against the manifest's own URL.
 * Invalid JSON yields none; entries whose `purpose` lacks `any` are skipped.
 */
export function parseManifestIcons(
  manifestJson: string,
  manifestUrl: string,
): IconCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestJson);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || !("icons" in parsed)) {
    return [];
  }
  const { icons } = parsed;
  if (!Array.isArray(icons)) return [];
  const candidates: IconCandidate[] = [];
  for (const entry of icons) {
    if (typeof entry !== "object" || entry === null || !("src" in entry)) {
      continue;
    }
    if (typeof entry.src !== "string") continue;
    const url = resolveUrl(entry.src, manifestUrl);
    if (!url) continue;
    const type =
      "type" in entry && typeof entry.type === "string"
        ? entry.type
        : undefined;
    const sizes =
      "sizes" in entry && typeof entry.sizes === "string"
        ? entry.sizes
        : undefined;
    const purpose =
      "purpose" in entry && typeof entry.purpose === "string"
        ? entry.purpose.toLowerCase().split(/\s+/)
        : [];
    // A maskable-only icon carries the padding of its safe zone and looks small and off-centre drawn plain.
    if (purpose.length > 0 && !purpose.includes("any")) continue;
    candidates.push(candidateOf(url, "manifest", normalizeType(type), sizes));
  }
  return candidates;
}

function isIco(candidate: IconCandidate): boolean {
  return (
    candidate.type === "image/x-icon" ||
    candidate.type === "image/vnd.microsoft.icon" ||
    new URL(candidate.url).pathname.toLowerCase().endsWith(".ico")
  );
}

function tier(candidate: IconCandidate): number {
  if (looksLikeSvg(candidate.url, candidate.type)) return 0;
  if (
    !isIco(candidate) &&
    candidate.size !== null &&
    candidate.size >= MIN_RASTER_EDGE
  ) {
    return 1;
  }
  return 2;
}

/**
 * Best first: SVG, then raster icons of at least 32px largest first, then any
 * other linked icon (largest declared first, undeclared last), and finally
 * `/favicon.ico` of the page's origin. Ties keep document order, links before
 * manifest entries. A URL appears once, at its best position.
 */
export function rankIconCandidates(
  candidates: readonly IconCandidate[],
  pageUrl: string,
): IconCandidate[] {
  const withDefault: IconCandidate[] = [
    ...candidates,
    {
      url: new URL(FAVICON_PATH, pageUrl).toString(),
      source: "default",
      type: null,
      size: null,
    },
  ];
  const sourceOrder: Record<IconSource, number> = {
    link: 0,
    manifest: 1,
    default: 2,
  };
  const ordered = withDefault
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => {
      const tiers = tier(a.candidate) - tier(b.candidate);
      if (tiers !== 0) return tiers;
      if (tier(a.candidate) !== 0) {
        const sizes = (b.candidate.size ?? -1) - (a.candidate.size ?? -1);
        if (sizes !== 0) return sizes;
      }
      const sources =
        sourceOrder[a.candidate.source] - sourceOrder[b.candidate.source];
      return sources !== 0 ? sources : a.index - b.index;
    });
  const seen = new Set<string>();
  const ranked: IconCandidate[] = [];
  for (const { candidate } of ordered) {
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    ranked.push(candidate);
  }
  return ranked;
}

/**
 * The stored content type for a response's `Content-Type`, or null when it is
 * not an image kind worth keeping. Parameters are ignored and case is folded;
 * `image/jpg` is read as `image/jpeg`.
 */
export function acceptIconContentType(
  header: string | null | undefined,
): SiteIconContentType | null {
  const value = header?.split(";")[0]?.trim().toLowerCase();
  if (!value) return null;
  const normalized = value === "image/jpg" ? "image/jpeg" : value;
  return SITE_ICON_CONTENT_TYPES.find((type) => type === normalized) ?? null;
}
