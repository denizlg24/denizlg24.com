import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  type DeploymentKind,
  FORGE_PREVIEW_SHARE_QUERY,
} from "@repo/schemas/cloud";
import type { DeploymentRoute, RouteHandover, RouteManager } from "./run";

export const DEFAULT_ADMIN_URL = "http://127.0.0.1:2019";
export const DEFAULT_ADMIN_LISTEN = "127.0.0.1:2019";

/**
 * The `host:port` Caddy should bind its admin endpoint to, derived from the URL
 * the agent talks to so the config it publishes cannot disagree with it.
 */
export function adminListenFromUrl(adminUrl: string): string {
  try {
    const parsed = new URL(adminUrl);
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return `${parsed.hostname}:${port}`;
  } catch {
    return DEFAULT_ADMIN_LISTEN;
  }
}
export const DEFAULT_LISTEN = "127.0.0.1:8080";
export const SERVER_NAME = "forge";

export interface CaddyRouteEntry {
  deploymentId: string;
  projectSlug: string;
  /** Missing only in route state written before preview auth existed. */
  kind?: DeploymentKind;
  hostnames: string[];
  /**
   * The deployment's own generated name, which never follows the slot to a
   * successor. Missing on state written by older agents, where it is the first
   * of `hostnames`.
   */
  ownHostname?: string;
  upstream: string;
  /**
   * Names that answer with a 308 to `canonical` instead of serving. Optional
   * so an entry restored from a state file written before redirects existed
   * keeps serving every name rather than losing them.
   */
  redirectHostnames?: string[];
  canonical?: string | null;
  /** Explicit per-domain redirects. Missing on state written by older agents. */
  redirects?: { hostname: string; to: string }[];
  /**
   * The container was stopped after its names moved on, so nothing may be moved
   * back onto it. Persisted for an agent restart before the control plane has
   * recorded the successor; older agents ignore it.
   */
  retired?: true;
}

interface CaddyConfigRoute {
  match?: { host: string[] }[];
  handle: Record<string, unknown>[];
}

interface CaddyErrorRoutes {
  routes: CaddyConfigRoute[];
}

interface CaddyLogSink {
  writer: {
    output: "file";
    filename: string;
    roll_size_mb: number;
    roll_keep: number;
  };
  encoder:
    | { format: "json" }
    | {
        format: "filter";
        fields: Record<
          string,
          {
            filter: "query";
            actions: {
              parameter: string;
              type: "replace";
              value: string;
            }[];
          }
        >;
      };
  include: string[];
  level: "INFO";
}

export interface CaddyConfig {
  /**
   * Emitted on purpose, and it is not cosmetic. A `/load` whose body omits
   * `admin` does not leave the running admin endpoint alone — Caddy *relocates*
   * it to the default `localhost:2019`. On this host the bootstrap file happens
   * to name that same address, so the move has always been invisible; point
   * `CADDY_ADMIN_URL` anywhere else and the first publish silently moves Caddy's
   * admin endpoint out from under the agent, which then cannot reach Caddy again
   * until the process restarts. Declaring it keeps the two in agreement.
   */
  admin: { listen: string };
  /**
   * Also erased by every `/load`, which is why the bootstrap file's `logging`
   * block never survived the first publish either. The `default` logger carries
   * an `exclude` for every access logger so request lines go to their file and
   * not to the journal as well.
   */
  logging: {
    logs: Record<string, CaddyLogSink | { level: "ERROR"; exclude: string[] }>;
  };
  apps: {
    http: {
      servers: Record<
        string,
        {
          listen: string[];
          routes: CaddyConfigRoute[];
          automatic_https: { disable: true };
          logs?: { logger_names: Record<string, string[]> };
          errors: CaddyErrorRoutes;
        }
      >;
    };
  };
}

export interface CaddyLogger {
  info: (message: string, fields?: Record<string, unknown>) => void;
  error: (message: string, fields?: Record<string, unknown>) => void;
}

export interface CaddyRouterOptions {
  statePath: string;
  adminUrl?: string;
  listen?: string;
  accessLogRoot?: string;
  timeoutMs?: number;
  fetchImplementation?: typeof fetch;
  logger?: CaddyLogger;
  previewAuthUrl?: string;
  resolveDeploymentKinds?: (
    deploymentIds: string[],
  ) => Promise<Map<string, DeploymentKind>>;
}

export class CaddyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaddyError";
  }
}

const NOOP_LOGGER: CaddyLogger = { info: () => {}, error: () => {} };
const DEFAULT_TIMEOUT_MS = 15_000;

