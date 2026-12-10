import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
  type ForgeHealthSite,
  forgeHealthSiteListSchema,
} from "@repo/schemas/cloud";

import type { FetchLike } from "../probes";
import {
  createSiteSource,
  SITE_CONTAINER_BUDGET_MS,
  SITE_EDGE_BUDGET_MS,
  SITES_FILE,
  type SiteFiles,
  siteCheckName,
  siteChecks,
  siteProbe,
} from "./sites";

const SITES_URL = "http://127.0.0.1:3000/healthz/status/forge-health/sites";
const TOKEN = "s".repeat(40);
const STATE_DIR = "/var/lib/forge-health";
const EDGE_URL = "http://127.0.0.1:8080/";

const WEB: ForgeHealthSite = {
  hostname: "denizlg24.com",
  healthPath: "/api/health",
  containerUrl: "http://127.0.0.1:4301/api/health",
};
const AUTH: ForgeHealthSite = {
  hostname: "auth.denizlg24.com",
  healthPath: "/healthz",
  containerUrl: "http://127.0.0.1:4302/healthz",
};

interface Request {
  url: string;
  host: string | null;
  authorization: string | null;
}

function recordingFetch(respond: (url: string) => Promise<Response>): {
  fetch: FetchLike;
  requests: Request[];
} {
  const requests: Request[] = [];
  return {
    requests,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: input,
        host: headers.get("host"),
        authorization: headers.get("authorization"),
      });
      return respond(input);
    },
  };
}

function statusFetch(status: number): FetchLike {
  return async () =>
    new Response(status === 204 || status === 304 ? null : "body", {
      status,
    });
}

describe("siteCheckName", () => {
  it("names the container check <hostname>#container", () => {
    expect(siteCheckName("denizlg24.com", "container")).toBe(
      "denizlg24.com#container",
    );
  });

  it("names the edge check <hostname>#edge", () => {
    expect(siteCheckName("auth.denizlg24.com", "edge")).toBe(
      "auth.denizlg24.com#edge",
    );
  });
});

describe("siteProbe", () => {
  for (const status of [200, 204, 301, 302, 304]) {
    it(`reads ${status} as ok`, async () => {
      expect(
        (await siteProbe(WEB.containerUrl, null, statusFetch(status))()).kind,
      ).toBe("ok");
    });
  }

  for (const status of [401, 403, 429]) {
    it(`reads ${status} as ok because the app is serving`, async () => {
      expect(
        (await siteProbe(WEB.containerUrl, null, statusFetch(status))()).kind,
      ).toBe("ok");
    });
  }

  for (const status of [400, 404, 405, 410, 422]) {
    it(`reads ${status} as degraded`, async () => {
      expect(
        (await siteProbe(WEB.containerUrl, null, statusFetch(status))()).kind,
      ).toBe("degraded");
    });
  }

  for (const status of [500, 502, 503, 504]) {
    it(`reads ${status} as hard`, async () => {
      expect(
        (await siteProbe(WEB.containerUrl, null, statusFetch(status))()).kind,
      ).toBe("hard");
    });
  }

  it("reads a refused connection as hard", async () => {
    const outcome = await siteProbe(WEB.containerUrl, null, async () => {
      throw new TypeError("Unable to connect");
    })();
    expect(outcome.kind).toBe("hard");
  });

  it("sends the Host header it was given", async () => {
    const fake = recordingFetch(async () => new Response("ok"));
    await siteProbe(
      "http://127.0.0.1:8080/api/health",
      "denizlg24.com",
      fake.fetch,
    )();
    expect(fake.requests).toEqual([
      {
        url: "http://127.0.0.1:8080/api/health",
        host: "denizlg24.com",
        authorization: null,
      },
    ]);
  });
});

