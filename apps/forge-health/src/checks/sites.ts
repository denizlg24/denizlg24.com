import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FORGE_HEALTH_SITE_SEPARATOR,
  type ForgeHealthSite,
  forgeHealthSiteListSchema,
} from "@repo/schemas/cloud";

import type { CheckDefinition } from "../group";
import { type FetchLike, type Probe, runProbe } from "../probes";

export const SITE_TIMEOUT_MS = 8_000;
export const SITE_CONTAINER_BUDGET_MS = 1_000;
export const SITE_EDGE_BUDGET_MS = 2_000;
export const SITES_FILE = "sites.json";

/** Gated or throttled answers prove the app is serving, not that it is well. */
const SERVING_4XX = new Set([401, 403, 429]);

export function siteCheckName(
  hostname: string,
  target: "container" | "edge",
): string {
  return `${hostname}${FORGE_HEALTH_SITE_SEPARATOR}${target}`;
}

function joinPath(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

export interface SiteProbeOptions {
  /** Caddy answers 404 for a host it has no route for. */
  notFoundIsHard?: boolean;
}

/** `containerUrl` is the full probe URL; a bare origin (an older list) gets `healthPath`. */
function containerProbeUrl(site: ForgeHealthSite): string {
  return new URL(site.containerUrl).pathname === "/"
    ? joinPath(site.containerUrl, site.healthPath)
    : site.containerUrl;
}

export function siteProbe(
  url: string,
  hostHeader: string | null,
  fetchImplementation: FetchLike = fetch,
  options: SiteProbeOptions = {},
): Probe {
  return () =>
    runProbe(SITE_TIMEOUT_MS, async (signal) => {
      const response = await fetchImplementation(url, {
        signal,
        redirect: "manual",
        headers: hostHeader ? { host: hostHeader } : {},
      });
      await response.body?.cancel();
      if (response.status >= 500) {
        return { kind: "hard", message: `answered ${response.status}` };
      }
      if (options.notFoundIsHard && response.status === 404) {
        return { kind: "hard", message: "answered 404 (no route)" };
      }
      if (response.status >= 400 && !SERVING_4XX.has(response.status)) {
        return {
          kind: "degraded",
          message: `answered ${response.status}`,
        };
      }
      return { kind: "ok" };
    });
}

/** Two independent signals per site: the app answers, and the edge routes to it. */
export function siteChecks(
  sites: readonly ForgeHealthSite[],
  edgeUrl: string | null,
  fetchImplementation?: FetchLike,
): CheckDefinition[] {
  return sites.flatMap((site) => [
    {
      name: siteCheckName(site.name ?? site.hostname, "container"),
      budgetMs: SITE_CONTAINER_BUDGET_MS,
      probe: siteProbe(containerProbeUrl(site), null, fetchImplementation),
    },
    ...(edgeUrl
      ? [
          {
            name: siteCheckName(site.name ?? site.hostname, "edge"),
            budgetMs: SITE_EDGE_BUDGET_MS,
            probe: siteProbe(
              joinPath(edgeUrl, site.healthPath),
              site.hostname,
              fetchImplementation,
              { notFoundIsHard: true },
            ),
          },
        ]
      : []),
  ]);
}

export interface SiteFiles {
  read(path: string): Promise<string>;
  /** Atomic: a crash mid-write must not leave a truncated list behind. */
  write(path: string, contents: string): Promise<void>;
  ensureDirectory(path: string): Promise<void>;
}

export const nodeSiteFiles: SiteFiles = {
  read: (path) => readFile(path, "utf8"),
  async write(path, contents) {
    const temporary = `${path}.tmp`;
    await writeFile(temporary, contents, { mode: 0o600 });
    await rename(temporary, path);
  },
  ensureDirectory: async (path) => {
    await mkdir(path, { recursive: true });
  },
};

export interface SiteSourceOptions {
  /** Full URL of the control plane's sites route. */
  url: string;
  readToken: () => Promise<string>;
  stateDir: string;
  fetchImplementation?: FetchLike;
  files?: SiteFiles;
  timeoutMs?: number;
  onFallback?: (reason: string) => void;
}

/**
 * The control plane's list when it answers, otherwise the last good copy on
 * disk. The sentinel must keep probing through an API outage, so a failed
 * fetch is never an error here, and neither is "no list anywhere": that is an
 * empty list plus a fallback report.
 */
export function createSiteSource(options: SiteSourceOptions): {
  list(): Promise<ForgeHealthSite[]>;
} {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const files = options.files ?? nodeSiteFiles;
  const path = join(options.stateDir, SITES_FILE);
  let persisted: string | null = null;

  async function fetchList(): Promise<ForgeHealthSite[]> {
    const response = await fetchImplementation(options.url, {
      headers: { authorization: `Bearer ${await options.readToken()}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    if (!response.ok)
      throw new Error(`sites route answered ${response.status}`);
    return forgeHealthSiteListSchema.parse(await response.json()).sites;
  }

  async function readPersisted(): Promise<ForgeHealthSite[]> {
    return forgeHealthSiteListSchema.parse(JSON.parse(await files.read(path)))
      .sites;
  }

  return {
    async list() {
      let sites: ForgeHealthSite[];
      try {
        sites = await fetchList();
      } catch (error) {
        options.onFallback?.(
          error instanceof Error ? error.message : "site list unavailable",
        );
        try {
          return await readPersisted();
        } catch (persistedError) {
          options.onFallback?.(
            `no site list available: ${persistedError instanceof Error ? persistedError.message : "unreadable"}`,
          );
          return [];
        }
      }
      const serialized = JSON.stringify({ sites });
      if (serialized !== persisted) {
        try {
          await files.ensureDirectory(options.stateDir);
          await files.write(path, serialized);
          persisted = serialized;
        } catch (error) {
          options.onFallback?.(
            `could not persist the site list: ${error instanceof Error ? error.message : "write failed"}`,
          );
        }
      }
      return sites;
    },
  };
}