/** The header both the app and the access log identify a request by. */
export const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * Stamps a request id onto the request itself, before it is proxied.
 *
 * A `headers` handler mutates `r.Header` in place, and Caddy's access logger
 * serialises that same object *after* the handler chain returns — so the id it
 * writes is the one the app received, and the two can be joined. Setting the id
 * inside `reverse_proxy`'s own `headers.request` instead would not work: that
 * mutates the upstream request copy, which the logger never sees, leaving the
 * app with an id the log has no record of.
 *
 * Overwritten unconditionally rather than preserved when a client sends one.
 * Caddy is the edge for these apps, the value ends up in a log the dashboard
 * joins on, and a client that can choose its own id can make its requests
 * indistinguishable from someone else's. `HeaderOps` has no conditional set on
 * the request side in any case — only responses carry `require`.
 */
function requestIdHandler(): Record<string, unknown> {
  return {
    handler: "headers",
    request: { set: { [REQUEST_ID_HEADER]: ["{http.request.uuid}"] } },
  };
}

/**
 * cloudflared speaks plain HTTP to Caddy. Without this the app sees `http` and
 * generates `http://` absolute URLs, and anything doing an HTTPS redirect
 * redirects to itself forever.
 */
function proxyHandler(upstream: string): Record<string, unknown> {
  return {
    handler: "reverse_proxy",
    upstreams: [{ dial: upstream }],
    headers: {
      request: {
        set: { "X-Forwarded-Proto": ["https"] },
        // Cross-subdomain Cloud auth is what lets the forward-auth check reuse
        // a Forge session, but the deployment itself must never receive that
        // credential. Remove only platform cookies and preserve the app's own
        // cookies so a preview still behaves like the site it is previewing.
        replace: {
          Cookie: [
            {
              search_regexp:
                "^((__Secure-)?deniz-cloud\\.[^=;]+)=[^;]*|;[ \\t]*((__Secure-)?deniz-cloud\\.[^=;]+)=[^;]*",
              replace: "",
            },
            {
              search_regexp:
                "^(__Host-forge-preview-(share|auth-seen))=[^;]*|;[ \\t]*(__Host-forge-preview-(share|auth-seen))=[^;]*",
              replace: "",
            },
            {
              search_regexp: "^[; \\t]+",
              replace: "",
            },
          ],
        },
      },
    },
    // A response from the application is not a Caddy handler error, even when
    // it is a 5xx — dial failures and containers which disappear mid-request
    // use the server error route below instead.
    //
    // Matching the status class alone replaced the *body* of every 5xx the app
    // deliberately produced, so an API route answering
    // `{ error: "The project agent is unavailable" }` with a 503 reached its
    // caller as the branded HTML page. The client then had an HTML document
    // where it expected JSON, which is how a `<!doctype html>` ended up
    // rendered into a toast.
    //
    // The discriminator is what the app sent, not what it returned: a branded
    // page is worth substituting for a framework error page, never for a
    // structured error a client is going to parse.
    handle_response: [
      {
        match: {
          status_code: [5],
          headers: { "Content-Type": ["text/html*", "text/plain*"] },
        },
        routes: [{ handle: [unavailablePageHandler()] }],
      },
      // A 5xx with no Content-Type at all is a body-less failure, and the page
      // is strictly better than a blank response.
      {
        match: { status_code: [5], headers: { "Content-Type": [""] } },
        routes: [{ handle: [unavailablePageHandler()] }],
      },
    ],
  };
}

function previewAuthHandler(authUrl: string): Record<string, unknown> {
  const url = new URL(authUrl);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const transport = {
    protocol: "http",
    dial_timeout: "3s",
    response_header_timeout: "5s",
    ...(url.protocol === "https:" ? { tls: {} } : {}),
  };
  return {
    handler: "reverse_proxy",
    upstreams: [{ dial: `${url.hostname}:${port}` }],
    transport,
    rewrite: { method: "GET", uri: `${url.pathname}${url.search}` },
    headers: {
      request: {
        set: {
          "X-Forwarded-Host": ["{http.request.host}"],
          "X-Forwarded-Method": ["{http.request.method}"],
          "X-Forwarded-Uri": ["{http.request.uri}"],
        },
      },
    },
    // A successful auth check runs a no-op route and then continues to the
    // deployment proxy. Redirects and errors are copied back to the browser.
    handle_response: [
      {
        match: { status_code: [2] },
        routes: [{ handle: [{ handler: "vars" }] }],
      },
    ],
  };
}

type ErrorPageKind = "not-found" | "unavailable";

const ERROR_PAGE_COPY: Record<
  ErrorPageKind,
  { status: number; eyebrow: string; title: string; message: string }
> = {
  "not-found": {
    status: 404,
    eyebrow: "Deployment not found",
    title: "There’s nothing here yet.",
    message:
      "This domain is not connected to an active deployment. Check the address or contact the site owner.",
  },
  unavailable: {
    status: 503,
    eyebrow: "Temporarily unavailable",
    title: "This deployment needs a moment.",
    message:
      "The service may be restarting or recovering from an error. Please try again shortly.",
  },
};

