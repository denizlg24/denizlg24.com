import { describe, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildCaddyConfig, CaddyError, CaddyRouter } from "./caddy";
import {
  type FakeCaddyAdmin,
  fakeCaddyAdmin,
  fakeFetch,
  servedNames,
  withTempDir,
} from "./fixtures";

interface LoadedConfig {
  apps: {
    http: {
      servers: Record<
        string,
        {
          listen: string[];
          routes: {
            match?: { host: string[] }[];
            handle: Record<string, unknown>[];
          }[];
          errors?: {
            routes: { handle: Record<string, unknown>[] }[];
          };
        }
      >;
    };
  };
}

function fakeCaddy(options: { fail?: boolean } = {}) {
  const loads: LoadedConfig[] = [];
  const implementation = fakeFetch(async (_url, init) => {
    loads.push(JSON.parse(String(init?.body)) as LoadedConfig);
    return options.fail
      ? new Response("bad handler", { status: 400 })
      : new Response("", { status: 200 });
  });
  return { loads, implementation };
}

function router(dir: string, caddy: ReturnType<typeof fakeCaddy>): CaddyRouter {
  return new CaddyRouter({
    statePath: join(dir, "caddy", "config.json"),
    fetchImplementation: caddy.implementation,
  });
}

function hostsOf(config: LoadedConfig): string[][] {
  return (config.apps.http.servers.forge?.routes ?? [])
    .filter((route) => route.match)
    .map((route) => route.match?.[0]?.host ?? []);
}

describe("access-log rejection fallback", () => {
  /**
   * Caddy's real 400 when it cannot open a log writer, copied from 2.11.4. It
   * rejects the whole document, so without a fallback one unwritable directory
   * takes every deployment's routing with it.
   */
  const LOGGER_REJECTION =
    `{"error":"loading config: loading new config: setting up custom log 'access-dep-1': ` +
    `opening log writer using \\u0026logging.FileWriter{Filename:\\"/srv/forge/access/dep-1.log\\"}: ` +
    `open /srv/forge/access/dep-1.log: permission denied"}`;

  function rejectingCaddy(detail: string, rejectAll = false) {
    const loads: Record<string, unknown>[] = [];
    const implementation = fakeFetch(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      loads.push(body);
      const hasLogging =
        Object.keys(
          (body.logging as { logs?: Record<string, unknown> })?.logs ?? {},
        ).length > 1;
      if (rejectAll || hasLogging) {
        return new Response(detail, { status: 400 });
      }
      return new Response("", { status: 200 });
    });
    return { loads, implementation };
  }

  it("republishes without logging so routing survives an unwritable log dir", async () => {
    await withTempDir(async (dir) => {
      const caddy = rejectingCaddy(LOGGER_REJECTION);
      const errors: string[] = [];
      const instance = new CaddyRouter({
        statePath: join(dir, "caddy", "config.json"),
        fetchImplementation: caddy.implementation,
        logger: {
          info: () => {},
          error: (message) => errors.push(message),
        },
      });

      await instance.publish({
        deploymentId: "dep-1",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "app.denizlg24.com",
        port: 24_817,
      });

      expect(caddy.loads).toHaveLength(2);
      // The retry keeps the routes and drops only the logging.
      const retry = caddy.loads[1] as {
        logging: { logs: Record<string, unknown> };
        apps: { http: { servers: Record<string, { routes: unknown[] }> } };
      };
      expect(Object.keys(retry.logging.logs)).toEqual(["default"]);
      expect(retry.apps.http.servers.forge?.routes).toHaveLength(2);
      expect(retry.apps.http.servers.forge).not.toHaveProperty("logs");
      expect(errors.join(" ")).toContain("retrying without it");
    });
  });

  // A genuinely broken route must still fail loudly; the fallback is only for
  // the log writers.
  it("still throws when the rejection is not about logging", async () => {
    await withTempDir(async (dir) => {
      const caddy = rejectingCaddy("bad handler", true);
      const instance = new CaddyRouter({
        statePath: join(dir, "caddy", "config.json"),
        fetchImplementation: caddy.implementation,
      });

      await expect(
        instance.publish({
          deploymentId: "dep-1",
          projectSlug: "app",
          kind: "production" as const,
          hostname: "app.denizlg24.com",
          port: 24_817,
        }),
      ).rejects.toThrow(CaddyError);
      expect(caddy.loads).toHaveLength(1);
    });
  });
});

describe("buildCaddyConfig access logging", () => {
  const entry = {
    deploymentId: "dep-1",
    projectSlug: "app",
    kind: "production" as const,
    hostnames: ["b.denizlg24.com", "a.denizlg24.com"],
    upstream: "127.0.0.1:24817",
  };

  /**
   * Verified against a real Caddy 2.11.4: a `/load` whose body omits `admin`
   * relocates the running admin endpoint to the default `localhost:2019`. It has
   * always been invisible here because the bootstrap names that same address, but
   * a non-default `CADDY_ADMIN_URL` would lose the agent its only way to reach
   * Caddy on the first publish.
   */
  it("always declares the admin endpoint", () => {
    expect(buildCaddyConfig([entry]).admin.listen).toBe("127.0.0.1:2019");
    expect(
      buildCaddyConfig([entry], { adminListen: "127.0.0.1:2020" }).admin.listen,
    ).toBe("127.0.0.1:2020");
  });

  it("gives each deployment its own logger and file", () => {
    const config = buildCaddyConfig([entry], { accessLogRoot: "/access" });
    const logger = "access-dep-1";

    expect(config.apps.http.servers.forge?.logs?.logger_names).toEqual({
      "a.denizlg24.com": [logger],
      "b.denizlg24.com": [logger],
    });
    expect(config.logging.logs[logger]).toEqual({
      writer: {
        output: "file",
        filename: "/access/dep-1.log",
        roll_size_mb: 16,
        roll_keep: 2,
      },
      encoder: {
        format: "filter",
        fields: {
          "request>uri": {
            filter: "query",
            actions: [
              {
                parameter: "__forge_share",
                type: "replace",
                value: "REDACTED",
              },
            ],
          },
        },
      },
      include: [`http.log.access.${logger}`],
      level: "INFO",
    });
  });

  // Without the exclude, every request line lands in the journal as well as in
  // its own file.
  it("keeps access lines out of the default logger", () => {
    const config = buildCaddyConfig([entry]);
    expect(config.logging.logs.default).toEqual({
      level: "ERROR",
      exclude: ["http.log.access.access-dep-1"],
    });
  });

  // A redirect answers 308 without reaching the container, so counting it would
  // report traffic the app never served.
  it("does not log redirect-only hostnames against the deployment", () => {
    const config = buildCaddyConfig([
      {
        ...entry,
        hostnames: ["denizlg24.com"],
        redirects: [{ hostname: "www.denizlg24.com", to: "denizlg24.com" }],
      },
    ]);
    expect(
      config.apps.http.servers.forge?.logs?.logger_names,
    ).not.toHaveProperty("www.denizlg24.com");
  });

  it("omits the server logs block when nothing is routed", () => {
    const config = buildCaddyConfig([]);
    expect(config.apps.http.servers.forge?.logs).toBeUndefined();
    expect(config.logging.logs.default).toEqual({
      level: "ERROR",
      exclude: [],
    });
  });

  it("serialises identically for an unchanged set", () => {
    const second = {
      deploymentId: "dep-2",
      projectSlug: "other",
      kind: "production" as const,
      hostnames: ["z.denizlg24.com"],
      upstream: "127.0.0.1:24818",
    };
    expect(JSON.stringify(buildCaddyConfig([entry, second]))).toBe(
      JSON.stringify(buildCaddyConfig([second, entry])),
    );
  });
});