describe("siteChecks", () => {
  it("produces a container and an edge check per site", () => {
    const names = siteChecks([WEB, AUTH], EDGE_URL).map((check) => check.name);
    expect(names.sort()).toEqual(
      [
        "auth.denizlg24.com#container",
        "auth.denizlg24.com#edge",
        "denizlg24.com#container",
        "denizlg24.com#edge",
      ].sort(),
    );
  });

  it("probes the container URL directly", async () => {
    const fake = recordingFetch(async () => new Response("ok"));
    const check = siteChecks([WEB], EDGE_URL, fake.fetch).find(
      (definition) => definition.name === "denizlg24.com#container",
    );
    expect(check).toBeDefined();
    await check?.probe();
    expect(fake.requests.map((request) => request.url)).toEqual([
      "http://127.0.0.1:4301/api/health",
    ]);
    expect(fake.requests[0]?.host ?? null).not.toBe("denizlg24.com");
  });

  it("probes the edge through the Caddy URL with the site's Host", async () => {
    const fake = recordingFetch(async () => new Response("ok"));
    const check = siteChecks([WEB], EDGE_URL, fake.fetch).find(
      (definition) => definition.name === "denizlg24.com#edge",
    );
    expect(check).toBeDefined();
    await check?.probe();
    expect(fake.requests).toEqual([
      {
        url: "http://127.0.0.1:8080/api/health",
        host: "denizlg24.com",
        authorization: null,
      },
    ]);
  });

  it("joins an edge URL without a trailing slash to the health path", async () => {
    const fake = recordingFetch(async () => new Response("ok"));
    const check = siteChecks([AUTH], "http://127.0.0.1:8080", fake.fetch).find(
      (definition) => definition.name === "auth.denizlg24.com#edge",
    );
    await check?.probe();
    expect(fake.requests.map((request) => request.url)).toEqual([
      "http://127.0.0.1:8080/healthz",
    ]);
  });

  it("gives the container and edge checks their budgets", () => {
    const checks = siteChecks([WEB], EDGE_URL);
    expect(
      checks.find((check) => check.name === "denizlg24.com#container")
        ?.budgetMs,
    ).toBe(SITE_CONTAINER_BUDGET_MS);
    expect(
      checks.find((check) => check.name === "denizlg24.com#edge")?.budgetMs,
    ).toBe(SITE_EDGE_BUDGET_MS);
  });

  it("produces only container checks without an edge URL", () => {
    expect(
      siteChecks([WEB, AUTH], null)
        .map((check) => check.name)
        .sort(),
    ).toEqual(["auth.denizlg24.com#container", "denizlg24.com#container"]);
  });

  it("reads a 404 through the edge as hard, since Caddy answers 404 for unrouted hosts", async () => {
    const check = siteChecks([WEB], EDGE_URL, statusFetch(404)).find(
      (definition) => definition.name === "denizlg24.com#edge",
    );
    expect(check).toBeDefined();
    expect((await check?.probe())?.kind).toBe("hard");
  });

  it("keeps a 404 from the container degraded", async () => {
    const check = siteChecks([WEB], EDGE_URL, statusFetch(404)).find(
      (definition) => definition.name === "denizlg24.com#container",
    );
    expect(check).toBeDefined();
    expect((await check?.probe())?.kind).toBe("degraded");
  });

  for (const status of [401, 403, 429]) {
    it(`reads ${status} through the edge as ok`, async () => {
      const check = siteChecks([WEB], EDGE_URL, statusFetch(status)).find(
        (definition) => definition.name === "denizlg24.com#edge",
      );
      expect((await check?.probe())?.kind).toBe("ok");
    });
  }

  for (const status of [400, 405, 410, 422]) {
    it(`reads ${status} through the edge as degraded`, async () => {
      const check = siteChecks([WEB], EDGE_URL, statusFetch(status)).find(
        (definition) => definition.name === "denizlg24.com#edge",
      );
      expect((await check?.probe())?.kind).toBe("degraded");
    });
  }

  for (const status of [500, 502, 503]) {
    it(`reads ${status} through the edge as hard`, async () => {
      const check = siteChecks([WEB], EDGE_URL, statusFetch(status)).find(
        (definition) => definition.name === "denizlg24.com#edge",
      );
      expect((await check?.probe())?.kind).toBe("hard");
    });
  }

  it("produces nothing for no sites", () => {
    expect(siteChecks([], EDGE_URL)).toEqual([]);
  });
});

function memoryFiles(
  initial: Record<string, string> = {},
  options: { failWrites?: boolean } = {},
): SiteFiles & { contents: Map<string, string>; writes: string[] } {
  const contents = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    contents,
    writes,
    read: async (path) => {
      const value = contents.get(path);
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    },
    write: async (path, value) => {
      writes.push(path);
      if (options.failWrites) throw new Error("EROFS: read-only file system");
      contents.set(path, value);
    },
    ensureDirectory: async () => {},
  };
}

const STATE_FILE = join(STATE_DIR, SITES_FILE);

/** Seeds the state file the way the sentinel does: one good fetch. */
async function persisted(
  sites: ForgeHealthSite[],
): Promise<Record<string, string>> {
  const files = memoryFiles();
  await createSiteSource({
    url: SITES_URL,
    readToken: async () => TOKEN,
    stateDir: STATE_DIR,
    fetchImplementation: async () => Response.json({ sites }),
    files,
  }).list();
  return Object.fromEntries(files.contents);
}