function errorPage(kind: ErrorPageKind): string {
  const copy = ERROR_PAGE_COPY[kind];
  const retry =
    kind === "unavailable" ? '<a class="action" href="">Try again</a>' : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>${copy.eyebrow}</title>
  <style>
    :root {
      color-scheme: light dark;
      --background: #f9f8f6;
      --surface: #f1f3e0;
      --muted: #d2dcb6;
      --foreground: #647560;
      --muted-foreground: #4f5a4a;
      --primary: #303630;
      --primary-foreground: #f9f8f6;
      --border: #d2dcb6;
      --ring: #303630;
      --critical: #d03b3b;
      font-family: Geist, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; }
    html, body { min-height: 100%; }
    body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; background: var(--background); color: var(--foreground); -webkit-font-smoothing: antialiased; }
    .site-header { display: flex; height: 48px; flex: none; align-items: center; gap: 24px; padding: 0 24px; border-bottom: 1px solid var(--border); }
    .brand { font-size: 14px; font-weight: 600; letter-spacing: -.025em; }
    .brand span { color: var(--muted-foreground); }
    .edge { margin-left: auto; color: var(--muted-foreground); font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; }
    main { display: flex; width: 100%; flex: 1; align-items: center; justify-content: center; padding: 48px 16px; }
    .state { width: min(100%, 320px); }
    .status { display: flex; align-items: center; gap: 8px; margin: 0 0 18px; color: var(--muted-foreground); font-size: 12px; }
    .dot { width: 6px; height: 6px; flex: none; border-radius: 999px; background: var(--critical); }
    h1 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; letter-spacing: -.015em; }
    .message { margin: 6px 0 0; color: var(--muted-foreground); font-size: 12px; line-height: 1.6; }
    .meta { margin: 14px 0 0; color: var(--muted-foreground); font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; }
    .action { display: inline-flex; height: 32px; align-items: center; justify-content: center; margin-top: 22px; padding: 0 12px; border-radius: 8px; background: var(--primary); color: var(--primary-foreground); font-size: 14px; font-weight: 500; text-decoration: none; transition: opacity 120ms ease; }
    .action:hover { opacity: .9; }
    .action:focus-visible { outline: 3px solid color-mix(in srgb, var(--ring) 50%, transparent); outline-offset: 2px; }
    .site-footer { display: flex; min-height: 44px; flex: none; align-items: center; padding: 0 24px; color: var(--muted-foreground); font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 10px; }
    @media (prefers-color-scheme: dark) {
      :root {
        --background: #303630;
        --surface: #3d463c;
        --muted: #536150;
        --foreground: #f9f8f6;
        --muted-foreground: #d2dcb6;
        --primary: #a1bc98;
        --primary-foreground: #303630;
        --border: #536150;
        --ring: #a1bc98;
        --critical: #e05a5a;
      }
    }
    @media (max-width: 520px) { .site-header, .site-footer { padding-left: 16px; padding-right: 16px; } }
  </style>
</head>
<body>
  <header class="site-header">
    <div class="brand">deniz<span>forge</span></div>
    <span class="edge">edge / ${copy.status}</span>
  </header>
  <main>
    <section class="state" aria-labelledby="error-title">
      <p class="status"><span class="dot" aria-hidden="true"></span>${copy.eyebrow}</p>
      <h1 id="error-title">${copy.title}</h1>
      <p class="message">${copy.message}</p>
      <p class="meta">HTTP ${copy.status}</p>
      ${retry}
    </section>
  </main>
  <footer class="site-footer">served by denizforge</footer>
</body>
</html>`;
}

function errorPageHandler(kind: ErrorPageKind): Record<string, unknown> {
  const unavailable = kind === "unavailable";
  return {
    handler: "static_response",
    status_code: ERROR_PAGE_COPY[kind].status,
    headers: {
      "Cache-Control": ["no-store"],
      "Content-Security-Policy": [
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ],
      "Content-Type": ["text/html; charset=utf-8"],
      "Referrer-Policy": ["no-referrer"],
      ...(unavailable ? { "Retry-After": ["10"] } : {}),
      "X-Content-Type-Options": ["nosniff"],
      "X-Robots-Tag": ["noindex, nofollow"],
    },
    body: errorPage(kind),
  };
}

function unavailablePageHandler(): Record<string, unknown> {
  return errorPageHandler("unavailable");
}

/**
 * 308 rather than 301: it is the only redirect status that forbids rewriting
 * the method, so a POST to an alias reaches the canonical name as a POST. A 301
 * turns it into a GET and the request is silently lost.
 *
 * The path and query are carried across whole — a redirect that drops them
 * sends every deep link to the front page, which reads as the alias being
 * broken rather than aliased.
 */
function redirectHandler(canonical: string): Record<string, unknown> {
  return {
    handler: "static_response",
    status_code: 308,
    headers: { Location: [`https://${canonical}{http.request.uri}`] },
  };
}

