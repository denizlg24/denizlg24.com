import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";

import {
  SITE_ICON_MAX_BYTES,
  type SiteIconContentType,
} from "@repo/schemas/platform";

import { isPrivateAddress } from "./private-address";
import {
  acceptIconContentType,
  type IconCandidate,
  parseIconLinks,
  parseManifestIcons,
  rankIconCandidates,
} from "./site-icons";

export const ICON_USER_AGENT = "deniz-cloud-icon/1";
export const ICON_FETCH_TIMEOUT_MS = 8_000;
export const ICON_MAX_REDIRECTS = 3;
const PAGE_MAX_BYTES = 512 * 1024;
const MANIFEST_MAX_BYTES = 128 * 1024;
const MAX_CANDIDATES_TRIED = 6;

export interface FetchedSiteIcon {
  contentType: SiteIconContentType;
  bytes: Uint8Array<ArrayBuffer>;
  sourceUrl: string;
}

export interface IconHttpResponse {
  status: number;
  location: string | null;
  contentType: string | null;
  body: Uint8Array<ArrayBuffer>;
  /** The body was cut at the byte limit. */
  truncated: boolean;
}

/** One GET with no redirect following; the default one refuses inward addresses. */
export type IconTransport = (
  url: URL,
  limits: { maxBytes: number; signal: AbortSignal },
) => Promise<IconHttpResponse>;

/**
 * Whether the URL is one the icon fetcher may request at all: https on the
 * default port, no embedded credentials, and a host that is neither a private
 * address literal nor `localhost`. Names that merely resolve inward are caught
 * at connect time, on the resolved address.
 */
export function isFetchableIconUrl(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) {
    return false;
  }
  if (isIP(host) !== 0) return !isPrivateAddress(host);
  return true;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** Resolves every address and refuses the whole name if any one is inward. */
function guardedLookup(
  hostname: string,
  options: { all?: boolean },
  callback: LookupCallback,
): void {
  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, []);
    if (
      addresses.length === 0 ||
      addresses.some((a) => isPrivateAddress(a.address))
    ) {
      const refused: NodeJS.ErrnoException = new Error(
        `${hostname} resolves to a private address`,
      );
      refused.code = "EPRIVATE";
      return callback(refused, []);
    }
    const [first] = addresses;
    return options.all || !first
      ? callback(null, addresses)
      : callback(null, first.address, first.family);
  });
}