describe("siteChecks stable names", () => {
  const SLOT_HOST = "web-3f9a.forge.denizlg24.com";
  const NAMED: ForgeHealthSite = {
    name: "denizlg24.com",
    hostname: SLOT_HOST,
    healthPath: "/api/health",
    containerUrl: "http://127.0.0.1:4301/api/health",
  };
  const UNDOMAINED: ForgeHealthSite = {
    name: "stockwatcher",
    hostname: "stockwatcher-9c1d.forge.denizlg24.com",
    healthPath: "/healthz",
    containerUrl: "http://127.0.0.1:4310/healthz",
  };

  it("names checks by the site's stable name, not its Host", () => {
    expect(
      siteChecks([NAMED], EDGE_URL)
        .map((check) => check.name)
        .sort(),
    ).toEqual(["denizlg24.com#container", "denizlg24.com#edge"]);
  });

  it("names a site without a primary domain by its target's name", () => {
    expect(
      siteChecks([UNDOMAINED], EDGE_URL)
        .map((check) => check.name)
        .sort(),
    ).toEqual(["stockwatcher#container", "stockwatcher#edge"]);
  });

  it("never names a check after the per-deployment hostname", () => {
    const names = siteChecks([NAMED, UNDOMAINED], EDGE_URL).map(
      (check) => check.name,
    );
    for (const name of names)
      expect(name).not.toContain(".forge.denizlg24.com");
  });

  it("still sends the site's hostname as Host on the edge check", async () => {
    const fake = recordingFetch(async () => new Response("ok"));
    const check = siteChecks([NAMED], EDGE_URL, fake.fetch).find(
      (definition) => definition.name === "denizlg24.com#edge",
    );
    await check?.probe();
    expect(fake.requests.map((request) => request.host)).toEqual([SLOT_HOST]);
  });
});

describe("createSiteSource", () => {
  it("returns the API's list", async () => {
    const api = recordingFetch(async () =>
      Response.json({ sites: [WEB, AUTH] }),
    );
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: api.fetch,
      files: memoryFiles(),
    });
    expect(await source.list()).toEqual([WEB, AUTH]);
  });

  it("fetches the list from the API with the bearer token", async () => {
    const api = recordingFetch(async () => Response.json({ sites: [WEB] }));
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: api.fetch,
      files: memoryFiles(),
    });
    await source.list();
    expect(
      api.requests.map((request) => [request.url, request.authorization]),
    ).toEqual([[SITES_URL, `Bearer ${TOKEN}`]]);
  });

  it("persists the fetched list to the state file", async () => {
    const files = memoryFiles();
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => Response.json({ sites: [WEB, AUTH] }),
      files,
    });
    await source.list();
    expect(files.writes).toContain(STATE_FILE);
  });

  it("serves the persisted list to a later source when the API is unreachable", async () => {
    const files = memoryFiles();
    await createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => Response.json({ sites: [WEB, AUTH] }),
      files,
    }).list();
    const restarted = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => {
        throw new TypeError("Unable to connect");
      },
      files,
    });
    expect(await restarted.list()).toEqual([WEB, AUTH]);
  });

  it("uses the persisted list when the API is unreachable", async () => {
    const reasons: string[] = [];
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => {
        throw new TypeError("Unable to connect");
      },
      files: memoryFiles(await persisted([AUTH])),
      onFallback: (reason) => reasons.push(reason),
    });
    expect(await source.list()).toEqual([AUTH]);
    expect(reasons.length).toBeGreaterThanOrEqual(1);
  });

  for (const status of [401, 404, 500, 503]) {
    it(`uses the persisted list when the API answers ${status}`, async () => {
      const source = createSiteSource({
        url: SITES_URL,
        readToken: async () => TOKEN,
        stateDir: STATE_DIR,
        fetchImplementation: async () =>
          Response.json({ sites: [WEB] }, { status }),
        files: memoryFiles(await persisted([AUTH])),
      });
      expect(await source.list()).toEqual([AUTH]);
    });
  }

  it("returns an empty list and reports the problem with neither the API nor a persisted list", async () => {
    const reasons: string[] = [];
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => {
        throw new TypeError("Unable to connect");
      },
      files: memoryFiles(),
      onFallback: (reason) => reasons.push(reason),
    });
    expect(await source.list()).toEqual([]);
    expect(reasons.length).toBeGreaterThanOrEqual(1);
  });

  it("still uses the fetched list when writing the state file fails", async () => {
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => Response.json({ sites: [WEB, AUTH] }),
      files: memoryFiles(await persisted([]), { failWrites: true }),
    });
    expect(await source.list()).toEqual([WEB, AUTH]);
  });

  it("prefers a fresh API list over the persisted one", async () => {
    const source = createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => Response.json({ sites: [WEB] }),
      files: memoryFiles(await persisted([AUTH])),
    });
    expect(await source.list()).toEqual([WEB]);
  });

  it("writes a state file that holds a valid site list", async () => {
    const files = memoryFiles();
    await createSiteSource({
      url: SITES_URL,
      readToken: async () => TOKEN,
      stateDir: STATE_DIR,
      fetchImplementation: async () => Response.json({ sites: [WEB] }),
      files,
    }).list();
    const written = files.contents.get(STATE_FILE) ?? "null";
    const parsed: unknown = JSON.parse(written);
    const asList = forgeHealthSiteListSchema.safeParse(parsed);
    const asArray = forgeHealthSiteListSchema.safeParse({ sites: parsed });
    expect(asList.success || asArray.success).toBe(true);
  });
});