export const DEFAULT_ACCESS_LOG_ROOT = "/srv/forge/access";
const ACCESS_LOG_ROLL_SIZE_MB = 16;
const ACCESS_LOG_ROLL_KEEP = 2;

/**
 * Caddy logger ids may not contain a `.` — the name is a node in a dotted
 * namespace, so `dpl.abc` would nest under a `dpl` logger that does not exist.
 * A deployment id is a UUID, which is safe, but this keeps that a property of
 * the code rather than of the id format.
 */
export function accessLoggerName(deploymentId: string): string {
  return `access-${deploymentId.replaceAll(".", "-")}`;
}

export function accessLogPath(root: string, deploymentId: string): string {
  return `${root}/${deploymentId}.log`;
}

/** State written before `redirects` existed holds one canonical group instead. */
function redirectsOf(
  entry: CaddyRouteEntry,
): { hostname: string; to: string }[] {
  if (entry.redirects) return entry.redirects;
  const canonical = entry.canonical;
  return canonical
    ? (entry.redirectHostnames ?? []).map((hostname) => ({
        hostname,
        to: canonical,
      }))
    : [];
}

/** Also fills the single-destination fields an older agent reads back. */
function withRedirects(
  entry: CaddyRouteEntry,
  redirects: { hostname: string; to: string }[],
): CaddyRouteEntry {
  const destinations = new Set(redirects.map((redirect) => redirect.to));
  const canonical = destinations.size === 1 ? [...destinations][0] : null;
  return {
    ...entry,
    redirects,
    redirectHostnames: canonical
      ? redirects.map((redirect) => redirect.hostname)
      : [],
    canonical,
  };
}

/** What an entry serves and redirects apart from its own generated name. */
function slotNamesOf(entry: CaddyRouteEntry): {
  own: string | undefined;
  hostnames: string[];
  redirects: { hostname: string; to: string }[];
} {
  const own = entry.ownHostname ?? entry.hostnames[0];
  return {
    own,
    hostnames: entry.hostnames.filter((hostname) => hostname !== own),
    redirects: redirectsOf(entry).filter(
      (redirect) => redirect.hostname !== own,
    ),
  };
}

function sameRouting(left: CaddyRouteEntry, right: CaddyRouteEntry): boolean {
  const key = (entry: CaddyRouteEntry) =>
    JSON.stringify([
      [...entry.hostnames].sort(),
      redirectsOf(entry)
        .map((redirect) => `${redirect.hostname} ${redirect.to}`)
        .sort(),
    ]);
  return key(left) === key(right);
}

interface OpenHandover {
  /** Both as they were before the handover. */
  successor: CaddyRouteEntry;
  predecessors: CaddyRouteEntry[];
  /**
   * What the control plane last asked for on a held predecessor. It still
   * takes that one for live, so a domain removed meanwhile shows up only here.
   */
  intents: Map<
    string,
    { hostnames: string[]; redirects: { hostname: string; to: string }[] }
  >;
  withdrawn: boolean;
}

export interface BuildCaddyConfigOptions {
  listen?: string;
  adminListen?: string;
  accessLogRoot?: string;
  previewAuthUrl?: string;
}

