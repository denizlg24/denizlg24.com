import type {
  LiveSource,
  SportsMatch,
  SportsStream,
} from "@repo/schemas/stream/sports";

const HLS = "application/vnd.apple.mpegurl";
const MIME_TYPES: Record<string, string> = {
  m3u8: HLS,
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
};

/** Live streams are HLS unless the link says otherwise. */
function mimeType(url: URL): string {
  const extension = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  return MIME_TYPES[extension ?? ""] ?? HLS;
}

function languageLabel(language: string): string {
  const value = language.trim();
  if (!/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(value)) return value;
  try {
    return new Intl.DisplayNames("en", { type: "language" }).of(value) ?? value;
  } catch {
    return value;
  }
}

function toSource(stream: SportsStream): LiveSource | null {
  if (!stream.real_url || !URL.canParse(stream.real_url)) return null;
  const url = new URL(stream.real_url);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const name = stream.name?.trim() || `Stream ${stream.no}`;
  return {
    id: `${stream.provider}:${stream.id}:${stream.no}`,
    url: url.href,
    mimeType: mimeType(url),
    label: [name, languageLabel(stream.language), stream.hd ? "HD" : null]
      .filter(Boolean)
      .join(" · "),
  };
}

/**
 * The streams that have a link to play, HD first, each offered once. Feeds of
 * one channel are numbered from 1 each, so a repeated id with another link is
 * another stream.
 */
export function liveSources(streams: readonly SportsStream[]): LiveSource[] {
  const offered = new Map<string, LiveSource>();
  const sorted = streams.toSorted(
    (a, b) => Number(b.hd) - Number(a.hd) || a.no - b.no,
  );
  for (const stream of sorted) {
    const source = toSource(stream);
    if (!source) continue;
    let id = source.id;
    for (let copy = 2; offered.has(id); copy++) {
      if (offered.get(id)?.url === source.url) break;
      id = `${source.id}:${copy}`;
    }
    if (!offered.has(id)) offered.set(id, { ...source, id });
  }
  return [...offered.values()];
}

export function playableStreams(match: SportsMatch | null): LiveSource[] {
  return !match || match.finished ? [] : liveSources(match.streams);
}