describe("buildCaddyConfig", () => {
  it("checks preview auth before stamping or proxying the request", () => {
    const config = buildCaddyConfig(
      [
        {
          deploymentId: "preview",
          projectSlug: "app",
          kind: "preview",
          hostnames: ["app-feature-abc123.denizlg24.com"],
          upstream: "127.0.0.1:24817",
        },
      ],
      { previewAuthUrl: "https://api.denizlg24.com/api/forge-preview-auth" },
    );
    const handlers = config.apps.http.servers.forge?.routes[0]?.handle as {
      handler: string;
      rewrite?: { method: string; uri: string };
      upstreams?: { dial: string }[];
      transport?: Record<string, unknown>;
      headers?: { request: { set: Record<string, string[]> } };
      handle_response?: { match: { status_code: number[] } }[];
    }[];

    expect(handlers.map((handler) => handler.handler)).toEqual([
      "reverse_proxy",
      "headers",
      "reverse_proxy",
    ]);
    expect(handlers[0]?.rewrite).toEqual({
      method: "GET",
      uri: "/api/forge-preview-auth",
    });
    expect(handlers[0]?.upstreams).toEqual([{ dial: "api.denizlg24.com:443" }]);
    expect(handlers[0]?.transport).toEqual({
      protocol: "http",
      dial_timeout: "3s",
      response_header_timeout: "5s",
      tls: {},
    });
    expect(handlers[0]?.headers?.request.set["X-Forwarded-Host"]).toEqual([
      "{http.request.host}",
    ]);
    expect(handlers[0]?.handle_response?.[0]?.match.status_code).toEqual([2]);
  });

  it("fails legacy kind-less state through the auth gateway", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "legacy",
        projectSlug: "app",
        hostnames: ["app-feature-abc123.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    expect(config.apps.http.servers.forge?.routes[0]?.handle[0]?.handler).toBe(
      "reverse_proxy",
    );
  });

  it("always ends with a branded catch-all 404", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const routes = config.apps.http.servers.forge?.routes ?? [];
    expect(routes).toHaveLength(2);
    expect(routes.at(-1)?.match).toBeUndefined();
    const handler = routes.at(-1)?.handle[0] as
      | { status_code: number; body: string; headers: Record<string, string[]> }
      | undefined;
    expect(handler?.status_code).toBe(404);
    expect(handler?.headers["Content-Type"]).toEqual([
      "text/html; charset=utf-8",
    ]);
    expect(handler?.body).toContain("Deployment not found");
    expect(handler?.body).toContain("served by denizforge");
  });

  it("intercepts upstream 5xx responses with the unavailable page", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    // `handle[0]` stamps the request id; the proxy is the handler after it.
    const proxy = config.apps.http.servers.forge?.routes[0]?.handle[1] as {
      handle_response: {
        match: { status_code: number[] };
        routes: { handle: { status_code: number; body: string }[] }[];
      }[];
    };

    expect(proxy.handle_response[0]?.match.status_code).toEqual([5]);
    expect(proxy.handle_response[0]?.routes[0]?.handle[0]?.status_code).toBe(
      503,
    );
    expect(proxy.handle_response[0]?.routes[0]?.handle[0]?.body).toContain(
      "This deployment needs a moment.",
    );
  });

  /**
   * Substituting the page for *every* 5xx replaced the body of the ones the app
   * meant to send. An API route answering a 503 with a JSON error reached its
   * caller as an HTML document, which is how a `<!doctype html>` was rendered
   * into a toast.
   */
  it("leaves a structured error body alone and only replaces a page", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const proxy = config.apps.http.servers.forge?.routes[0]?.handle[1] as {
      handle_response: {
        match: { status_code: number[]; headers?: Record<string, string[]> };
      }[];
    };

    const contentTypes = proxy.handle_response.flatMap(
      (entry) => entry.match.headers?.["Content-Type"] ?? [],
    );
    expect(contentTypes).toContain("text/html*");
    // The one that must never be intercepted.
    expect(
      contentTypes.some((value) => value.startsWith("application/json")),
    ).toBe(false);
    // Every rule is narrowed by content type; none matches the class alone.
    for (const entry of proxy.handle_response) {
      expect(entry.match.headers).toBeDefined();
    }
  });

  it("serves the unavailable page when the upstream cannot be reached", () => {
    const server = buildCaddyConfig([]).apps.http.servers.forge;
    const handler = server?.errors?.routes[0]?.handle[0] as
      | { status_code: number; body: string; headers: Record<string, string[]> }
      | undefined;

    expect(handler?.status_code).toBe(503);
    expect(handler?.headers["Retry-After"]).toEqual(["10"]);
    expect(handler?.headers["Cache-Control"]).toEqual(["no-store"]);
    expect(handler?.body).toContain("Try again");
  });

  it("redirects configured aliases to their destination", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["denizlg24.com"],
        redirects: [
          { hostname: "www.denizlg24.com", to: "denizlg24.com" },
          { hostname: "old.denizlg24.com", to: "denizlg24.com" },
        ],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const routes = config.apps.http.servers.forge?.routes ?? [];
    const redirect = routes[1];

    expect(redirect?.match?.[0]?.host).toEqual([
      "old.denizlg24.com",
      "www.denizlg24.com",
    ]);
    // 308 keeps the method, so a POST to an alias is not silently turned into
    // a GET, and the URI is carried across so deep links survive.
    const handler = redirect?.handle[0] as
      | { status_code: number; headers: { Location: string[] } }
      | undefined;
    expect(handler?.status_code).toBe(308);
    expect(handler?.headers.Location).toEqual([
      "https://denizlg24.com{http.request.uri}",
    ]);
  });

  it("supports a different destination for each domain", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["denizlg24.com", "docs.denizlg24.com"],
        redirects: [
          { hostname: "www.denizlg24.com", to: "denizlg24.com" },
          { hostname: "old.denizlg24.com", to: "docs.denizlg24.com" },
        ],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const routes = config.apps.http.servers.forge?.routes ?? [];

    expect(routes[1]?.match?.[0]?.host).toEqual(["www.denizlg24.com"]);
    expect(routes[1]?.handle[0]?.headers).toEqual({
      Location: ["https://denizlg24.com{http.request.uri}"],
    });
    expect(routes[2]?.match?.[0]?.host).toEqual(["old.denizlg24.com"]);
    expect(routes[2]?.handle[0]?.headers).toEqual({
      Location: ["https://docs.denizlg24.com{http.request.uri}"],
    });
  });

  it("serves every name when there is no canonical to redirect to", () => {
    // The shape an entry restored from a pre-redirect state file has. Serving
    // is the old behaviour; 308ing to nowhere would be an outage.
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        redirectHostnames: ["www.denizlg24.com"],
        canonical: null,
        upstream: "127.0.0.1:24817",
      },
    ]);

    expect(config.apps.http.servers.forge?.routes).toHaveLength(2);
  });

  it("never both serves and redirects the same hostname", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com", "denizlg24.com"],
        redirects: [{ hostname: "a.denizlg24.com", to: "denizlg24.com" }],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const routes = config.apps.http.servers.forge?.routes ?? [];

    // A name in both sets resolves to whichever route matched first, which is
    // the "one hostname silently serving another app" failure mode.
    expect(routes).toHaveLength(2);
    expect(routes[0]?.match?.[0]?.host).toContain("a.denizlg24.com");
  });

  it("tells the app it is behind HTTPS", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const handler = config.apps.http.servers.forge?.routes[0]?.handle[1] as {
      upstreams: { dial: string }[];
      headers: { request: { set: Record<string, string[]> } };
    };
    expect(handler.upstreams).toEqual([{ dial: "127.0.0.1:24817" }]);
    expect(handler.headers.request.set["X-Forwarded-Proto"]).toEqual(["https"]);
  });

  it("strips platform credentials while preserving deployment cookies", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const proxy = config.apps.http.servers.forge?.routes[0]?.handle[1] as {
      headers: {
        request: {
          replace: Record<string, { search_regexp: string; replace: string }[]>;
        };
      };
    };
    const replacements = proxy.headers.request.replace.Cookie ?? [];
    expect(replacements).toHaveLength(3);
    expect(replacements[0]?.search_regexp).toContain("deniz-cloud");
    expect(replacements[1]?.search_regexp).toContain(
      "__Host-forge-preview-(share|auth-seen)",
    );
    let cookies =
      "__Secure-deniz-cloud.session_token=secret; deniz-cloud.two_factor=challenge; __Host-forge-preview-share=share; __Host-forge-preview-auth-seen=1; app_session=keep; theme=dark";
    for (const replacement of replacements) {
      cookies = cookies.replace(
        new RegExp(replacement.search_regexp, "g"),
        replacement.replace,
      );
    }
    expect(cookies).toBe("app_session=keep; theme=dark");
  });

  /**
   * The id has to be stamped by a `headers` handler ahead of the proxy, not by
   * the proxy's own `headers.request`. Only the former mutates the request the
   * access logger serialises afterwards — set it on the proxy and the app
   * receives an id the log has no record of, which is worse than no id at all
   * because the join silently returns nothing.
   */
  it("stamps a request id before proxying, where the access log can see it", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
      },
    ]);
    const handlers = config.apps.http.servers.forge?.routes[0]?.handle as {
      handler: string;
      request?: { set?: Record<string, string[]> };
    }[];
    expect(handlers[0]?.handler).toBe("headers");
    expect(handlers[0]?.request?.set?.["X-Request-Id"]).toEqual([
      "{http.request.uuid}",
    ]);
    expect(handlers[1]?.handler).toBe("reverse_proxy");
  });

  // A 308 never reaches a container, so there is no output to correlate and an
  // id on it would only cost a placeholder evaluation per redirected request.
  it("does not stamp redirect-only routes", () => {
    const config = buildCaddyConfig([
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.denizlg24.com"],
        upstream: "127.0.0.1:24817",
        redirects: [{ hostname: "www.a.com", to: "a.denizlg24.com" }],
      },
    ]);
    const redirect = config.apps.http.servers.forge?.routes[1]?.handle as {
      handler: string;
    }[];
    expect(redirect[0]?.handler).toBe("static_response");
  });

  it("serialises the same set of routes identically", () => {
    const entries = [
      {
        deploymentId: "b",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["b.x"],
        upstream: "1",
      },
      {
        deploymentId: "a",
        projectSlug: "app",
        kind: "production" as const,
        hostnames: ["a.x"],
        upstream: "2",
      },
    ];
    expect(JSON.stringify(buildCaddyConfig(entries))).toBe(
      JSON.stringify(buildCaddyConfig([...entries].reverse())),
    );
  });

  it("drops an entry with no hostname rather than matching everything", () => {
    const config = buildCaddyConfig([
      { deploymentId: "a", projectSlug: "app", hostnames: [], upstream: "1" },
    ]);
    expect(config.apps.http.servers.forge?.routes).toHaveLength(1);
  });
});