export function buildCaddyConfig(
  entries: readonly CaddyRouteEntry[],
  options: BuildCaddyConfigOptions | string = {},
): CaddyConfig {
  // Kept callable with a bare listen string so the state-restore path and the
  // existing tests do not have to know about the rest of this.
  const resolved: BuildCaddyConfigOptions =
    typeof options === "string" ? { listen: options } : options;
  const listen = resolved.listen ?? DEFAULT_LISTEN;
  const adminListen = resolved.adminListen ?? DEFAULT_ADMIN_LISTEN;
  const accessLogRoot = resolved.accessLogRoot ?? DEFAULT_ACCESS_LOG_ROOT;
  const previewAuthUrl =
    resolved.previewAuthUrl ?? "http://127.0.0.1:3001/api/forge-preview-auth";
  // Sorted so an unchanged set of deployments always serialises identically —
  // otherwise every republish looks like a change and Caddy reloads for nothing.
  const sorted = [...entries].sort((a, b) =>
    (a.hostnames[0] ?? "").localeCompare(b.hostnames[0] ?? ""),
  );
  const routes: CaddyConfigRoute[] = sorted.flatMap((entry) => {
    const serve: CaddyConfigRoute = {
      match: [{ host: [...entry.hostnames].sort() }],
      // The id handler runs immediately before the app proxy so the header
      // exists both upstream and in the access log. Preview auth stays ahead
      // of it; a redirect that never reaches a container has no output to
      // correlate. Redirect-only routes below omit the id for the same reason.
      handle: [
        // Unknown is legacy persisted state. Fail closed through the auth
        // gateway; it looks up the authoritative kind and immediately lets
        // production through while this state is upgraded.
        ...(entry.kind !== "production"
          ? [previewAuthHandler(previewAuthUrl)]
          : []),
        requestIdHandler(),
        proxyHandler(entry.upstream),
      ],
    };
    const byDestination = new Map<string, string[]>();
    for (const redirect of redirectsOf(entry)) {
      if (entry.hostnames.includes(redirect.hostname)) continue;
      const aliases = byDestination.get(redirect.to) ?? [];
      aliases.push(redirect.hostname);
      byDestination.set(redirect.to, aliases);
    }
    return [
      // An entry can be left with redirects only; an empty host list would
      // not be a route for nothing.
      ...(entry.hostnames.length > 0 ? [serve] : []),
      ...[...byDestination.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([destination, aliases]) => ({
          match: [{ host: [...aliases].sort() }],
          handle: [redirectHandler(destination)],
        })),
    ];
  });

  routes.push({
    handle: [errorPageHandler("not-found")],
  });

  // One logger per deployment, so a request log is already separated by the time
  // anything reads it — the alternative is one shared file that every consumer
  // has to filter by host, and hosts move between deployments on promote.
  const loggerNames: Record<string, string[]> = {};
  const sinks: Record<string, CaddyLogSink> = {};
  for (const entry of sorted) {
    if (entry.hostnames.length === 0) continue;
    const logger = accessLoggerName(entry.deploymentId);
    sinks[logger] = {
      writer: {
        output: "file",
        filename: accessLogPath(accessLogRoot, entry.deploymentId),
        roll_size_mb: ACCESS_LOG_ROLL_SIZE_MB,
        roll_keep: ACCESS_LOG_ROLL_KEEP,
      },
      encoder: {
        format: "filter",
        fields: {
          "request>uri": {
            filter: "query",
            actions: [
              {
                parameter: FORGE_PREVIEW_SHARE_QUERY,
                type: "replace",
                value: "REDACTED",
              },
            ],
          },
        },
      },
      include: [`http.log.access.${logger}`],
      level: "INFO",
    };
    // Only names that serve. A redirect answers 308 without reaching the
    // container, and logging it against the deployment would count traffic the
    // app never saw.
    for (const hostname of [...entry.hostnames].sort()) {
      loggerNames[hostname] = [logger];
    }
  }

  return {
    admin: { listen: adminListen },
    logging: {
      logs: {
        default: {
          level: "ERROR",
          exclude: Object.keys(sinks)
            .sort()
            .map((logger) => `http.log.access.${logger}`),
        },
        ...sinks,
      },
    },
    apps: {
      http: {
        servers: {
          [SERVER_NAME]: {
            listen: [listen],
            routes,
            // TLS terminates at Cloudflare; cloudflared reaches this listener
            // over plain HTTP. Caddy turns automatic HTTPS on for any server
            // carrying host matchers, which would both serve TLS on this port —
            // answering every tunnel request with "Client sent an HTTP request
            // to an HTTPS server" — and start an ACME order per deployment
            // hostname that nothing can complete.
            automatic_https: { disable: true },
            // Connection failures never produce an upstream response for
            // handle_response to intercept. Caddy raises those as handler
            // errors, so this is the path for a stopped or vanished container.
            errors: {
              routes: [{ handle: [unavailablePageHandler()] }],
            },
            ...(Object.keys(loggerNames).length > 0
              ? { logs: { logger_names: loggerNames } }
              : {}),
          },
        },
      },
    },
  };
}

/**
 * Whether Caddy refused the config over a log writer rather than over routing.
 *
 * Matched on Caddy's own wording (`setting up custom log 'name': opening log
 * writer ...`) because the status code cannot tell the two apart — both are a
 * 400. A false negative just means the error propagates as before, which is the
 * safe direction.
 */
function isLoggerRejection(detail: string): boolean {
  return (
    detail.includes("setting up custom log") ||
    detail.includes("opening log writer")
  );
}

/** The same config with every access-log declaration stripped out. */
function withoutAccessLogging(config: CaddyConfig): CaddyConfig {
  return {
    admin: config.admin,
    logging: { logs: { default: { level: "ERROR", exclude: [] } } },
    apps: {
      http: {
        servers: Object.fromEntries(
          Object.entries(config.apps.http.servers).map(([name, server]) => [
            name,
            {
              listen: server.listen,
              routes: server.routes,
              automatic_https: server.automatic_https,
              errors: server.errors,
            },
          ]),
        ),
      },
    },
  };
}

/**
 * The agent owns Caddy's config outright: no Caddyfile, and every change is a
 * full `POST /load`. Patching individual route indices is the alternative and
 * it is a trap — an index computed before a concurrent delete addresses the
 * wrong route, and the symptom is one hostname silently serving another app.
 */
export class CaddyRouter implements RouteManager {
  readonly #options: CaddyRouterOptions;
  readonly #logger: CaddyLogger;
  readonly #fetch: typeof fetch;
  readonly #entries = new Map<string, CaddyRouteEntry>();
  /** Handovers neither settled, reverted nor withdrawn. */
  readonly #open = new Set<OpenHandover>();
  #chain: Promise<unknown> = Promise.resolve();