export const guardedHttpsGet: IconTransport = (url, { maxBytes, signal }) =>
  new Promise((resolve, reject) => {
    if (!isFetchableIconUrl(url)) {
      reject(new Error(`refused to fetch ${url.origin}`));
      return;
    }
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        lookup: guardedLookup,
        signal,
        headers: {
          "user-agent": ICON_USER_AGENT,
          accept: "image/*,text/html,application/json;q=0.8,*/*;q=0.5",
          "accept-encoding": "identity",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const header = (name: string): string | null => {
          const value = response.headers[name];
          return typeof value === "string" ? value : null;
        };
        const location = header("location");
        const contentType = header("content-type");
        if (status >= 300 && status < 400) {
          response.destroy();
          resolve({
            status,
            location,
            contentType,
            body: new Uint8Array(0),
            truncated: false,
          });
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        let settled = false;
        const finish = (truncated: boolean) => {
          if (settled) return;
          settled = true;
          resolve({
            status,
            location,
            contentType,
            body: new Uint8Array(Buffer.concat(chunks)),
            truncated,
          });
        };
        response.on("data", (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxBytes) {
            chunks.push(
              chunk.subarray(0, chunk.byteLength - (received - maxBytes)),
            );
            response.destroy();
            finish(true);
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => finish(false));
        response.on("error", (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        });
      },
    );
    req.on("error", reject);
    req.end();
  });

/** Settles on abort even when the transport ignores its signal. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function getFollowing(
  transport: IconTransport,
  start: URL,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ response: IconHttpResponse; finalUrl: URL } | null> {
  let url = start;
  for (let hop = 0; hop <= ICON_MAX_REDIRECTS; hop++) {
    const response = await abortable(
      transport(url, { maxBytes, signal }),
      signal,
    );
    if (response.status >= 300 && response.status < 400) {
      if (!response.location) return null;
      let next: URL;
      try {
        next = new URL(response.location, url);
      } catch {
        return null;
      }
      if (!isFetchableIconUrl(next)) return null;
      url = next;
      continue;
    }
    // The limit is enforced here too, so a transport that ignores it cannot
    // hand back an oversized body as if it were whole.
    const oversized = response.body.byteLength > maxBytes;
    return {
      response: oversized ? { ...response, truncated: true } : response,
      finalUrl: url,
    };
  }
  return null;
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

async function attempt<T>(work: () => Promise<T | null>): Promise<T | null> {
  try {
    return await work();
  } catch {
    return null;
  }
}

async function gatherCandidates(
  transport: IconTransport,
  start: URL,
  signal: AbortSignal,
): Promise<{ candidates: IconCandidate[]; pageUrl: string }> {
  const page = await attempt(() =>
    getFollowing(transport, start, PAGE_MAX_BYTES, signal),
  );
  const unreadable = { candidates: [], pageUrl: start.toString() };
  if (!page) return unreadable;
  if (page.response.status !== 200) return unreadable;
  const pageUrl = page.finalUrl.toString();
  const { candidates, manifests } = parseIconLinks(
    decode(page.response.body),
    pageUrl,
  );
  const manifest = manifests[0];
  if (!manifest) return { candidates, pageUrl };
  const fetched = await attempt(async () => {
    const result = await getFollowing(
      transport,
      new URL(manifest),
      MANIFEST_MAX_BYTES,
      signal,
    );
    return result &&
      result.response.status === 200 &&
      !result.response.truncated
      ? { url: result.finalUrl.toString(), body: decode(result.response.body) }
      : null;
  });
  return {
    candidates: fetched
      ? [...candidates, ...parseManifestIcons(fetched.body, fetched.url)]
      : candidates,
    pageUrl,
  };
}

/**
 * The best icon `https://<hostname>/` offers, or null. Reads the page's
 * `<link rel>` icons and its manifest, tries them in `rankIconCandidates`
 * order and keeps the first that answers 200 with an image content type, a
 * body and at most 256 KB. Every hop, redirects included, goes through
 * `transport`; the whole attempt shares one 8 s budget and never throws.
 */
export async function fetchSiteIcon(
  hostname: string,
  options: { transport?: IconTransport; timeoutMs?: number } = {},
): Promise<FetchedSiteIcon | null> {
  const transport = options.transport ?? guardedHttpsGet;
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? ICON_FETCH_TIMEOUT_MS,
  );
  let start: URL;
  try {
    start = new URL(`https://${hostname}/`);
  } catch {
    return null;
  }
  if (!isFetchableIconUrl(start)) return null;

  const { candidates, pageUrl } = await gatherCandidates(
    transport,
    start,
    signal,
  );
  const everyCandidate = rankIconCandidates(candidates, pageUrl);
  const favicon = everyCandidate.find(
    (candidate) => candidate.source === "default",
  );
  const ranked = everyCandidate.slice(0, MAX_CANDIDATES_TRIED);
  if (favicon && !ranked.includes(favicon)) {
    ranked[ranked.length - 1] = favicon;
  }
  for (const candidate of ranked) {
    if (signal.aborted) return null;
    const icon = await attempt(async () => {
      const result = await getFollowing(
        transport,
        new URL(candidate.url),
        SITE_ICON_MAX_BYTES,
        signal,
      );
      if (!result) return null;
      const { response, finalUrl } = result;
      const contentType = acceptIconContentType(response.contentType);
      if (
        response.status !== 200 ||
        response.truncated ||
        response.body.byteLength === 0 ||
        !contentType
      ) {
        return null;
      }
      return {
        contentType,
        bytes: response.body,
        sourceUrl: finalUrl.toString(),
      };
    });
    if (icon) return icon;
  }
  return null;
}