describe("CaddyRouter", () => {
  it("loads the full config on publish", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      await instance.publish({
        deploymentId: "dep-1",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "app.denizlg24.com",
        port: 24_817,
      });

      expect(caddy.loads).toHaveLength(1);
      expect(hostsOf(caddy.loads[0] as LoadedConfig)).toEqual([
        ["app.denizlg24.com"],
      ]);
    });
  });

  it("replaces a deployment's own route instead of stacking one", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      const route = {
        deploymentId: "dep-1",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "app.denizlg24.com",
        port: 24_817,
      };
      await instance.publish(route);
      await instance.publish({ ...route, port: 24_900 });

      expect(instance.routes()).toHaveLength(1);
      expect(instance.routes()[0]?.upstream).toBe("127.0.0.1:24900");
    });
  });

  it("moves a promoted hostname away from the previous deployment", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      await instance.publish({
        deploymentId: "dep-old",
        projectSlug: "forge",
        kind: "production" as const,
        hostname: "old.forge.denizlg24.com",
        port: 20_555,
      });
      await instance.rehost("dep-old", [
        "old.forge.denizlg24.com",
        "forge.denizlg24.com",
      ]);
      await instance.publish({
        deploymentId: "dep-new",
        projectSlug: "forge",
        kind: "production" as const,
        hostname: "new.forge.denizlg24.com",
        port: 21_769,
      });
      await instance.rehost("dep-new", [
        "new.forge.denizlg24.com",
        "forge.denizlg24.com",
      ]);

      expect(instance.routes()).toEqual([
        expect.objectContaining({
          deploymentId: "dep-old",
          hostnames: ["old.forge.denizlg24.com"],
        }),
        expect.objectContaining({
          deploymentId: "dep-new",
          hostnames: ["new.forge.denizlg24.com", "forge.denizlg24.com"],
        }),
      ]);
    });
  });

  it("keeps every other deployment's route on a withdraw", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      await instance.publish({
        deploymentId: "dep-1",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "a.denizlg24.com",
        port: 1,
      });
      await instance.publish({
        deploymentId: "dep-2",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "b.denizlg24.com",
        port: 2,
      });
      await instance.withdraw("dep-1");

      expect(hostsOf(caddy.loads.at(-1) as LoadedConfig)).toEqual([
        ["b.denizlg24.com"],
      ]);
    });
  });

  it("does not reload for a withdraw of something it never routed", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      await router(dir, caddy).withdraw("dep-unknown");
      expect(caddy.loads).toHaveLength(0);
    });
  });

  it("keeps the rejected route out of the next load", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy({ fail: true });
      const instance = router(dir, caddy);
      await expect(
        instance.publish({
          deploymentId: "dep-1",
          projectSlug: "app",
          kind: "production" as const,
          hostname: "a.denizlg24.com",
          port: 1,
        }),
      ).rejects.toBeInstanceOf(CaddyError);
      expect(instance.routes()).toEqual([]);
    });
  });

  it("reports an unreachable admin API as a Caddy error", async () => {
    await withTempDir(async (dir) => {
      const instance = new CaddyRouter({
        statePath: join(dir, "config.json"),
        fetchImplementation: fakeFetch(async () => {
          throw new Error("ECONNREFUSED");
        }),
      });
      await expect(
        instance.publish({
          deploymentId: "dep-1",
          projectSlug: "app",
          kind: "production" as const,
          hostname: "a.denizlg24.com",
          port: 1,
        }),
      ).rejects.toThrow(/unreachable/);
    });
  });

  it("serialises concurrent publishes so neither route is lost", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      await Promise.all([
        instance.publish({
          deploymentId: "dep-1",
          projectSlug: "app",
          kind: "production" as const,
          hostname: "a.denizlg24.com",
          port: 1,
        }),
        instance.publish({
          deploymentId: "dep-2",
          projectSlug: "app",
          kind: "production" as const,
          hostname: "b.denizlg24.com",
          port: 2,
        }),
      ]);
      expect(hostsOf(caddy.loads.at(-1) as LoadedConfig)).toEqual([
        ["a.denizlg24.com"],
        ["b.denizlg24.com"],
      ]);
    });
  });

  it("replays the persisted table into a restarted Caddy", async () => {
    await withTempDir(async (dir) => {
      const statePath = join(dir, "caddy", "config.json");
      const first = new CaddyRouter({
        statePath,
        fetchImplementation: fakeCaddy().implementation,
      });
      await first.publish({
        deploymentId: "dep-1",
        projectSlug: "app",
        kind: "production" as const,
        hostname: "a.denizlg24.com",
        port: 24_817,
      });

      const caddy = fakeCaddy();
      const second = new CaddyRouter({
        statePath,
        fetchImplementation: caddy.implementation,
      });
      expect(await second.restore()).toBe(1);
      expect(hostsOf(caddy.loads[0] as LoadedConfig)).toEqual([
        ["a.denizlg24.com"],
      ]);
    });
  });

  it("replays kind-less routes before resolving and upgrading them", async () => {
    await withTempDir(async (dir) => {
      const statePath = join(dir, "caddy", "config.json");
      await mkdir(join(dir, "caddy"), { recursive: true });
      await writeFile(
        statePath,
        JSON.stringify([
          {
            deploymentId: "dep-preview",
            projectSlug: "app",
            hostnames: ["app-feature-abc123.denizlg24.com"],
            upstream: "127.0.0.1:24817",
          },
        ]),
      );
      const caddy = fakeCaddy();
      const requested: string[][] = [];
      const instance = new CaddyRouter({
        statePath,
        fetchImplementation: caddy.implementation,
        resolveDeploymentKinds: async (ids) => {
          requested.push(ids);
          return new Map([["dep-preview", "production"]]);
        },
      });

      expect(await instance.restore()).toBe(1);
      expect(requested).toEqual([["dep-preview"]]);
      expect(instance.routes()[0]?.kind).toBe("production");
      expect(caddy.loads).toHaveLength(2);
      expect(
        caddy.loads[0]?.apps.http.servers.forge?.routes[0]?.handle[0]?.handler,
      ).toBe("reverse_proxy");
      expect(
        caddy.loads[1]?.apps.http.servers.forge?.routes[0]?.handle[0]?.handler,
      ).toBe("headers");
    });
  });

  it("repairs duplicate persisted hostname owners on restore", async () => {
    await withTempDir(async (dir) => {
      const statePath = join(dir, "caddy", "config.json");
      await mkdir(join(dir, "caddy"), { recursive: true });
      await writeFile(
        statePath,
        JSON.stringify([
          {
            deploymentId: "dep-old",
            projectSlug: "forge",
            kind: "production" as const,
            hostnames: ["old.forge.denizlg24.com", "forge.denizlg24.com"],
            upstream: "127.0.0.1:20555",
          },
          {
            deploymentId: "dep-new",
            projectSlug: "forge",
            kind: "production" as const,
            hostnames: ["new.forge.denizlg24.com", "forge.denizlg24.com"],
            upstream: "127.0.0.1:21769",
          },
        ]),
      );

      const caddy = fakeCaddy();
      const instance = router(dir, caddy);
      expect(await instance.restore()).toBe(2);
      expect(instance.routes()[0]?.hostnames).toEqual([
        "old.forge.denizlg24.com",
      ]);
      expect(hostsOf(caddy.loads[0] as LoadedConfig)).toEqual([
        ["forge.denizlg24.com", "new.forge.denizlg24.com"],
        ["old.forge.denizlg24.com"],
      ]);
    });
  });

  it("starts empty when there is nothing persisted", async () => {
    await withTempDir(async (dir) => {
      const caddy = fakeCaddy();
      expect(await router(dir, caddy).restore()).toBe(0);
      expect(caddy.loads).toHaveLength(0);
    });
  });
});