  constructor(options: CaddyRouterOptions) {
    this.#options = options;
    this.#logger = options.logger ?? NOOP_LOGGER;
    this.#fetch = options.fetchImplementation ?? fetch;
  }

  routes(): CaddyRouteEntry[] {
    return [...this.#entries.values()];
  }

  config(): CaddyConfig {
    return buildCaddyConfig(this.routes(), {
      listen: this.#options.listen,
      adminListen: adminListenFromUrl(
        this.#options.adminUrl ?? DEFAULT_ADMIN_URL,
      ),
      accessLogRoot: this.#options.accessLogRoot,
      previewAuthUrl: this.#options.previewAuthUrl,
    });
  }

  /**
   * Caddy with no Caddyfile starts empty, so a Caddy restart black-holes every
   * live deployment until something happens to redeploy it. Replaying the last
   * config we wrote closes that window at agent start.
   */
  async restore(): Promise<number> {
    const file = Bun.file(this.#options.statePath);
    if (!(await file.exists())) return 0;

    let entries: CaddyRouteEntry[];
    try {
      const parsed: unknown = await file.json();
      entries = Array.isArray(parsed) ? (parsed as CaddyRouteEntry[]) : [];
    } catch (error) {
      this.#logger.error("could not read the persisted route table", {
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }

    this.#entries.clear();
    for (const entry of entries) {
      if (!entry?.deploymentId) continue;
      this.#entries.set(entry.deploymentId, entry);
      this.#claimHostnames(entry);
    }
    await this.#serialise(() => this.#apply());

    const unresolved = [...this.#entries.values()].filter(
      (entry) => !entry.kind,
    );
    if (unresolved.length > 0 && this.#options.resolveDeploymentKinds) {
      try {
        const kinds = await this.#options.resolveDeploymentKinds(
          unresolved.map((entry) => entry.deploymentId),
        );
        for (const entry of unresolved) {
          entry.kind = kinds.get(entry.deploymentId);
        }
        // Re-apply so known production routes stop paying for the auth hop.
        await this.#serialise(() => this.#apply());
      } catch (error) {
        // Unknown entries remain protected and the gateway resolves their kind
        // per request. A control-plane blip at boot must not reopen previews.
        this.#logger.error("could not upgrade persisted deployment kinds", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return this.#entries.size;
  }

  async publish(route: DeploymentRoute): Promise<void> {
    for (const open of this.#open) {
      open.predecessors = open.predecessors.filter(
        (entry) => entry.deploymentId !== route.deploymentId,
      );
    }
    await this.publishEntry({
      deploymentId: route.deploymentId,
      projectSlug: route.projectSlug,
      kind: route.kind,
      hostnames: [route.hostname],
      ownHostname: route.hostname,
      upstream: `127.0.0.1:${route.port}`,
    });
  }

  async publishEntry(entry: CaddyRouteEntry): Promise<void> {
    await this.#serialise(() => this.#publishEntry(entry));
  }

  /** Callers must already be inside `#serialise`. */
  async #publishEntry(entry: CaddyRouteEntry): Promise<void> {
    await this.#applyOrRestore(() => {
      this.#entries.set(entry.deploymentId, entry);
      this.#claimHostnames(entry);
    });
  }

  /**
   * Moves every name the predecessors serve or redirect, other than their own
   * generated ones, onto the successor in one load. Until the handover ends,
   * `rehost` refuses the predecessors: the control plane still believes they
   * are live and would otherwise move the names straight back.
   */
  async handover(
    successorId: string,
    predecessorIds: readonly string[],
  ): Promise<RouteHandover> {
    return this.#serialise(async () => {
      const successor = this.#entries.get(successorId);
      if (!successor) {
        throw new CaddyError(`no route to hand over to for ${successorId}`);
      }
      const ownHostname = successor.ownHostname ?? successor.hostnames[0];
      const predecessors = predecessorIds.flatMap((deploymentId) => {
        const entry = this.#entries.get(deploymentId);
        return entry && deploymentId !== successorId ? [entry] : [];
      });
      const hostnames: string[] = [];
      const redirects: { hostname: string; to: string }[] = [];
      for (const entry of predecessors) {
        const moved = slotNamesOf(entry);
        hostnames.push(...moved.hostnames);
        for (const redirect of moved.redirects) {
          redirects.push({
            hostname: redirect.hostname,
            to:
              redirect.to === moved.own
                ? (ownHostname ?? redirect.to)
                : redirect.to,
          });
        }
      }

      if (hostnames.length > 0 || redirects.length > 0) {
        await this.#publishEntry(
          withRedirects(
            {
              ...successor,
              hostnames: [...new Set([...successor.hostnames, ...hostnames])],
            },
            [...redirectsOf(successor), ...redirects],
          ),
        );
      }
      const open: OpenHandover = {
        successor,
        predecessors,
        intents: new Map(),
        withdrawn: false,
      };
      this.#open.add(open);