describe("CaddyRouter handover", () => {
  const APP = "app.denizlg24.com";
  const APEX = "denizlg24.com";
  const WWW = "www.denizlg24.com";
  const OLD_OWN = "app-old.denizlg24.com";
  const NEW_OWN = "app-new.denizlg24.com";
  const OLD_UPSTREAM = "127.0.0.1:1001";
  const NEW_UPSTREAM = "127.0.0.1:1002";

  const oldRoute = {
    deploymentId: "dep-old",
    projectSlug: "app",
    kind: "production" as const,
    hostname: OLD_OWN,
    port: 1001,
  };
  const newRoute = {
    deploymentId: "dep-new",
    projectSlug: "app",
    kind: "production" as const,
    hostname: NEW_OWN,
    port: 1002,
  };

  function stateRouter(dir: string, admin: FakeCaddyAdmin): CaddyRouter {
    return new CaddyRouter({
      statePath: join(dir, "caddy", "config.json"),
      fetchImplementation: admin.implementation,
    });
  }

  function serving(instance: CaddyRouter) {
    return servedNames(JSON.stringify(instance.config()));
  }

  /** `dep-old` live on the slot's names, `dep-new` on nothing but its own. */
  async function withSlot(
    body: (context: {
      instance: CaddyRouter;
      admin: FakeCaddyAdmin;
      dir: string;
    }) => Promise<void>,
  ): Promise<void> {
    await withTempDir(async (dir) => {
      const admin = fakeCaddyAdmin();
      const instance = stateRouter(dir, admin);
      await instance.publish(oldRoute);
      await instance.rehost("dep-old", [OLD_OWN, APP, APEX], {
        redirects: [{ hostname: WWW, to: APEX }],
      });
      await instance.publish(newRoute);
      admin.loads.length = 0;
      await body({ instance, admin, dir });
    });
  }

  async function writeState(dir: string, entries: object[]): Promise<void> {
    await mkdir(join(dir, "caddy"), { recursive: true });
    await writeFile(join(dir, "caddy", "config.json"), JSON.stringify(entries));
  }

  it("moves served and redirected names in one load and leaves each own name in place", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.handover("dep-new", ["dep-old"]);

      expect(admin.loads).toEqual([
        {
          [OLD_OWN]: OLD_UPSTREAM,
          [NEW_OWN]: NEW_UPSTREAM,
          [APP]: NEW_UPSTREAM,
          [APEX]: NEW_UPSTREAM,
          [WWW]: `-> https://${APEX}`,
        },
      ]);
    });
  });

  it("attributes the moved redirects to the successor", async () => {
    await withSlot(async ({ instance }) => {
      await instance.handover("dep-new", ["dep-old"]);
      // Withdrawing the predecessor would take the redirect with it otherwise.
      await instance.withdraw("dep-old");

      expect(serving(instance)).toEqual({
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
        [APEX]: NEW_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
      });
    });
  });

  it("lists every name that moved, redirect sources included", async () => {
    await withSlot(async ({ instance }) => {
      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);
      expect([...hostnames].sort()).toEqual([APP, APEX, WWW].sort());
    });
  });

  it("knows the predecessor's own name wherever it sits in the list", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.rehost("dep-old", [APP, OLD_OWN]);
      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);

      expect(hostnames).toEqual([APP]);
      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
      });
    });
  });

  it("remembers the own name across an agent restart", async () => {
    await withSlot(async ({ instance, dir }) => {
      await instance.rehost("dep-old", [APP, OLD_OWN]);

      const admin = fakeCaddyAdmin();
      const restarted = stateRouter(dir, admin);
      await restarted.restore();
      await restarted.handover("dep-new", ["dep-old"]);

      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
      });
    });
  });

  it("moves everything from a predecessor that no longer serves its own name", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.rehost("dep-old", [APP, APEX]);
      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);

      expect([...hostnames].sort()).toEqual([APP, APEX].sort());
      expect(admin.current).toEqual({
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
        [APEX]: NEW_UPSTREAM,
      });
    });
  });

  it("leaves an own name that redirects with its deployment", async () => {
    await withSlot(async ({ instance }) => {
      await instance.rehost("dep-old", [APP], {
        redirects: [{ hostname: OLD_OWN, to: APP }],
      });
      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);

      expect(hostnames).toEqual([APP]);
      expect(serving(instance)).toEqual({
        [OLD_OWN]: `-> https://${APP}`,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
      });
    });
  });

  it("collects the names of several predecessors in one load", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.publish({
        ...oldRoute,
        deploymentId: "dep-older",
        hostname: "app-older.denizlg24.com",
        port: 1000,
      });
      await instance.rehost("dep-older", [
        "app-older.denizlg24.com",
        "docs.denizlg24.com",
      ]);
      admin.loads.length = 0;

      const { hostnames } = await instance.handover("dep-new", [
        "dep-old",
        "dep-older",
      ]);

      expect([...hostnames].sort()).toEqual(
        [APP, APEX, WWW, "docs.denizlg24.com"].sort(),
      );
      expect(admin.loads).toEqual([
        {
          "app-older.denizlg24.com": "127.0.0.1:1000",
          "docs.denizlg24.com": NEW_UPSTREAM,
          [OLD_OWN]: OLD_UPSTREAM,
          [NEW_OWN]: NEW_UPSTREAM,
          [APP]: NEW_UPSTREAM,
          [APEX]: NEW_UPSTREAM,
          [WWW]: `-> https://${APEX}`,
        },
      ]);
    });
  });

  it("does not touch another project's route", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.publish({
        deploymentId: "dep-other",
        projectSlug: "other",
        kind: "production",
        hostname: "other.denizlg24.com",
        port: 2000,
      });
      await instance.handover("dep-new", ["dep-old"]);
      expect(admin.current["other.denizlg24.com"]).toBe("127.0.0.1:2000");
    });
  });

  it("treats the first name as the own one on state without a record of it", async () => {
    await withTempDir(async (dir) => {
      await writeState(dir, [
        {
          deploymentId: "dep-old",
          projectSlug: "app",
          kind: "production",
          hostnames: [OLD_OWN, APP, APEX],
          redirects: [{ hostname: WWW, to: APEX }],
          upstream: OLD_UPSTREAM,
        },
      ]);
      const admin = fakeCaddyAdmin();
      const instance = stateRouter(dir, admin);
      await instance.restore();
      await instance.publish(newRoute);

      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);

      expect([...hostnames].sort()).toEqual([APP, APEX, WWW].sort());
      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
        [APEX]: NEW_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
      });
    });
  });

  it("keeps the destination of redirects persisted as aliases of a canonical name", async () => {
    await withTempDir(async (dir) => {
      await writeState(dir, [
        {
          deploymentId: "dep-old",
          projectSlug: "app",
          kind: "production",
          hostnames: [OLD_OWN, APEX],
          redirectHostnames: [WWW],
          canonical: APEX,
          upstream: OLD_UPSTREAM,
        },
      ]);
      const admin = fakeCaddyAdmin();
      const instance = stateRouter(dir, admin);
      await instance.restore();
      await instance.publish(newRoute);

      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);
      expect([...hostnames].sort()).toEqual([APEX, WWW].sort());

      await instance.withdraw("dep-old");
      expect(admin.current).toEqual({
        [NEW_OWN]: NEW_UPSTREAM,
        [APEX]: NEW_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
      });
    });
  });

  it("serves the moved names without the preview gateway when the successor is production", async () => {
    await withTempDir(async (dir) => {
      const admin = fakeCaddyAdmin();
      const instance = stateRouter(dir, admin);
      await instance.publish({ ...oldRoute, kind: "preview" });
      await instance.rehost("dep-old", [OLD_OWN, APP]);
      await instance.publish(newRoute);
      expect(admin.current[APP]).toBe(`auth ${OLD_UPSTREAM}`);

      await instance.handover("dep-new", ["dep-old"]);

      expect(admin.current).toEqual({
        [OLD_OWN]: `auth ${OLD_UPSTREAM}`,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: NEW_UPSTREAM,
      });
    });
  });

  it("puts the moved names behind the preview gateway when the successor is a preview", async () => {
    await withTempDir(async (dir) => {
      const admin = fakeCaddyAdmin();
      const instance = stateRouter(dir, admin);
      await instance.publish(oldRoute);
      await instance.rehost("dep-old", [OLD_OWN, APP]);
      await instance.publish({ ...newRoute, kind: "preview" });

      await instance.handover("dep-new", ["dep-old"]);

      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: `auth ${NEW_UPSTREAM}`,
        [APP]: `auth ${NEW_UPSTREAM}`,
      });
    });
  });

  it("loads nothing but still holds the predecessor when it has only its own name", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.rehost("dep-old", [OLD_OWN]);
      admin.loads.length = 0;

      const { hostnames } = await instance.handover("dep-new", ["dep-old"]);

      expect(hostnames).toEqual([]);
      expect(admin.loads).toEqual([]);
      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(false);
      expect(admin.loads).toEqual([]);
    });
  });

  it("loads nothing for a predecessor that has no route", async () => {
    await withSlot(async ({ instance, admin }) => {
      const { hostnames } = await instance.handover("dep-new", ["dep-gone"]);
      expect(hostnames).toEqual([]);
      expect(admin.loads).toEqual([]);
    });
  });

  it("refuses a successor that has no route and changes nothing", async () => {
    await withSlot(async ({ instance, admin }) => {
      const before = structuredClone(instance.routes());

      await expect(
        instance.handover("dep-missing", ["dep-old"]),
      ).rejects.toThrow();

      expect(instance.routes()).toEqual(before);
      expect(admin.loads).toEqual([]);
      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
    });
  });

  it("leaves the table exactly as it was when Caddy rejects the load", async () => {
    await withSlot(async ({ instance, admin, dir }) => {
      const before = structuredClone(instance.routes());
      const config = JSON.stringify(instance.config());
      admin.reject = () => true;

      await expect(
        instance.handover("dep-new", ["dep-old"]),
      ).rejects.toBeInstanceOf(CaddyError);

      expect(instance.routes()).toEqual(before);
      expect(JSON.stringify(instance.config())).toBe(config);

      const restarted = stateRouter(dir, fakeCaddyAdmin());
      await restarted.restore();
      expect(JSON.stringify(restarted.config())).toBe(config);
    });
  });

  it("does not hold the predecessor after a rejected load", async () => {
    await withSlot(async ({ instance, admin }) => {
      admin.reject = () => true;
      await expect(instance.handover("dep-new", ["dep-old"])).rejects.toThrow();
      admin.reject = () => false;

      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
    });
  });

  it("refuses to rehost a predecessor after the handover", async () => {
    await withSlot(async ({ instance, admin }) => {
      await instance.handover("dep-new", ["dep-old"]);
      const config = JSON.stringify(instance.config());
      admin.loads.length = 0;

      expect(
        await instance.rehost("dep-old", [OLD_OWN, APP, APEX], {
          redirects: [{ hostname: WWW, to: APEX }],
        }),
      ).toBe(false);

      expect(admin.loads).toEqual([]);
      expect(JSON.stringify(instance.config())).toBe(config);
    });
  });

  it("refuses a rehost that was queued behind the handover", async () => {
    await withSlot(async ({ instance, admin }) => {
      const [, rehosted] = await Promise.all([
        instance.handover("dep-new", ["dep-old"]),
        instance.rehost("dep-old", [OLD_OWN, APP]),
      ]);

      expect(rehosted).toBe(false);
      expect(admin.current[APP]).toBe(NEW_UPSTREAM);
    });
  });

  it("settle releases the predecessors that were not retired and keeps the rest refused", async () => {
    await withSlot(async ({ instance }) => {
      await instance.publish({
        ...oldRoute,
        deploymentId: "dep-older",
        hostname: "app-older.denizlg24.com",
        port: 1000,
      });
      const { settle } = await instance.handover("dep-new", [
        "dep-old",
        "dep-older",
      ]);

      settle(["dep-old"]);

      expect(
        await instance.rehost("dep-older", ["app-older.denizlg24.com"]),
      ).toBe(true);
      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(false);
    });
  });

  it("settle with nothing retired releases every predecessor", async () => {
    await withSlot(async ({ instance, admin }) => {
      const { settle } = await instance.handover("dep-new", ["dep-old"]);
      settle([]);

      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
      expect(admin.current[APP]).toBe(OLD_UPSTREAM);
    });
  });

  it("revert restores the earlier routes in Caddy, in memory and on disk", async () => {
    await withSlot(async ({ instance, admin, dir }) => {
      const before = structuredClone(instance.routes());
      const config = JSON.stringify(instance.config());
      const { revert } = await instance.handover("dep-new", ["dep-old"]);

      await revert();

      expect(instance.routes()).toEqual(before);
      expect(JSON.stringify(instance.config())).toBe(config);
      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: OLD_UPSTREAM,
        [APEX]: OLD_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
      });
      const restarted = stateRouter(dir, fakeCaddyAdmin());
      await restarted.restore();
      expect(JSON.stringify(restarted.config())).toBe(config);
    });
  });

  it("revert releases every predecessor", async () => {
    await withSlot(async ({ instance }) => {
      const { revert } = await instance.handover("dep-new", ["dep-old"]);
      await revert();
      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
    });
  });

  it("revert releases a predecessor that had nothing to move", async () => {
    await withSlot(async ({ instance }) => {
      await instance.rehost("dep-old", [OLD_OWN]);
      const { revert } = await instance.handover("dep-new", ["dep-old"]);
      await revert();
      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
    });
  });

  // The drain between a handover and its revert is long enough for another
  // project to deploy or be torn down.
  it("revert keeps what other deployments changed since the handover", async () => {
    await withSlot(async ({ instance, admin }) => {
      const other = {
        projectSlug: "other",
        kind: "production" as const,
      };
      await instance.publish({
        ...other,
        deploymentId: "dep-leaving",
        hostname: "leaving.denizlg24.com",
        port: 2000,
      });
      const { revert } = await instance.handover("dep-new", ["dep-old"]);
      await instance.withdraw("dep-leaving");
      await instance.publish({
        ...other,
        deploymentId: "dep-arriving",
        hostname: "arriving.denizlg24.com",
        port: 2001,
      });

      await revert();

      expect(admin.current).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [NEW_OWN]: NEW_UPSTREAM,
        [APP]: OLD_UPSTREAM,
        [APEX]: OLD_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
        "arriving.denizlg24.com": "127.0.0.1:2001",
      });
    });
  });

  it("releases a retired deployment once it is published again", async () => {
    await withSlot(async ({ instance, admin }) => {
      const { settle } = await instance.handover("dep-new", ["dep-old"]);
      settle(["dep-old"]);

      await instance.publish({ ...oldRoute, port: 1003 });

      expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
      expect(admin.current[APP]).toBe("127.0.0.1:1003");
    });
  });

  it("makes the control plane's later rehost of the successor a no-op", async () => {
    await withSlot(async ({ instance }) => {
      const { settle } = await instance.handover("dep-new", ["dep-old"]);
      settle(["dep-old"]);
      const config = JSON.stringify(instance.config());

      expect(
        await instance.rehost("dep-new", [NEW_OWN, APP, APEX], {
          redirects: [{ hostname: WWW, to: APEX }],
        }),
      ).toBe(true);

      expect(JSON.stringify(instance.config())).toBe(config);
    });
  });

  it("does not lose a route published alongside the handover", async () => {
    await withSlot(async ({ instance, admin }) => {
      await Promise.all([
        instance.handover("dep-new", ["dep-old"]),
        instance.publish({
          deploymentId: "dep-other",
          projectSlug: "other",
          kind: "production",
          hostname: "other.denizlg24.com",
          port: 2000,
        }),
      ]);
      expect(admin.current[APP]).toBe(NEW_UPSTREAM);
      expect(admin.current["other.denizlg24.com"]).toBe("127.0.0.1:2000");
    });
  });

  it("carries the slot's names through successive deploys, each keeping its own", async () => {
    await withSlot(async ({ instance, admin }) => {
      const first = await instance.handover("dep-new", ["dep-old"]);
      first.settle(["dep-old"]);
      await instance.withdraw("dep-old");
      await instance.rehost("dep-new", [NEW_OWN, APP, APEX], {
        redirects: [{ hostname: WWW, to: APEX }],
      });

      await instance.publish({
        ...newRoute,
        deploymentId: "dep-newest",
        hostname: "app-newest.denizlg24.com",
        port: 1003,
      });
      const second = await instance.handover("dep-newest", ["dep-new"]);

      expect([...second.hostnames].sort()).toEqual([APP, APEX, WWW].sort());
      expect(admin.current).toEqual({
        [NEW_OWN]: NEW_UPSTREAM,
        "app-newest.denizlg24.com": "127.0.0.1:1003",
        [APP]: "127.0.0.1:1003",
        [APEX]: "127.0.0.1:1003",
        [WWW]: `-> https://${APEX}`,
      });
    });
  });

  /** How many routes each name is listed on, served or redirected. */
  function owners(instance: CaddyRouter, name: string): string[] {
    return instance
      .routes()
      .filter(
        (entry) =>
          entry.hostnames.includes(name) ||
          entry.redirects?.some((redirect) => redirect.hostname === name),
      )
      .map((entry) => entry.deploymentId);
  }

  async function restart(dir: string) {
    const admin = fakeCaddyAdmin();
    const instance = stateRouter(dir, admin);
    await instance.restore();
    return { instance, admin };
  }

  const OLD_SLOT = {
    [OLD_OWN]: OLD_UPSTREAM,
    [APP]: OLD_UPSTREAM,
    [APEX]: OLD_UPSTREAM,
    [WWW]: `-> https://${APEX}`,
  };
  const OTHER = {
    deploymentId: "dep-other",
    projectSlug: "other",
    kind: "production" as const,
    hostname: "other.denizlg24.com",
    port: 2000,
  };

  describe("withdrawing during an open handover", () => {
    it("gives the names back and drops the new route in one load", async () => {
      await withSlot(async ({ instance, admin, dir }) => {
        await instance.handover("dep-new", ["dep-old"]);
        admin.loads.length = 0;

        await instance.withdraw("dep-new");

        expect(admin.loads).toEqual([OLD_SLOT]);
        expect(instance.routes().map((entry) => entry.deploymentId)).toEqual([
          "dep-old",
        ]);
        expect(serving((await restart(dir)).instance)).toEqual(OLD_SLOT);
      });
    });

    it("lets the old deployment be rehosted again", async () => {
      await withSlot(async ({ instance, admin }) => {
        await instance.handover("dep-new", ["dep-old"]);
        await instance.withdraw("dep-new");

        expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
        expect(admin.current).toEqual({
          [OLD_OWN]: OLD_UPSTREAM,
          [APP]: OLD_UPSTREAM,
        });
      });
    });

    it("gives each of several predecessors its own names back", async () => {
      await withSlot(async ({ instance, admin }) => {
        await instance.publish({
          ...oldRoute,
          deploymentId: "dep-older",
          hostname: "app-older.denizlg24.com",
          port: 1000,
        });
        await instance.rehost("dep-older", [
          "app-older.denizlg24.com",
          "docs.denizlg24.com",
        ]);
        await instance.handover("dep-new", ["dep-old", "dep-older"]);

        await instance.withdraw("dep-new");

        expect(admin.current).toEqual({
          ...OLD_SLOT,
          "app-older.denizlg24.com": "127.0.0.1:1000",
          "docs.denizlg24.com": "127.0.0.1:1000",
        });
      });
    });

    it("changes nothing and keeps the handover open when Caddy rejects the load", async () => {
      await withSlot(async ({ instance, admin }) => {
        await instance.handover("dep-new", ["dep-old"]);
        const before = structuredClone(instance.routes());
        const served = admin.current;
        admin.reject = () => true;

        await expect(instance.withdraw("dep-new")).rejects.toBeInstanceOf(
          CaddyError,
        );
        admin.reject = () => false;

        expect(instance.routes()).toEqual(before);
        expect(admin.current).toEqual(served);
        expect(
          await instance.rehost("dep-old", [OLD_OWN, APP, APEX], {
            redirects: [{ hostname: WWW, to: APEX }],
          }),
        ).toBe(false);

        // Still open, so a second attempt gives the names back.
        await instance.withdraw("dep-new");
        expect(admin.current).toEqual(OLD_SLOT);
      });
    });

    it("can still revert after a rejected withdraw", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        admin.reject = () => true;
        await expect(instance.withdraw("dep-new")).rejects.toThrow();
        admin.reject = () => false;

        await revert();

        expect(admin.current).toEqual({ ...OLD_SLOT, [NEW_OWN]: NEW_UPSTREAM });
      });
    });

    it("leaves the moved names on the new deployment when the old one is withdrawn", async () => {
      await withSlot(async ({ instance, admin }) => {
        await instance.handover("dep-new", ["dep-old"]);
        await instance.withdraw("dep-old");

        expect(admin.current).toEqual({
          [NEW_OWN]: NEW_UPSTREAM,
          [APP]: NEW_UPSTREAM,
          [APEX]: NEW_UPSTREAM,
          [WWW]: `-> https://${APEX}`,
        });
      });
    });

    it("gives nothing back once the handover has settled", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { settle } = await instance.handover("dep-new", ["dep-old"]);
        await settle(["dep-old"]);
        await instance.withdraw("dep-new");

        expect(admin.current).toEqual({ [OLD_OWN]: OLD_UPSTREAM });
      });
    });

    it("leaves a name another deployment claimed where it is", async () => {
      await withSlot(async ({ instance, admin }) => {
        await instance.handover("dep-new", ["dep-old"]);
        await instance.publish(OTHER);
        await instance.rehost("dep-other", [OTHER.hostname, APP]);

        await instance.withdraw("dep-new");

        expect(admin.current).toEqual({
          ...OLD_SLOT,
          [APP]: "127.0.0.1:2000",
          [OTHER.hostname]: "127.0.0.1:2000",
        });
        expect(owners(instance, APP)).toEqual(["dep-other"]);
      });
    });

    it("makes a later revert do nothing", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        await instance.withdraw("dep-new");
        await instance.rehost("dep-old", [OLD_OWN, APP]);
        const config = JSON.stringify(instance.config());
        admin.loads.length = 0;

        await revert();

        expect(admin.loads).toEqual([]);
        expect(JSON.stringify(instance.config())).toBe(config);
      });
    });
  });

  describe("reverting after other changes", () => {
    it("leaves a served name another deployment claimed on that deployment alone", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        await instance.publish(OTHER);
        await instance.rehost("dep-other", [OTHER.hostname, APP]);

        await revert();

        expect(owners(instance, APP)).toEqual(["dep-other"]);
        expect(owners(instance, APEX)).toEqual(["dep-old"]);
        expect(admin.current).toEqual({
          ...OLD_SLOT,
          [NEW_OWN]: NEW_UPSTREAM,
          [APP]: "127.0.0.1:2000",
          [OTHER.hostname]: "127.0.0.1:2000",
        });
      });
    });

    it("leaves a redirect another deployment claimed on that deployment alone", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        await instance.publish(OTHER);
        await instance.rehost("dep-other", [OTHER.hostname], {
          redirects: [{ hostname: WWW, to: OTHER.hostname }],
        });

        await revert();

        expect(owners(instance, WWW)).toEqual(["dep-other"]);
        expect(admin.current[WWW]).toBe(`-> https://${OTHER.hostname}`);
        expect(admin.current[APP]).toBe(OLD_UPSTREAM);
      });
    });

    it("does not bring back a name the new deployment has given up", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        await instance.rehost("dep-new", [NEW_OWN, APP]);

        await revert();

        expect(admin.current).toEqual({
          [OLD_OWN]: OLD_UPSTREAM,
          [NEW_OWN]: NEW_UPSTREAM,
          [APP]: OLD_UPSTREAM,
        });
      });
    });

    it("does not give the old deployment a name it never had", async () => {
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        await instance.rehost(
          "dep-new",
          [NEW_OWN, APP, APEX, "added.denizlg24.com"],
          { redirects: [{ hostname: WWW, to: APEX }] },
        );

        await revert();

        expect(admin.current).toEqual({
          ...OLD_SLOT,
          [NEW_OWN]: NEW_UPSTREAM,
          "added.denizlg24.com": NEW_UPSTREAM,
        });
      });
    });

    /** What is left once the new deployment is gone too, as after a failed run. */
    async function afterFailedRun(
      requests: {
        hostnames: string[];
        redirects?: { hostname: string; to: string }[];
      }[],
    ) {
      let served = {};
      await withSlot(async ({ instance, admin }) => {
        const { revert } = await instance.handover("dep-new", ["dep-old"]);
        for (const { hostnames, redirects } of requests) {
          expect(
            await instance.rehost("dep-old", hostnames, { redirects }),
          ).toBe(false);
        }
        await revert();
        await instance.withdraw("dep-new");
        served = admin.current;
      });
      return served;
    }

    it("drops the names a refused rehost no longer asked for", async () => {
      expect(await afterFailedRun([{ hostnames: [OLD_OWN, APP] }])).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [APP]: OLD_UPSTREAM,
      });
    });

    it("goes by the latest of several refused rehosts", async () => {
      expect(
        await afterFailedRun([
          { hostnames: [OLD_OWN, APP] },
          {
            hostnames: [OLD_OWN, APEX],
            redirects: [{ hostname: WWW, to: APEX }],
          },
        ]),
      ).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [APEX]: OLD_UPSTREAM,
        [WWW]: `-> https://${APEX}`,
      });
    });

    it("returns a name in the role a refused rehost asked for", async () => {
      expect(
        await afterFailedRun([
          {
            hostnames: [OLD_OWN, APEX, WWW],
            redirects: [{ hostname: APP, to: APEX }],
          },
        ]),
      ).toEqual({
        [OLD_OWN]: OLD_UPSTREAM,
        [APEX]: OLD_UPSTREAM,
        [WWW]: OLD_UPSTREAM,
        [APP]: `-> https://${APEX}`,
      });
    });

    it("does not apply names a refused rehost added", async () => {
      expect(
        await afterFailedRun([
          {
            hostnames: [OLD_OWN, APP, APEX, "added.denizlg24.com"],
            redirects: [
              { hostname: WWW, to: APEX },
              { hostname: "added-alias.denizlg24.com", to: APEX },
            ],
          },
        ]),
      ).toEqual(OLD_SLOT);
    });
  });

  describe("after an agent restart", () => {
    it("still refuses a deployment that was retired", async () => {
      await withSlot(async ({ instance, dir }) => {
        const { settle } = await instance.handover("dep-new", ["dep-old"]);
        await settle(["dep-old"]);

        const restarted = await restart(dir);
        expect(await restarted.instance.rehost("dep-old", [OLD_OWN, APP])).toBe(
          false,
        );
        expect(serving(restarted.instance)[APP]).toBe(NEW_UPSTREAM);
      });
    });

    it("accepts a retired deployment once it has been published again", async () => {
      await withSlot(async ({ instance, dir }) => {
        const { settle } = await instance.handover("dep-new", ["dep-old"]);
        await settle(["dep-old"]);

        const second = await restart(dir);
        await second.instance.publish({ ...oldRoute, port: 1003 });
        expect(await second.instance.rehost("dep-old", [OLD_OWN])).toBe(true);

        const third = await restart(dir);
        expect(await third.instance.rehost("dep-old", [OLD_OWN, APP])).toBe(
          true,
        );
        expect(third.admin.current[APP]).toBe("127.0.0.1:1003");
      });
    });

    it("accepts a deployment the handover released", async () => {
      await withSlot(async ({ instance, dir }) => {
        const { settle } = await instance.handover("dep-new", ["dep-old"]);
        await settle([]);

        const restarted = await restart(dir);
        expect(await restarted.instance.rehost("dep-old", [OLD_OWN, APP])).toBe(
          true,
        );
      });
    });

    it("accepts the old deployment when the agent died with the handover open", async () => {
      await withSlot(async ({ instance, dir }) => {
        await instance.handover("dep-new", ["dep-old"]);

        const restarted = await restart(dir);
        expect(await restarted.instance.rehost("dep-old", [OLD_OWN, APP])).toBe(
          true,
        );
        expect(restarted.admin.current[APP]).toBe(OLD_UPSTREAM);
      });
    });

    it("rehosts entries an older agent persisted", async () => {
      await withTempDir(async (dir) => {
        await writeState(dir, [
          {
            deploymentId: "dep-old",
            projectSlug: "app",
            kind: "production",
            hostnames: [OLD_OWN],
            upstream: OLD_UPSTREAM,
          },
        ]);
        const { instance, admin } = await restart(dir);
        expect(await instance.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
        expect(admin.current).toEqual({
          [OLD_OWN]: OLD_UPSTREAM,
          [APP]: OLD_UPSTREAM,
        });
      });
    });
  });

  it.each(["revert", "withdraw"] as const)(
    "never moves names back onto a stopped deployment on %s",
    async (step) => {
      await withSlot(async ({ instance, admin }) => {
        const handover = await instance.handover("dep-new", ["dep-old"]);
        await handover.retire?.("dep-old");

        if (step === "revert") await handover.revert();
        else await instance.withdraw("dep-new");

        expect(admin.current[APP]).not.toBe(OLD_UPSTREAM);
        expect(admin.current[APEX]).not.toBe(OLD_UPSTREAM);
      });
    },
  );
});