      return {
        hostnames: [
          ...hostnames,
          ...redirects.map((redirect) => redirect.hostname),
        ],
        withdrawn: () => open.withdrawn,
        retire: (deploymentId) => this.#setRetired(deploymentId, true),
        reinstate: (deploymentId) => this.#setRetired(deploymentId, false),
        settle: async (retiredIds) => {
          this.#open.delete(open);
          // Queued together, so a rehost made after this call runs behind them.
          await Promise.all(
            retiredIds.map((deploymentId) =>
              this.#setRetired(deploymentId, true),
            ),
          );
        },
        revert: () =>
          this.#serialise(async () => {
            if (open.withdrawn) return;
            await this.#applyOrRestore(() => this.#giveBack(open));
            this.#open.delete(open);
          }),
      };
    });
  }

  async #setRetired(deploymentId: string, retired: boolean): Promise<void> {
    await this.#serialise(async () => {
      const entry = this.#entries.get(deploymentId);
      if (!entry || (entry.retired ?? false) === retired) return;
      const { retired: _previous, ...rest } = entry;
      this.#entries.set(
        deploymentId,
        retired ? { ...rest, retired: true } : rest,
      );
      await this.#persist();
    });
  }

  /**
   * Returns to the predecessors those moved names the successor still holds.
   * One removed since is dropped, and one another deployment has since claimed
   * stays where it is.
   */
  #giveBack(open: OpenHandover): void {
    const successor = this.#entries.get(open.successor.deploymentId);
    if (!successor) return;
    const successorOwn =
      open.successor.ownHostname ?? open.successor.hostnames[0];
    const served = new Set(successor.hostnames);
    const redirected = new Map(
      redirectsOf(successor).map((entry) => [entry.hostname, entry.to]),
    );
    const released = new Set<string>();

    for (const before of open.predecessors) {
      const current = this.#entries.get(before.deploymentId);
      if (!current || current.retired) continue;
      const moved = slotNamesOf(before);
      const intent = open.intents.get(before.deploymentId);
      const hostnames: string[] = [];
      const redirects: { hostname: string; to: string }[] = [];
      for (const name of [
        ...moved.hostnames,
        ...moved.redirects.map((entry) => entry.hostname),
      ]) {
        if (!served.has(name) && !redirected.has(name)) continue;
        released.add(name);
        if (intent) {
          const wanted = intent.redirects.find(
            (entry) => entry.hostname === name,
          );
          if (intent.hostnames.includes(name)) hostnames.push(name);
          else if (wanted) redirects.push({ ...wanted });
          continue;
        }
        const to = redirected.get(name);
        if (to === undefined) {
          hostnames.push(name);
          continue;
        }
        const original = moved.redirects.find(
          (entry) => entry.hostname === name,
        );
        const retargeted =
          original?.to === moved.own ? successorOwn : original?.to;
        redirects.push({
          hostname: name,
          to: original && to === retargeted ? original.to : to,
        });
      }
      const next = withRedirects(
        {
          ...current,
          hostnames: [...new Set([...current.hostnames, ...hostnames])],
        },
        [...redirectsOf(current), ...redirects],
      );
      this.#entries.set(
        before.deploymentId,
        sameRouting(next, before) ? before : next,
      );
    }

    if (released.size === 0) return;
    const next = withRedirects(
      {
        ...successor,
        hostnames: successor.hostnames.filter((name) => !released.has(name)),
      },
      redirectsOf(successor).filter((entry) => !released.has(entry.hostname)),
    );
    this.#entries.set(
      successor.deploymentId,
      sameRouting(next, open.successor) ? open.successor : next,
    );
  }

  /** Callers must already be inside `#serialise`. */
  async #applyOrRestore(change: () => void): Promise<void> {
    const previous = new Map(this.#entries);
    try {
      change();
      await this.#apply();
    } catch (error) {
      // The in-memory table is what the next /load is built from. Leaving a
      // route in it that Caddy rejected would smuggle the bad config into
      // every subsequent deploy's reload.
      this.#entries.clear();
      for (const [deploymentId, entry] of previous) {
        this.#entries.set(deploymentId, entry);
      }
      throw error;
    }
  }

  /**
   * A hostname has exactly one owner. Promotions used to add the stable name
   * to the new deployment without removing it from the old one, so whichever
   * route Caddy sorted first won — often a stopped container. Later entries
   * win during restore, matching the order in which routes were published.
   */
  #claimHostnames(entry: CaddyRouteEntry): void {
    const claimed = new Set([
      ...entry.hostnames,
      ...(entry.redirects ?? []).map((redirect) => redirect.hostname),
      ...(entry.redirectHostnames ?? []),
    ]);
    if (claimed.size === 0) return;

    for (const [deploymentId, existing] of this.#entries) {
      if (deploymentId === entry.deploymentId) continue;
      const hostnames = existing.hostnames.filter(
        (hostname) => !claimed.has(hostname),
      );
      const redirects = existing.redirects?.filter(
        (redirect) => !claimed.has(redirect.hostname),
      );
      const redirectHostnames = existing.redirectHostnames?.filter(
        (hostname) => !claimed.has(hostname),
      );
      if (
        hostnames.length === existing.hostnames.length &&
        redirects?.length === existing.redirects?.length &&
        redirectHostnames?.length === existing.redirectHostnames?.length
      ) {
        continue;
      }
      this.#entries.set(deploymentId, {
        ...existing,
        hostnames,
        redirects,
        redirectHostnames,
      });
    }
  }

  /**
   * Promote, rollback and a domain rename are all this: the upstream does not
   * move, the set of names pointing at it does. Rehosting rather than
   * republishing keeps the port out of the caller's hands, which matters
   * because the control plane's copy of it can be a deploy behind.
   */
  async rehost(
    deploymentId: string,
    hostnames: string[],
    options: { redirects?: { hostname: string; to: string }[] } = {},
  ): Promise<boolean> {
    return this.#serialise(async () => {
      const existing = this.#entries.get(deploymentId);
      if (!existing || existing.retired) return false;
      const holding = [...this.#open].filter((open) =>
        open.predecessors.some((entry) => entry.deploymentId === deploymentId),
      );
      for (const open of holding) {
        open.intents.set(deploymentId, {
          hostnames: [...hostnames],
          redirects: (options.redirects ?? []).map((entry) => ({ ...entry })),
        });
      }
      if (holding.length > 0) return false;
      // Always replaced, never merged. Every caller sends the complete set, so
      // merging would leave a name redirecting after the domain that created
      // it was deleted.
      await this.#publishEntry(
        withRedirects(
          { ...existing, hostnames: [...hostnames] },
          (options.redirects ?? []).map((entry) => ({ ...entry })),
        ),
      );
      return true;
    });
  }

  async withdraw(deploymentId: string): Promise<void> {
    await this.#serialise(async () => {
      if (!this.#entries.has(deploymentId)) return;
      // Withdrawn mid-drain: the old containers are still up, so the names go
      // back to them in the same load rather than disappearing with this one.
      const handovers = [...this.#open].filter(
        (open) => open.successor.deploymentId === deploymentId,
      );
      await this.#applyOrRestore(() => {
        for (const open of handovers) this.#giveBack(open);
        this.#entries.delete(deploymentId);
      });
      for (const open of handovers) {
        open.withdrawn = true;
        this.#open.delete(open);
      }
    });
  }

  /**
   * Writes run one at a time. Two deployments finishing together would
   * otherwise each build a full config from its own view of the table and the
   * later `/load` would erase the earlier one's route.
   */
  #serialise<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#chain.then(task, task);
    this.#chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #apply(): Promise<void> {
    const config = this.config();
    try {
      await this.#load(config);
    } catch (error) {
      // Caddy validates the access-log writers as part of the config and rejects
      // the *whole* document if it cannot open one — a 400, not a warning, so the
      // servers never get installed and every deployment stops routing. The one
      // way that happens in practice is `/srv/forge/access` not being writable,
      // which means this unit and `forge-caddy.service` have drifted apart.
      //
      // Routing is worth more than request logs. Retrying without the logging
      // block turns that drift from an outage into a missing feature, and the
      // error is logged either way so it is still findable.
      if (!(error instanceof CaddyError) || !isLoggerRejection(error.message)) {
        throw error;
      }
      this.#logger.error(
        "Caddy rejected the access-log configuration; retrying without it",
        { error: error.message },
      );
      await this.#load(withoutAccessLogging(config));
    }
    await this.#persist();
  }

  async #load(config: CaddyConfig): Promise<void> {
    const url = `${this.#options.adminUrl ?? DEFAULT_ADMIN_URL}/load`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(config),
        signal: AbortSignal.timeout(
          this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ),
      });
    } catch (error) {
      throw new CaddyError(
        `Caddy admin API unreachable at ${url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 2_000);
      throw new CaddyError(
        `Caddy rejected the config (${response.status}): ${detail || "no detail"}`,
      );
    }
  }

  async #persist(): Promise<void> {
    const path = this.#options.statePath;
    try {
      await mkdir(dirname(path), { recursive: true });
      // Written whole then renamed: a torn file read at boot would drop routes
      // that are live, which is the one thing this file exists to prevent.
      const temporary = `${path}.tmp`;
      await writeFile(temporary, JSON.stringify(this.routes(), null, 2));
      await rename(temporary, path);
    } catch (error) {
      // Caddy already has the config, so routing is correct right now; what is
      // degraded is recovery from a Caddy restart. Failing the deployment over
      // that would remove a container that is serving traffic.
      this.#logger.error("could not persist the route table", {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
